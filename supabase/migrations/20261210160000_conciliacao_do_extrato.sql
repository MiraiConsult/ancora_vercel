-- Conciliação do extrato do Asaas com os lançamentos.
-- Aplicada em 10/12/2026: a tabela pelo conector; as duas funções, coladas no
-- editor SQL do Supabase (o conector recusa SQL que contém exclusão de linhas).
--
-- O sync liga sozinho a linha do extrato ao lançamento de mesmo valor (até 5
-- dias de diferença). O que ele não reconhece entra "a classificar". Daqui em
-- diante o usuário concilia esse resto na mão: escolhe o lançamento que a linha
-- paga, e a linha some, dando baixa nele. Cada conciliação, automática ou
-- manual, fica guardada com o que havia antes, para poder ser desfeita.

create table if not exists public.conciliacoes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  -- Identificador do Asaas que passou para o lançamento: id da linha do
  -- extrato, ou "bill:<id>" quando a linha era uma conta paga pelo Asaas.
  transaction_id text not null,
  record_id text not null,
  origem text not null check (origem in ('AUTO', 'MANUAL')),
  -- A linha como estava, para voltar ao desfazer.
  linha jsonb not null,
  -- Status, data, conta e valor do lançamento antes da conciliação.
  antes jsonb not null,
  -- Linha criada com a diferença, quando o valor não bate e o do lançamento é mantido.
  diferenca_id text,
  criado_por uuid,
  criado_em timestamptz not null default now(),
  desfeita_em timestamptz,
  desfeita_por uuid
);

create index if not exists conciliacoes_tenant_criado_idx on public.conciliacoes (tenant_id, criado_em desc);

alter table public.conciliacoes enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'conciliacoes' and policyname = 'conciliacoes_leitura') then
    create policy conciliacoes_leitura on public.conciliacoes
      for select to authenticated using (tenant_id = public.get_my_tenant_id());
  end if;
end $$;

-- Só as funções abaixo (e o sync, com a chave de serviço) escrevem aqui.
revoke insert, update, delete, truncate, references, trigger on public.conciliacoes from anon, authenticated;
revoke select on public.conciliacoes from anon;

/** Quem pode mexer no financeiro: admin ou permissão do módulo, na empresa ativa. */
create or replace function public.pode_mexer_no_financeiro()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid()
      and p.tenant_id = public.get_my_tenant_id()
      and (p.role = 'admin' or coalesce(p.permissions ->> 'finance', 'false') = 'true')
  );
$$;

/**
 * Concilia uma linha do extrato (ou conta paga pelo Asaas) com um lançamento.
 * O lançamento vira pago na data e na conta da linha, e a linha some.
 * Valor diferente: por padrão o lançamento passa a ter o valor do banco; com
 * p_manter_valor, ele fica como está e a diferença vira uma linha nova, a
 * classificar. Lançamento com rateio só aceita manter o valor.
 */
