-- OS AVISOS DA MENSALIDADE DO KAIVAA SAEM PELO QUE O ANCÓRA DIZ (18/12/2026).
-- A kaivaa_situacao passa a devolver também 'avisos': cada mensalidade da Mirai (Kaivaa, Hello Growth,
-- Hello Rating) de
-- cliente ligado a uma conta que vence nos próximos 3 dias (Pendente) ou está atrasada há até
-- 10 dias (Atrasado), com o link e a forma de pagamento. O Kaivaa manda os lembretes pelo
-- WhatsApp do CS (3 dias antes, no dia, 1 e 4 dias depois, e no bloqueio), no lugar dos do Asaas.

create or replace function public.kaivaa_situacao()
returns jsonb
language sql stable security definer
set search_path = public
as $function$
  with cfg as (select dias_bloqueio from public.kaivaa_integracao where id = 1),
  kaivaa as (
    select id, tenant_id from public.products
    where id = '76dce5c6-f450-4ce9-8ef9-282a138a3c33'
      and (auth.uid() is null or public.get_my_tenant_id() = tenant_id)
  ),
  do_kaivaa as (
    select r.*, c.name, c.kaivaa_tenant_id, left(r."dueDate", 10)::date as vencimento
    from public.financial_records r
    join kaivaa k on k.tenant_id = r.tenant_id
    join public.clients c on c.id = r."companyId"
    where r.type = 'Receita'
      and r.status in ('Atrasado', 'Pendente')
      and coalesce(r.is_negative, false) = false
      and left(r."dueDate", 10) ~ '^\d{4}-\d{2}-\d{2}$'
      and (r.product_id = k.id
           or exists (select 1 from jsonb_array_elements(
                        case when jsonb_typeof(r.split_revenue) = 'array' then r.split_revenue else '[]'::jsonb end) s
                      where s->>'product_id' = k.id))
  ),
  atrasadas as (
    select id as record_id, name, kaivaa_tenant_id, vencimento, amount, asaas_invoice_url, description
    from do_kaivaa
    where status = 'Atrasado' and vencimento < current_date
  ),
  por_conta as (
    select kaivaa_tenant_id,
           min(vencimento) as vencimento,
           (current_date - min(vencimento)) as dias,
           sum(amount) as total,
           count(*) as n,
           (array_agg(asaas_invoice_url order by vencimento) filter (where asaas_invoice_url is not null))[1] as link,
           jsonb_agg(jsonb_build_object('cliente', name, 'vencimento', vencimento, 'valor', amount,
                                        'descricao', description, 'link', asaas_invoice_url)
                     order by vencimento) as cobrancas
    from atrasadas
    where kaivaa_tenant_id is not null
    group by kaivaa_tenant_id
  ),
  -- Os lembretes cobrem as mensalidades da Mirai do cliente (Kaivaa, Hello Growth, Hello Rating),
  -- para o Asaas poder ficar calado no cadastro todo. O bloqueio continua só pelo Kaivaa.
  da_mirai as (
    select r.*, c.kaivaa_tenant_id, left(r."dueDate", 10)::date as vencimento
    from public.financial_records r
    join kaivaa k on k.tenant_id = r.tenant_id
    join public.clients c on c.id = r."companyId"
    where r.type = 'Receita'
      and r.status in ('Atrasado', 'Pendente')
      and coalesce(r.is_negative, false) = false
      and left(r."dueDate", 10) ~ '^\d{4}-\d{2}-\d{2}$'
      and (r.product_id in ('76dce5c6-f450-4ce9-8ef9-282a138a3c33', 'bef6d251-ec6a-40ff-83d2-da2edd1ce8fc', '641e14f9-ccc6-4ab9-aade-3b859f725cc2')
           or exists (select 1 from jsonb_array_elements(
                        case when jsonb_typeof(r.split_revenue) = 'array' then r.split_revenue else '[]'::jsonb end) s
                      where s->>'product_id' in ('76dce5c6-f450-4ce9-8ef9-282a138a3c33', 'bef6d251-ec6a-40ff-83d2-da2edd1ce8fc', '641e14f9-ccc6-4ab9-aade-3b859f725cc2')))
  ),
  avisos as (
    select d.kaivaa_tenant_id, coalesce(d.asaas_payment_id, d.id) as payment_id, d.vencimento,
           round(d.amount * 100)::int as valor_cents, d.asaas_invoice_url as link, d.status,
           coalesce(s.billing_type, 'UNDEFINED') as forma
    from da_mirai d
    left join lateral (
      select billing_type from public.subscriptions s
      where s.asaas_id = d.asaas_subscription_id limit 1
    ) s on true
    where d.kaivaa_tenant_id is not null
      and d.asaas_invoice_url is not null
      and ((d.status = 'Pendente' and d.vencimento between current_date and current_date + 3)
        or (d.status = 'Atrasado' and d.vencimento between current_date - 10 and current_date - 1))
  )
  select jsonb_build_object(
    'dias_bloqueio', (select dias_bloqueio from cfg),
    'contas', coalesce((
      select jsonb_agg(jsonb_build_object(
        'tenant_id', p.kaivaa_tenant_id,
        'bloqueio', case when p.dias >= (select dias_bloqueio from cfg) then 'total' else 'disparo' end,
        'dias_atraso', p.dias,
        'vencimento', p.vencimento,
        'valor_cents', round(p.total * 100)::int,
        'boleto_url', p.link,
        'cobrancas', p.cobrancas))
      from por_conta p), '[]'::jsonb),
    'avisos', coalesce((
      select jsonb_agg(jsonb_build_object(
        'tenant_id', a.kaivaa_tenant_id, 'payment_id', a.payment_id, 'vencimento', a.vencimento,
        'valor_cents', a.valor_cents, 'link', a.link, 'status', a.status, 'forma', a.forma))
      from avisos a), '[]'::jsonb),
    'sem_conta', coalesce((
      select jsonb_agg(jsonb_build_object('cliente', name, 'vencimento', v, 'dias', current_date - v))
      from (select name, min(vencimento) v from atrasadas where kaivaa_tenant_id is null group by name) x
    ), '[]'::jsonb)
  );
$function$;

revoke all on function public.kaivaa_situacao() from public, anon;
grant execute on function public.kaivaa_situacao() to authenticated;
