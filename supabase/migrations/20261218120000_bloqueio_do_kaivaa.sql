-- O BLOQUEIO DO KAIVAA É DECIDIDO AQUI (18/12/2026, pedido do Diego: "quero que
-- tudo seja no Ancóra").
--
-- O Kaivaa não decide mais quem está inadimplente. A cada 10 minutos a função
-- `ancora-sincronizar` do Kaivaa chama `kaivaa_sincronizar` com uma chave: manda a
-- lista das contas dele (para a escolha "Conta no Kaivaa" no cliente) e recebe,
-- por conta, o que o Ancóra decidiu. O Kaivaa só obedece.
--
-- A regra (só aqui):
--   • conta a cobrança de Receita com status 'Atrasado' (o mesmo que a tela mostra;
--     cartão em processamento fica 'Pendente' e não conta) e com o produto Kaivaa,
--     no produto principal ou no rateio;
--   • o cliente precisa estar ligado a uma conta do Kaivaa (clients.kaivaa_tenant_id);
--   • do 1º ao 4º dia de atraso da mais antiga: 'disparo' (aviso na tela e disparos
--     em massa travados); do 5º dia em diante: 'total' (tela "boleto a pagar", e a IA,
--     os disparos e a prospecção param).

alter table public.clients add column if not exists kaivaa_tenant_id uuid;
comment on column public.clients.kaivaa_tenant_id is
  'A conta deste cliente no Kaivaa. É por ela que a cobrança atrasada do produto Kaivaa bloqueia a conta lá.';

-- As contas do Kaivaa, para a escolha no cliente. Quem grava é o Kaivaa, pela kaivaa_sincronizar.
create table if not exists public.kaivaa_contas (
  id        uuid primary key,
  nome      text not null,
  visto_em  timestamptz not null default now()
);
alter table public.kaivaa_contas enable row level security;
drop policy if exists kaivaa_contas_ler on public.kaivaa_contas;
create policy kaivaa_contas_ler on public.kaivaa_contas for select to authenticated using (true);

-- O hash da chave que o Kaivaa usa. A chave em si fica só no Kaivaa.
create table if not exists public.kaivaa_integracao (
  id           int primary key default 1 check (id = 1),
  token_hash   text not null,
  dias_bloqueio int not null default 5,
  ultima_leitura timestamptz
);
alter table public.kaivaa_integracao enable row level security;

insert into public.kaivaa_integracao (id, token_hash)
values (1, '99a5cb0dc53ff7639860e2353730d0543ccef9ed42770ee0dcf30374d704d0ca')
on conflict (id) do update set token_hash = excluded.token_hash;

-- A situação de cada conta do Kaivaa, como o Ancóra vê. Só leitura dos lançamentos.
create or replace function public.kaivaa_situacao()
returns jsonb
language sql stable security definer
set search_path = public
as $function$
  with cfg as (select dias_bloqueio from public.kaivaa_integracao where id = 1),
  kaivaa as (
    select id, tenant_id from public.products
    where id = '76dce5c6-f450-4ce9-8ef9-282a138a3c33'
      -- Pela tela, só a empresa dona do produto; pela kaivaa_sincronizar (sem login), passa.
      and (auth.uid() is null or public.get_my_tenant_id() = tenant_id)
  ),
  atrasadas as (
    select c.id as client_id, c.name, c.kaivaa_tenant_id,
           left(r."dueDate", 10)::date as vencimento,
           r.amount, r.asaas_invoice_url, r.description
    from public.financial_records r
    join kaivaa k on k.tenant_id = r.tenant_id
    join public.clients c on c.id = r."companyId"
    where r.type = 'Receita'
      and r.status = 'Atrasado'
      and coalesce(r.is_negative, false) = false
      and left(r."dueDate", 10) ~ '^\d{4}-\d{2}-\d{2}$'
      and left(r."dueDate", 10)::date < current_date
      and (r.product_id = k.id
           or exists (select 1 from jsonb_array_elements(
                        case when jsonb_typeof(r.split_revenue) = 'array' then r.split_revenue else '[]'::jsonb end) s
                      where s->>'product_id' = k.id))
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
    'sem_conta', coalesce((
      select jsonb_agg(jsonb_build_object('cliente', name, 'vencimento', v, 'dias', current_date - v))
      from (select name, min(vencimento) v from atrasadas where kaivaa_tenant_id is null group by name) x
    ), '[]'::jsonb)
  );
$function$;

revoke all on function public.kaivaa_situacao() from public, anon;
grant execute on function public.kaivaa_situacao() to authenticated;

-- A porta do Kaivaa: confere a chave, guarda a lista de contas e devolve a situação.
create or replace function public.kaivaa_sincronizar(p_token text, p_contas jsonb default '[]'::jsonb)
returns jsonb
language plpgsql security definer
set search_path = public
as $function$
begin
  if p_token is null or not exists (
    select 1 from public.kaivaa_integracao
    where id = 1 and token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
  ) then
    raise exception 'Chave inválida';
  end if;

  insert into public.kaivaa_contas (id, nome, visto_em)
  select (e->>'id')::uuid, coalesce(nullif(e->>'nome', ''), '(sem nome)'), now()
  from jsonb_array_elements(case when jsonb_typeof(p_contas) = 'array' then p_contas else '[]'::jsonb end) e
  where e->>'id' ~ '^[0-9a-f-]{36}$'
  on conflict (id) do update set nome = excluded.nome, visto_em = excluded.visto_em;

  update public.kaivaa_integracao set ultima_leitura = now() where id = 1;

  return public.kaivaa_situacao();
end;
$function$;

revoke all on function public.kaivaa_sincronizar(text, jsonb) from public;
grant execute on function public.kaivaa_sincronizar(text, jsonb) to anon, authenticated;

-- A ligação de partida (18/12/2026): pela assinatura do Asaas que o Kaivaa conhece e, sem ela,
-- pelo cadastro do Asaas. Os outros clientes do Kaivaa se ligam no próprio cliente, em "Conta no Kaivaa".
update public.clients c set kaivaa_tenant_id = m.tenant::uuid
from (values
  ('cacus_000203857268', 'b9380cff-e5f3-4b45-958c-de592f48a4bc'), -- Caprezii
  ('cacus_000197920963', '503ccc54-5cbd-4cb8-ad6a-a44073ce7d16'), -- Riviere → Grupo Guara
  ('cacus_000167537943', '99e6b22d-110f-4017-bfd5-df6cacb9b9c3'), -- Boteco do Tala
  ('cacus_000187147932', '384171a5-cf80-416b-8dac-3bac0a15d0b7'), -- Jacobsen → Odonto Excellence
  ('c1786544623220',     '2fa98442-6e66-448e-ae09-8ad674d32872'), -- Maximiza → Sadege
  ('cacus_000205674742', '668f8610-86c0-431c-95b4-1b65f15980fe'), -- Fuoco
  ('cacus_000193754399', 'a6bdab55-77e2-4236-8987-13d5c34b581f'), -- Premium Comunicação
  ('cacus_000205823776', '796c17d5-9007-4658-b991-156b228bc8de'), -- AM Representação
  ('cacus_000206709034', 'ebbde33b-6911-4e6f-93b3-e05efab60b74'), -- Bokerão
  ('cacus_000200403406', 'dc11776b-ae8c-4e27-af66-a230a4e81d48'), -- Kaue & Irineu
  ('cacus_000192181883', 'a172ae4d-9ef6-4eb3-aa8c-8a1fe32c22f1'), -- Parceria Leilões
  ('cacus_000193920175', '10a5d1d7-9456-46c7-8f65-67b710b6b38d'), -- Beatriz Ferraz → Ferraz
  ('cacus_000192026368', '2aa2957f-d13c-45ec-bb0d-6e4059356950'), -- Boa
  ('cacus_000167767223', 'dc034528-e932-4690-b7e6-64bea3316ca7'), -- Fontana
  ('cacus_000189413047', '368bf9c7-f1e9-4aa3-ac98-b698696b5cd2'), -- Samuray
  ('cacus_000190405720', '8815cc16-1f80-4934-a350-da139cad2f12'), -- Consulado
  ('cacus_000157693013', '587cb166-f5a6-4be1-9e30-4ead9ba16a43'), -- Battlefield
  ('c1769791617778',     'e00d9bbd-42b8-4fd1-a49b-8c3ac6292859'), -- Clínica Huk
  ('cacus_000220231143', 'eb6eacd6-527c-4a99-9444-f56c9c18e04c'), -- Beto Calhas
  ('cacus_000210898618', '72b60005-0536-4e64-ba7a-608387e5c2cd'), -- GDO
  ('cacus_000210892690', 'e5bdf782-9681-4a67-8333-7ce64fc53f2e'), -- Dezuneldi → Balões São Roque
  ('cacus_000203296902', '5e4950eb-5931-400f-adcc-5626602de1dc'), -- Dining2Room → Te2 Live
  ('cacus_000197821589', 'e1cfab5f-0c4b-477e-9c37-746ca368d849'), -- Love Sugar → Ju Nicolau
  ('c1795019411725',     '5106e7f5-21c5-46ab-baab-2ab4f7da89ac'), -- Saúde Oral
  ('c1795019212122',     '788194da-cb94-441f-8187-d07870b23741'), -- Marcos Paulo Miranda
  ('cacus_000173469484', '14dddae3-17bb-4e00-9c56-87f15578ce9c'), -- Paulo Barros
  ('cacus_000208657002', '6a678577-0276-46c4-a341-51ae34e5950b'), -- Passeio San Miguel
  ('cacus_000220793825', '558d82b1-a505-4c2e-8160-8e80be13d492')  -- RSSC
) as m(client_id, tenant)
where c.id = m.client_id and c.kaivaa_tenant_id is null;