create or replace function public.conciliar_movimento(
  p_linha text,
  p_lancamento text,
  p_manter_valor boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tenant uuid := public.get_my_tenant_id();
  l public.financial_records%rowtype;
  r public.financial_records%rowtype;
  v_chave text;
  v_dif numeric;
  v_dif_id text;
  v_sufixo text;
  v_conc uuid;
  v_rateio boolean;
begin
  if v_tenant is null or not public.pode_mexer_no_financeiro() then
    raise exception 'Sem permissão para conciliar.' using errcode = '42501';
  end if;

  select * into l from public.financial_records
   where id = p_linha and tenant_id = v_tenant for update;
  if not found
     or not ((l.id like 'fx%' and l.asaas_transaction_id is not null)
          or (l.id like 'fb%' and l.asaas_bill_id is not null)) then
    raise exception 'Movimento do Asaas não encontrado ou já conciliado.';
  end if;

  select * into r from public.financial_records
   where id = p_lancamento and tenant_id = v_tenant for update;
  if not found or r.id like 'fx%' or r.id like 'fb%' then
    raise exception 'Lançamento não encontrado.';
  end if;
  if r.asaas_payment_id is not null or r.asaas_transfer_id is not null
     or r.asaas_bill_id is not null or r.asaas_transaction_id is not null then
    raise exception 'Este lançamento já está ligado a um movimento do Asaas.';
  end if;
  if sign(coalesce(r.amount, 0)) <> sign(coalesce(l.amount, 0)) then
    raise exception 'Entrada só concilia com receita, e saída só com despesa.';
  end if;

  v_chave := coalesce(l.asaas_transaction_id, 'bill:' || l.asaas_bill_id);
  v_dif := round(coalesce(l.amount, 0) - coalesce(r.amount, 0), 2);
  v_rateio := jsonb_array_length(coalesce(r.split_rubrics, '[]'::jsonb)) > 0
           or jsonb_array_length(coalesce(r.split_revenue, '[]'::jsonb)) > 0;
  if v_dif <> 0 and not p_manter_valor and v_rateio then
    raise exception 'O lançamento tem rateio: mantenha o valor dele, e a diferença fica para classificar.';
  end if;

  insert into public.conciliacoes (tenant_id, transaction_id, record_id, origem, linha, antes, criado_por)
  values (
    v_tenant, v_chave, r.id, 'MANUAL', to_jsonb(l),
    jsonb_build_object('status', r.status, 'paymentDate', r."paymentDate", 'bankId', r."bankId", 'amount', r.amount),
    auth.uid()
  )
  returning id into v_conc;

  -- A linha sai antes: o identificador do Asaas é único e passa para o lançamento.
  delete from public.financial_records where id = l.id;

  if v_dif <> 0 and p_manter_valor then
    v_sufixo := substr(md5(random()::text || clock_timestamp()::text), 1, 6);
    v_dif_id := 'fx' || v_chave || '~' || v_sufixo;
    insert into public.financial_records (
      id, tenant_id, description, amount, type, status, "dueDate", "competenceDate", "paymentDate",
      category, "bankId", "needsValidation", asaas_transaction_id, product_manual, non_operating
    ) values (
      v_dif_id, v_tenant, 'Diferença · ' || l.description, v_dif,
      case when v_dif >= 0 then 'Receita' else 'Despesa' end, 'Pago',
      l."dueDate", l."competenceDate", l."paymentDate",
      'A CLASSIFICAR', l."bankId", true, v_chave || '~' || v_sufixo, false, false
    );
    update public.conciliacoes set diferenca_id = v_dif_id where id = v_conc;
  end if;

  update public.financial_records set
    status = 'Pago',
    "paymentDate" = left(coalesce(l."paymentDate", l."dueDate"), 10),
    "bankId" = l."bankId",
    amount = case when p_manter_valor then r.amount else l.amount end,
    asaas_transaction_id = case when l.asaas_transaction_id is not null then l.asaas_transaction_id end,
    asaas_bill_id = case when l.asaas_transaction_id is null then l.asaas_bill_id end
  where id = r.id;

  return jsonb_build_object(
    'conciliacao', v_conc,
    'removida', l.id,
    'diferenca', (select to_jsonb(d) from public.financial_records d where d.id = v_dif_id),
    'lancamento', (select to_jsonb(x) from public.financial_records x where x.id = r.id)
  );
end;
$$;

/** Desfaz uma conciliação: o lançamento volta ao que era e a linha volta a classificar. */
create or replace function public.desfazer_conciliacao(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tenant uuid := public.get_my_tenant_id();
  c public.conciliacoes%rowtype;
  v_linha jsonb;
begin
  if v_tenant is null or not public.pode_mexer_no_financeiro() then
    raise exception 'Sem permissão para desfazer conciliações.' using errcode = '42501';
  end if;

  select * into c from public.conciliacoes
   where id = p_id and tenant_id = v_tenant and desfeita_em is null for update;
  if not found then raise exception 'Conciliação não encontrada ou já desfeita.'; end if;

  if c.diferenca_id is not null then
    delete from public.financial_records
     where id = c.diferenca_id and tenant_id = v_tenant and coalesce("needsValidation", false);
    if not found then
      raise exception 'A diferença desta conciliação já foi classificada ou conciliada. Desfaça isso antes.';
    end if;
  end if;

  update public.financial_records set
    status = c.antes ->> 'status',
    "paymentDate" = c.antes ->> 'paymentDate',
    "bankId" = c.antes ->> 'bankId',
    amount = (c.antes ->> 'amount')::numeric,
    -- Solta só o identificador que a conciliação trouxe (da linha do extrato ou da conta paga).
    asaas_transaction_id = case when asaas_transaction_id = c.transaction_id then null else asaas_transaction_id end,
    asaas_bill_id = case when 'bill:' || asaas_bill_id = c.transaction_id then null else asaas_bill_id end
  where id = c.record_id and tenant_id = v_tenant
    and (asaas_transaction_id = c.transaction_id or 'bill:' || asaas_bill_id = c.transaction_id);
  if not found then
    raise exception 'O lançamento mudou depois da conciliação e não dá para voltar automaticamente.';
  end if;

  -- A linha volta como estava (na automática, como o sync a teria criado).
  v_linha := jsonb_build_object('product_manual', false, 'non_operating', false, 'needsValidation', true)
             || c.linha || jsonb_build_object('tenant_id', v_tenant);
  insert into public.financial_records
  select * from jsonb_populate_record(null::public.financial_records, v_linha)
  on conflict (id) do nothing;

  update public.conciliacoes set desfeita_em = now(), desfeita_por = auth.uid() where id = c.id;

  return jsonb_build_object(
    'linha', (select to_jsonb(x) from public.financial_records x where x.id = v_linha ->> 'id'),
    'lancamento', (select to_jsonb(x) from public.financial_records x where x.id = c.record_id),
    'diferenca_removida', c.diferenca_id
  );
end;
$$;

revoke execute on function public.pode_mexer_no_financeiro() from public, anon;
revoke execute on function public.conciliar_movimento(text, text, boolean) from public, anon;
revoke execute on function public.desfazer_conciliacao(uuid) from public, anon;
grant execute on function public.pode_mexer_no_financeiro() to authenticated;
grant execute on function public.conciliar_movimento(text, text, boolean) to authenticated;
grant execute on function public.desfazer_conciliacao(uuid) to authenticated;
