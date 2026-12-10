-- Compensação (encontro de contas).
--
-- Caso de 09/12/2026: a fatura que o Diego pagou com o cartão dele custou
-- R$ 8.360,79. A Mirai mandou R$ 4.768,79 por PIX; os R$ 3.592,00 restantes
-- foram compensados com mensalidades de Kaivaa de clientes da MC Castro que
-- o Diego recebeu. No sistema isso vira: a despesa dividida em duas (a parte
-- paga pelo Asaas e a parte compensada), e a parte compensada e os
-- recebimentos ficam numa conta de compensação com o nome da pessoa, que
-- fecha em zero. O DRE vê o gasto inteiro e as receitas; o saldo do Asaas só
-- o PIX.

/**
 * Reparte fatias (split_rubrics ou split_revenue) para somarem p_total,
 * proporcionalmente ao valor de cada uma. O arredondamento vai para a maior.
 */
create or replace function public.ratear_fatias(p_fatias jsonb, p_total numeric)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_soma numeric;
  v_out jsonb;
  v_ajuste numeric;
  v_idx int;
begin
  if p_fatias is null or jsonb_array_length(p_fatias) = 0 then return p_fatias; end if;
  select sum((f ->> 'amount')::numeric) into v_soma from jsonb_array_elements(p_fatias) f;
  if coalesce(v_soma, 0) = 0 then return p_fatias; end if;

  select jsonb_agg(f || jsonb_build_object('amount', round((f ->> 'amount')::numeric * p_total / v_soma, 2)) order by i)
    into v_out from jsonb_array_elements(p_fatias) with ordinality t(f, i);

  select round(p_total - sum((f ->> 'amount')::numeric), 2) into v_ajuste from jsonb_array_elements(v_out) f;
  if v_ajuste <> 0 then
    select (i - 1)::int into v_idx from jsonb_array_elements(v_out) with ordinality t(f, i)
     order by abs((f ->> 'amount')::numeric) desc limit 1;
    v_out := jsonb_set(v_out, array[v_idx::text, 'amount'],
                       to_jsonb(round((v_out -> v_idx ->> 'amount')::numeric + v_ajuste, 2)));
  end if;
  return v_out;
end;
$$;

/** Fatias menos fatias, posição a posição (o que sobra no lançamento original). */
create or replace function public.subtrair_fatias(p_de jsonb, p_menos jsonb)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select case when p_de is null or jsonb_array_length(p_de) = 0 then p_de else (
    select jsonb_agg(f || jsonb_build_object('amount',
             round((f ->> 'amount')::numeric - coalesce((p_menos -> (i - 1)::int ->> 'amount')::numeric, 0), 2)) order by i)
      from jsonb_array_elements(p_de) with ordinality t(f, i)
  ) end;
$$;

/**
 * Registra uma compensação sobre um lançamento.
 *
 * p_valor: quanto do lançamento foi compensado (valor positivo, menor que o dele).
 * p_conta: conta de compensação (banco com o nome da pessoa; nunca o Asaas).
 * p_receitas: o que compensou, no sentido contrário ao do lançamento:
 *   [{"id": "<lançamento existente>"}, {"novo": {"description", "amount", "companyId",
 *     "product_id", "rubricId", "category"}}]
 * O lançamento fica com o resto (que o PIX paga e a conciliação liga); a parte
 * compensada nasce paga na conta, e os recebimentos também.
 */
