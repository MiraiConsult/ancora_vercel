-- ============================================================================
-- ROTEIRO PARA COLAR NO SQL EDITOR DO SUPABASE (uma vez só)
-- https://supabase.com/dashboard/project/ajdqvacuudavitiehopy/sql/new
--
-- Por que à mão: o conector que o Claude usa recusa DELETE e DROP. Tudo o que
-- não apaga nada já foi aplicado por ele em 22/12/2026.
--
-- O que este roteiro faz:
--   1. Apaga os dados das 12 empresas que não usam mais o Ancóra e os 13
--      logins que só existiam para elas. Fica só a MirAI Consult.
--   2. Apaga a parte dessas empresas no backup antigo (schema backup_2026_01_05).
--   3. Confere as ligações de conta e cliente nos lançamentos que ficaram.
--   4. Apaga políticas repetidas e três funções mortas.
--   5. Agenda a limpeza da cópia de segurança (30 dias) e dos eventos antigos
--      do webhook.
--
-- Antes de apagar, tudo foi copiado para o schema lixeira_2026_12_22, que o
-- app não enxerga. É dele que vem a lista do que sai: confira com
--   select name from lixeira_2026_12_22.empresas order by 1;
--   select email from lixeira_2026_12_22.auth_users order by 1;
--
-- NÃO sai: a segunda "MirAI Consult" (c499ba70…, 67 lançamentos de 2025, sem
-- usuários). 17 lançamentos dela não existem na empresa principal.
--
-- Roda tudo numa transação: se qualquer passo falhar, nada é apagado.
-- ============================================================================

begin;

-- As exclusões abaixo não são copiadas para o histórico de alterações.
set local ancora.sem_historico = '1';

-- 1) Dados das empresas que saíram -------------------------------------------
delete from public.financial_records where tenant_id in (select id from lixeira_2026_12_22.empresas);
delete from public.chart_of_accounts where tenant_id in (select id from lixeira_2026_12_22.empresas);
delete from public.notifications     where tenant_id in (select id from lixeira_2026_12_22.empresas);
delete from public.revenue_types     where tenant_id in (select id from lixeira_2026_12_22.empresas);
delete from public.banks             where tenant_id in (select id from lixeira_2026_12_22.empresas);
delete from public.general_notes     where tenant_id in (select id from lixeira_2026_12_22.empresas);

-- Logins que só existiam para essas empresas.
delete from auth.users where id in (select id from lixeira_2026_12_22.auth_users);

-- A empresa em si. Clientes, perfis, acessos e fornecedores dela saem junto
-- (ON DELETE CASCADE).
delete from public.organization_settings where id in (select id from lixeira_2026_12_22.empresas);

-- 2) A parte delas no backup de 05/01/2026 -----------------------------------
delete from backup_2026_01_05.chart_of_accounts     where tenant_id in (select id from lixeira_2026_12_22.empresas);
delete from backup_2026_01_05.clients               where tenant_id in (select id from lixeira_2026_12_22.empresas);
delete from backup_2026_01_05.profiles              where tenant_id in (select id from lixeira_2026_12_22.empresas);
delete from backup_2026_01_05.revenue_types         where tenant_id in (select id from lixeira_2026_12_22.empresas);
delete from backup_2026_01_05.organization_settings where id in (select id from lixeira_2026_12_22.empresas);

-- 3) Ligações de conta e cliente, agora conferidas contra o que ficou ---------
alter table public.financial_records validate constraint financial_records_conta_fk;
alter table public.financial_records validate constraint financial_records_cliente_fk;

-- 4) Políticas repetidas e funções mortas -------------------------------------
-- Cada tabela tinha duas políticas com a mesma regra. Fica a "Tenant Isolation Policy".
drop policy if exists banks_tenant_policy on public.banks;
drop policy if exists chart_of_accounts_delete on public.chart_of_accounts;
drop policy if exists chart_of_accounts_insert on public.chart_of_accounts;
drop policy if exists chart_of_accounts_read on public.chart_of_accounts;
drop policy if exists chart_of_accounts_update on public.chart_of_accounts;
drop policy if exists tenant_isolation on public.clients;
drop policy if exists financial_records_tenant_policy on public.financial_records;
drop policy if exists general_notes_tenant_policy on public.general_notes;
drop policy if exists revenue_types_tenant_policy on public.revenue_types;
drop policy if exists "Allow users to manage their own organization" on public.organization_settings;
drop policy if exists organization_settings_tenant_policy on public.organization_settings;

drop function if exists public.import_chart_of_accounts(jsonb);
drop function if exists public.import_financial_records(jsonb);
drop function if exists public.ensure_tenant_column(text);

-- Eventos "o cliente abriu o boleto": não mudam nada e não são mais guardados.
delete from public.asaas_webhook_events
 where event in ('PAYMENT_CHECKOUT_VIEWED', 'PAYMENT_BANK_SLIP_VIEWED');

commit;

-- 5) Limpezas agendadas -------------------------------------------------------
-- A cópia de segurança some sozinha em 22/01/2027.
select cron.schedule('lixeira-expira', '0 6 * * *', $job$
  do $do$
  begin
    if now() >= timestamptz '2027-01-22' then
      drop schema if exists lixeira_2026_12_22 cascade;
      perform cron.unschedule('lixeira-expira');
    end if;
  end
  $do$;
$job$);

-- Eventos do webhook com mais de um ano, toda segunda-feira.
select cron.schedule('limpar-eventos-asaas', '30 6 * * 1', $job$
  delete from public.asaas_webhook_events where received_at < now() - interval '12 months';
$job$);

-- Conferência: deve sobrar 2 empresas (as duas MirAI Consult) e 6 logins.
select (select count(*) from public.organization_settings) as empresas,
       (select count(*) from auth.users) as logins,
       (select count(*) from public.financial_records) as lancamentos;
