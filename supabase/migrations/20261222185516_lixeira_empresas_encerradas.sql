-- Cópia de segurança do que sai do sistema em 22/12/2026: só a MirAI Consult
-- continua usando o Ancóra. Fica num schema fora da API, sem acesso para o app,
-- e é apagada sozinha em 30 dias (agendamento "lixeira-expira", criado no
-- roteiro supabase/manual/20261222_colar_no_sql_editor.sql).
-- A segunda "MirAI Consult" (c499ba70…, 67 lançamentos de 2025, sem usuários)
-- NÃO entra: 17 lançamentos dela não existem na empresa principal.
create schema if not exists lixeira_2026_12_22;
revoke all on schema lixeira_2026_12_22 from public, anon, authenticated;

create table lixeira_2026_12_22.empresas as
  select * from public.organization_settings
  where id not in ('12342e47-5baf-4db4-a99d-e26fd1ede8ce', 'c499ba70-0ee0-4d8f-87ca-c907cdaf6000');

create table lixeira_2026_12_22.financial_records as
  select * from public.financial_records where tenant_id in (select id from lixeira_2026_12_22.empresas);
create table lixeira_2026_12_22.clients as
  select * from public.clients where tenant_id in (select id from lixeira_2026_12_22.empresas);
create table lixeira_2026_12_22.chart_of_accounts as
  select * from public.chart_of_accounts where tenant_id in (select id from lixeira_2026_12_22.empresas);
create table lixeira_2026_12_22.notifications as
  select * from public.notifications where tenant_id in (select id from lixeira_2026_12_22.empresas);
create table lixeira_2026_12_22.revenue_types as
  select * from public.revenue_types where tenant_id in (select id from lixeira_2026_12_22.empresas);
create table lixeira_2026_12_22.banks as
  select * from public.banks where tenant_id in (select id from lixeira_2026_12_22.empresas);
create table lixeira_2026_12_22.general_notes as
  select * from public.general_notes where tenant_id in (select id from lixeira_2026_12_22.empresas);
create table lixeira_2026_12_22.profiles as
  select * from public.profiles where tenant_id in (select id from lixeira_2026_12_22.empresas);
create table lixeira_2026_12_22.tenant_members as
  select * from public.tenant_members where tenant_id in (select id from lixeira_2026_12_22.empresas);

-- Logins que só existiam para essas empresas. Quem também é da MirAI e o
-- super admin ficam.
create table lixeira_2026_12_22.auth_users as
  select u.* from auth.users u
  where coalesce((select p.tenant_id from public.profiles p where p.id = u.id),
                 nullif(u.raw_app_meta_data ->> 'tenant_id', '')::uuid)
        in (select id from lixeira_2026_12_22.empresas)
    and not exists (select 1 from public.tenant_members m
                    where m.user_id = u.id and m.tenant_id = '12342e47-5baf-4db4-a99d-e26fd1ede8ce')
    and not exists (select 1 from public.profiles p where p.id = u.id and coalesce(p.is_super_admin, false));

revoke all on all tables in schema lixeira_2026_12_22 from public, anon, authenticated;
