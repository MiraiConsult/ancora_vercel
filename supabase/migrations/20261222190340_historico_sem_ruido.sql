-- O sync lê o saldo do Asaas a cada 5 minutos e grava em banks.asaas_balance:
-- sem este filtro o histórico ganharia 288 linhas por dia só disso.
-- Mudança que só toca nesses campos não é registrada.
create or replace function public.registrar_historico()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_antes  jsonb;
  v_depois jsonb;
  v_campos text[];
  v_tenant uuid;
  v_id     text;
begin
  -- Limpezas grandes feitas de propósito (ex.: saída de uma empresa) não
  -- copiam os dados para cá: `set local ancora.sem_historico = '1'`.
  if current_setting('ancora.sem_historico', true) = '1' then return null; end if;

  if tg_op <> 'INSERT' then v_antes := to_jsonb(old); end if;
  if tg_op <> 'DELETE' then v_depois := to_jsonb(new); end if;
  v_tenant := nullif(coalesce(v_depois ->> 'tenant_id', v_antes ->> 'tenant_id'), '')::uuid;
  v_id := coalesce(v_depois ->> 'id', v_antes ->> 'id', '');

  if tg_op = 'UPDATE' then
    select array_agg(d.key order by d.key) into v_campos
      from jsonb_each(v_depois) d
     where d.value is distinct from v_antes -> d.key
       and d.key not in ('asaas_balance', 'asaas_balance_at', 'updated_at');
    if v_campos is null then return null; end if;
    v_antes  := (select jsonb_object_agg(k, v_antes -> k) from unnest(v_campos) k);
    v_depois := (select jsonb_object_agg(k, v_depois -> k) from unnest(v_campos) k);
  end if;

  insert into public.historico (tenant_id, tabela, registro_id, operacao, antes, depois, campos, feito_por, origem)
  values (
    v_tenant,
    tg_table_name,
    v_id,
    left(tg_op, 1),
    v_antes, v_depois, v_campos,
    auth.uid(),
    case when auth.uid() is not null then 'usuario' else 'sistema' end
  );
  return null;
end;
$$;
