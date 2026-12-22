-- O agendador não sabia se o sync tinha funcionado: ele esperava 5 segundos,
-- desistia e marcava "sucesso" de qualquer jeito. Agora a própria função
-- registra cada rodada aqui, e um vigia avisa quando a última boa fica velha.

-- 1) Situação de cada tipo de rodada (uma linha por empresa e modo; não cresce).
create table if not exists public.sync_situacao (
  tenant_id        uuid not null references public.organization_settings(id) on delete cascade,
  modo             text not null check (modo in ('completo', 'extrato')),
  ultima_tentativa timestamptz,
  ultimo_sucesso   timestamptz,
  ultima_falha     timestamptz,
  erro             text,
  falhas_seguidas  integer not null default 0,
  duracao_ms       integer,
  contagens        jsonb,
  primary key (tenant_id, modo)
);
alter table public.sync_situacao enable row level security;
revoke all on public.sync_situacao from public, anon, authenticated;
grant select on public.sync_situacao to authenticated;
create policy sync_situacao_leitura on public.sync_situacao for select to authenticated
  using (tenant_id = (select public.get_my_tenant_id()));

-- Chamada pelo asaas-sync (chave de serviço) no fim de cada rodada.
create or replace function public.registrar_sync(
  p_tenant uuid, p_modo text, p_ok boolean, p_erro text default null,
  p_duracao_ms integer default null, p_contagens jsonb default null
) returns void
language sql
security definer
set search_path = public
as $$
  insert into public.sync_situacao as s
    (tenant_id, modo, ultima_tentativa, ultimo_sucesso, ultima_falha, erro, falhas_seguidas, duracao_ms, contagens)
  values (
    p_tenant, p_modo, now(),
    case when p_ok then now() end,
    case when not p_ok then now() end,
    case when not p_ok then left(coalesce(p_erro, 'erro sem mensagem'), 500) end,
    case when p_ok then 0 else 1 end,
    p_duracao_ms, p_contagens
  )
  on conflict (tenant_id, modo) do update set
    ultima_tentativa = now(),
    ultimo_sucesso   = case when p_ok then now() else s.ultimo_sucesso end,
    ultima_falha     = case when p_ok then s.ultima_falha else now() end,
    erro             = case when p_ok then null else left(coalesce(p_erro, 'erro sem mensagem'), 500) end,
    falhas_seguidas  = case when p_ok then 0 else s.falhas_seguidas + 1 end,
    duracao_ms       = p_duracao_ms,
    contagens        = case when p_ok then p_contagens else s.contagens end;
$$;
revoke execute on function public.registrar_sync(uuid, text, boolean, text, integer, jsonb) from public, anon, authenticated;
grant execute on function public.registrar_sync(uuid, text, boolean, text, integer, jsonb) to service_role;

-- 2) Vigia: extrato sem rodada boa há 20 minutos, ou rodada completa há 3 horas,
--    vira alerta no sino do sistema (um por dia).
create or replace function public.vigiar_sync()
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.notifications (id, tenant_id, title, message, type, "entityType", "createdAt", read)
  select
    'auto-' || s.tenant_id || '-sync-parado-' || s.modo || '-' || to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM-DD'),
    s.tenant_id,
    'Sincronização com o Asaas parada',
    case when s.modo = 'extrato' then 'A leitura do extrato' else 'A sincronização completa' end
      || ' não funciona desde '
      || coalesce(to_char(s.ultimo_sucesso at time zone 'America/Sao_Paulo', 'DD/MM "às" HH24:MI'), 'que foi ligada')
      || coalesce('. Último erro: ' || s.erro, '.')
      || ' O saldo e os lançamentos do Asaas podem estar desatualizados.',
    'Error', 'Finance',
    to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    false
  from public.sync_situacao s
  where coalesce(s.ultimo_sucesso, '-infinity'::timestamptz)
        < now() - case when s.modo = 'extrato' then interval '20 minutes' else interval '3 hours' end
  on conflict (id) do nothing;
$$;
revoke execute on function public.vigiar_sync() from public, anon, authenticated;

-- 3) Segredo do agendador no cofre. Ele ficava em texto puro dentro do comando
--    de cada agendamento; aqui é copiado de lá para o Vault, sem aparecer.
do $$
declare
  v_segredo text;
begin
  if exists (select 1 from vault.secrets where name = 'asaas_sync_secret') then return; end if;
  select (regexp_match(command, '''x-sync-secret'',\s*''([^'']+)'''))[1] into v_segredo
    from cron.job where jobname = 'asaas-sync-hourly';
  if v_segredo is null then
    raise exception 'Não achei o segredo no agendamento asaas-sync-hourly.';
  end if;
  perform vault.create_secret(v_segredo, 'asaas_sync_secret', 'Segredo que o agendador manda no cabeçalho x-sync-secret');
end;
$$;

-- 4) Uma função só para o agendador chamar as funções do sistema: lê o segredo
--    do cofre e espera até 150 segundos pela resposta (antes desistia em 5).
create or replace function public.chamar_funcao(p_nome text, p_corpo jsonb default '{}'::jsonb)
returns bigint
language sql
security definer
set search_path = public
as $$
  select net.http_post(
    url := 'https://ajdqvacuudavitiehopy.supabase.co/functions/v1/' || p_nome,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-sync-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'asaas_sync_secret')
    ),
    body := p_corpo,
    timeout_milliseconds := 150000
  );
$$;
revoke execute on function public.chamar_funcao(text, jsonb) from public, anon, authenticated;

-- 5) Agendamentos. A rodada completa saiu do minuto 0 para o 7, para não
--    começar junto com a do extrato.
select cron.schedule('asaas-sync-hourly', '7 * * * *', $cmd$select public.chamar_funcao('asaas-sync');$cmd$);
select cron.schedule('asaas-extrato-5min', '*/5 * * * *', $cmd$select public.chamar_funcao('asaas-sync', '{"modo":"extrato"}'::jsonb);$cmd$);
select cron.schedule('alerts-daily', '0 11 * * *', $cmd$select public.chamar_funcao('alerts-generate');$cmd$);
select cron.schedule('sync-vigia', '*/10 * * * *', $cmd$select public.vigiar_sync();$cmd$);
