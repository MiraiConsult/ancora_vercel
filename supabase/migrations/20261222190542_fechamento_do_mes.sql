-- Fechamento do mês: o comentário de quem fecha passa a ficar no banco (antes
-- ficava só no navegador de quem escreveu) e o mês fechado fica travado.
--
-- Mês fechado: ninguém cria, apaga nem muda o que o DRE mostra (valor, data,
-- rubrica, rateio, produto). Dar baixa, trocar a conta e conciliar continuam
-- valendo, porque não mexem no resultado do mês. O sync e o webhook do Asaas
-- (chave de serviço) seguem acompanhando o Asaas; o que eles mudarem aparece
-- no histórico. Para corrigir um mês fechado, reabra o fechamento.
create table if not exists public.fechamentos (
  tenant_id     uuid not null references public.organization_settings(id) on delete cascade,
  mes           text not null check (mes ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  comentario    text not null default '',
  fechado_em    timestamptz,
  fechado_por   uuid,
  atualizado_em timestamptz not null default now(),
  primary key (tenant_id, mes)
);
alter table public.fechamentos enable row level security;
revoke all on public.fechamentos from public, anon, authenticated;
grant select, insert, update on public.fechamentos to authenticated;

create policy fechamentos_leitura on public.fechamentos for select to authenticated
  using (tenant_id = (select public.get_my_tenant_id()));
create policy fechamentos_inclusao on public.fechamentos for insert to authenticated
  with check (tenant_id = (select public.get_my_tenant_id()) and (select public.pode_mexer_no_financeiro()));
create policy fechamentos_alteracao on public.fechamentos for update to authenticated
  using (tenant_id = (select public.get_my_tenant_id()) and (select public.pode_mexer_no_financeiro()))
  with check (tenant_id = (select public.get_my_tenant_id()) and (select public.pode_mexer_no_financeiro()));

-- Quem fechou e quando são carimbados aqui, não aceitos da tela.
create or replace function public.carimbar_fechamento()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.atualizado_em := now();
  if new.fechado_em is null then
    new.fechado_por := null;
  elsif tg_op = 'INSERT' or old.fechado_em is null then
    new.fechado_em := now();
    new.fechado_por := auth.uid();
  else
    new.fechado_em := old.fechado_em;
    new.fechado_por := old.fechado_por;
  end if;
  return new;
end;
$$;
revoke execute on function public.carimbar_fechamento() from public, anon;

create or replace trigger carimbar_fechamento
  before insert or update on public.fechamentos
  for each row execute function public.carimbar_fechamento();

-- O mês do lançamento é o do DRE: a mesma regra de src/lib/dataLancamento.ts.
create or replace function public.mes_do_lancamento(r public.financial_records)
returns text
language sql
immutable
set search_path = public
as $$
  select left(coalesce(r."competenceDate", r."dueDate", r."paymentDate"), 7);
$$;

create or replace function public.travar_mes_fechado()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mes_antes  text;
  v_mes_depois text;
  v_tenant     uuid;
  v_travado    text;
begin
  -- Só o que vem de alguém logado (inclusive pelas funções de conciliação e
  -- compensação). Sync, webhook e agendamentos não têm usuário.
  if auth.uid() is null then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  if tg_op <> 'INSERT' then v_mes_antes := public.mes_do_lancamento(old); v_tenant := old.tenant_id; end if;
  if tg_op <> 'DELETE' then v_mes_depois := public.mes_do_lancamento(new); v_tenant := new.tenant_id; end if;

  -- Alteração que não mexe no resultado do mês passa: baixa, conta, conciliação.
  if tg_op = 'UPDATE'
     and v_mes_antes is not distinct from v_mes_depois
     and new.amount is not distinct from old.amount
     and new.type is not distinct from old.type
     and new."rubricId" is not distinct from old."rubricId"
     and new.category is not distinct from old.category
     and new.split_rubrics is not distinct from old.split_rubrics
     and new.split_revenue is not distinct from old.split_revenue
     and new.product_id is not distinct from old.product_id
     and new.non_operating is not distinct from old.non_operating
     and new.tenant_id is not distinct from old.tenant_id then
    return new;
  end if;

  select f.mes into v_travado
    from public.fechamentos f
   where f.tenant_id = v_tenant and f.fechado_em is not null
     and f.mes in (v_mes_antes, v_mes_depois)
   order by f.mes limit 1;

  if v_travado is not null then
    raise exception 'O mês %/% está fechado. Reabra o fechamento do mês para alterar este lançamento.',
      right(v_travado, 2), left(v_travado, 4) using errcode = '23514';
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
revoke execute on function public.travar_mes_fechado() from public, anon, authenticated;

create or replace trigger b_travar_mes_fechado
  before insert or update or delete on public.financial_records
  for each row execute function public.travar_mes_fechado();