create or replace function public.registrar_compensacao(
  p_lancamento text,
  p_valor numeric,
  p_conta text,
  p_data text,
  p_receitas jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tenant uuid := public.get_my_tenant_id();
  r public.financial_records%rowtype;
  v_conta public.banks%rowtype;
  v_sinal numeric;
  v_comp_id text;
  v_comp_rubricas jsonb;
  v_comp_receita jsonb;
  v_item jsonb;
  v_novo jsonb;
  v_rid text;
  v_ids text[] := '{}';
  v_valor_item numeric;
  v_data text := left(coalesce(nullif(p_data, ''), to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM-DD')), 10);
begin
  if v_tenant is null or not public.pode_mexer_no_financeiro() then
    raise exception 'Sem permissão para registrar compensação.' using errcode = '42501';
  end if;

  select * into r from public.financial_records where id = p_lancamento and tenant_id = v_tenant for update;
  if not found or r.id like 'fx%' or r.id like 'fb%' then raise exception 'Lançamento não encontrado.'; end if;
  if r.asaas_payment_id is not null or r.asaas_transfer_id is not null
     or r.asaas_bill_id is not null or r.asaas_transaction_id is not null then
    raise exception 'Este lançamento já está ligado a um movimento do Asaas: desfaça a conciliação antes de compensar.';
  end if;
  p_valor := round(coalesce(p_valor, 0), 2);
  if p_valor <= 0 or p_valor >= abs(coalesce(r.amount, 0)) then
    raise exception 'O valor compensado tem de ser maior que zero e menor que o do lançamento (%).', abs(r.amount);
  end if;

  select * into v_conta from public.banks where id = p_conta and tenant_id = v_tenant;
  if not found then raise exception 'Conta de compensação não encontrada.'; end if;
  if lower(trim(v_conta.name)) = 'asaas' then
    raise exception 'A compensação vai para a conta da pessoa, não para o Asaas.';
  end if;

  v_sinal := sign(r.amount);

  -- 1) A parte compensada vira um lançamento à parte, pago na conta da pessoa.
  v_comp_rubricas := public.ratear_fatias(r.split_rubrics, v_sinal * p_valor);
  v_comp_receita := public.ratear_fatias(r.split_revenue, v_sinal * p_valor);
  v_comp_id := r.id || '-comp-' || substr(md5(random()::text || clock_timestamp()::text), 1, 6);

  insert into public.financial_records
  select * from jsonb_populate_record(null::public.financial_records,
    to_jsonb(r) || jsonb_build_object(
      'id', v_comp_id,
      'description', r.description || ' (parte compensada)',
      'amount', v_sinal * p_valor,
      'status', 'Pago',
      'paymentDate', v_data,
      'bankId', v_conta.id,
      'split_rubrics', v_comp_rubricas,
      'split_revenue', v_comp_receita,
      'seriesId', null,
      'needsValidation', false
    ));

  -- 2) O lançamento original fica com o resto.
  update public.financial_records set
    amount = round(r.amount - v_sinal * p_valor, 2),
    split_rubrics = public.subtrair_fatias(r.split_rubrics, v_comp_rubricas),
    split_revenue = public.subtrair_fatias(r.split_revenue, v_comp_receita)
  where id = r.id;

  -- 3) O que compensou: baixa na conta da pessoa.
  for v_item in select * from jsonb_array_elements(coalesce(p_receitas, '[]'::jsonb)) loop
    if v_item ? 'id' then
      v_rid := v_item ->> 'id';
      update public.financial_records set status = 'Pago', "paymentDate" = v_data, "bankId" = v_conta.id
       where id = v_rid and tenant_id = v_tenant
         and sign(amount) = -v_sinal
         and id not like 'fx%' and id not like 'fb%'
         and asaas_payment_id is null and asaas_transfer_id is null
         and asaas_bill_id is null and asaas_transaction_id is null;
      if not found then
        raise exception 'O lançamento % não pode entrar na compensação (sentido trocado, ou já ligado ao Asaas).', v_rid;
      end if;
      v_ids := v_ids || v_rid;
    else
      v_novo := v_item -> 'novo';
      v_valor_item := round(abs(coalesce((v_novo ->> 'amount')::numeric, 0)), 2);
      if v_valor_item <= 0 then raise exception 'Recebimento sem valor na compensação.'; end if;
      v_rid := 'fcomp_' || substr(md5(random()::text || clock_timestamp()::text), 1, 12);
      insert into public.financial_records (
        id, tenant_id, description, amount, type, status, "dueDate", "competenceDate", "paymentDate",
        category, "rubricId", "companyId", product_id, "bankId", "needsValidation", product_manual, non_operating
      ) values (
        v_rid, v_tenant,
        coalesce(nullif(v_novo ->> 'description', ''), 'Compensação'),
        -v_sinal * v_valor_item,
        case when -v_sinal > 0 then 'Receita' else 'Despesa' end,
        'Pago', v_data, v_data, v_data,
        coalesce(v_novo ->> 'category', ''), nullif(v_novo ->> 'rubricId', ''),
        nullif(v_novo ->> 'companyId', ''), nullif(v_novo ->> 'product_id', ''),
        v_conta.id, false, nullif(v_novo ->> 'product_id', '') is not null, false
      );
      v_ids := v_ids || v_rid;
    end if;
  end loop;

  return jsonb_build_object(
    'lancamento', (select to_jsonb(x) from public.financial_records x where x.id = r.id),
    'compensado', (select to_jsonb(x) from public.financial_records x where x.id = v_comp_id),
    'contrapartidas', coalesce((select jsonb_agg(to_jsonb(x)) from public.financial_records x where x.id = any(v_ids)), '[]'::jsonb),
    'saldo_conta', (select round(coalesce(sum(amount), 0), 2) from public.financial_records
                     where tenant_id = v_tenant and "bankId" = v_conta.id and status = 'Pago')
  );
end;
$$;

revoke execute on function public.ratear_fatias(jsonb, numeric) from public, anon;
revoke execute on function public.subtrair_fatias(jsonb, jsonb) from public, anon;
revoke execute on function public.registrar_compensacao(text, numeric, text, text, jsonb) from public, anon;
grant execute on function public.ratear_fatias(jsonb, numeric) to authenticated;
grant execute on function public.subtrair_fatias(jsonb, jsonb) to authenticated;
grant execute on function public.registrar_compensacao(text, numeric, text, text, jsonb) to authenticated;
