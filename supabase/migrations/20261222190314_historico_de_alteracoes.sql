-- Histórico de alterações. Até aqui não havia como saber quem criou, mudou ou
-- apagou um lançamento: a tabela não guarda autor nem data, e a exclusão é
-- definitiva. Agora cada mudança fica registrada, com o antes e o depois.
--
-- Quem lê: só a própria empresa. Quem escreve: só o gatilho (ninguém pelo app).
-- Gravação que não muda nada (o sync reescreve as cobranças de hora em hora)
-- não gera linha.
create table if not exists public.historico (
  id          bigint generated always as identity primary key,
  tenant_id   uuid,
  tabela      text not null,
  registro_id text not null,
  operacao    text not null check (operacao in ('I', 'U', 'D')),
  -- Na alteração, só os campos que mudaram. Na exclusão, a linha inteira.
  antes       jsonb,
  depois      jsonb,
  campos      text[],
  feito_por   uuid,
  -- 'usuario' quando veio de alguém logado; 'sistema' para sync, webhook e agendamentos.
  origem      text not null,
  feito_em    timestamptz not null default now()
);
create index if not exists historico_registro_idx on public.historico (tabela, registro_id, feito_em desc);
create index if not exists historico_tenant_idx on public.historico (tenant_id, feito_em desc);

alter table public.historico enable row level security;
revoke all on public.historico from public, anon, authenticated;
grant select on public.historico to authenticated;
create policy historico_leitura on public.historico for select to authenticated
  using (tenant_id = (select public.get_my_tenant_id()));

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
    if v_antes = v_depois then return null; end if;
    select array_agg(d.key order by d.key) into v_campos
      from jsonb_each(v_depois) d
     where d.value is distinct from v_antes -> d.key;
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
revoke execute on function public.registrar_historico() from public, anon, authenticated;

create or replace trigger z_historico after insert or update or delete on public.financial_records
  for each row execute function public.registrar_historico();
create or replace trigger z_historico after insert or update or delete on public.banks
  for each row execute function public.registrar_historico();
create or replace trigger z_historico after insert or update or delete on public.chart_of_accounts
  for each row execute function public.registrar_historico();
create or replace trigger z_historico after insert or update or delete on public.clients
  for each row execute function public.registrar_historico();
create or replace trigger z_historico after insert or update or delete on public.subscriptions
  for each row execute function public.registrar_historico();
create or replace trigger z_historico after insert or update or delete on public.products
  for each row execute function public.registrar_historico();
create or replace trigger z_historico after insert or update or delete on public.suppliers
  for each row execute function public.registrar_historico();
create or replace trigger z_historico after insert or update or delete on public.profiles
  for each row execute function public.registrar_historico();
