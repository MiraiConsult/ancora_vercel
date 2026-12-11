// Supabase Edge Function: kaivaa-repasses
// Lê do Kaivaa (MDT Cobranças) o que há para repassar aos credores: previsto,
// atrasado, a repassar, em trânsito e repassado, por credor e mês, mais os PIX
// já disparados. Só leitura e só agregado: nenhum dado de devedor chega aqui.
//
// Secret: KAIVAA_REPASSES_TOKEN (o hash dele fica em integracao_tokens, no Kaivaa).
// A URL e a chave pública (anon) do projeto do Kaivaa são públicas por natureza e
// vão como padrão; KAIVAA_URL e KAIVAA_ANON_KEY só existem para trocá-las.
// Atende só a empresa dona da conta Asaas (ASAAS_TENANT_ID), com o JWT do usuário.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const KAIVAA_URL = Deno.env.get('KAIVAA_URL') || 'https://qbinftaakvyjvihkbcjn.supabase.co';
const KAIVAA_ANON_KEY = Deno.env.get('KAIVAA_ANON_KEY') ||
  'sb_publishable_g1GgUntGOw2JTfpMM-4ngg_LXFMQVI9';
const KAIVAA_REPASSES_TOKEN = Deno.env.get('KAIVAA_REPASSES_TOKEN') || '';
const ASAAS_TENANT_ID = Deno.env.get('ASAAS_TENANT_ID') || '';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    if (!KAIVAA_REPASSES_TOKEN) throw new Error('KAIVAA_REPASSES_TOKEN não configurado nas secrets da função.');
    if (!ASAAS_TENANT_ID) throw new Error('ASAAS_TENANT_ID não configurado nas secrets da função.');

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) throw new Error('Não autorizado.');

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: authHeader } } },
    );
    const { data: { user }, error: userErr } = await supabase.auth.getUser();
    if (userErr || !user) throw new Error('Sessão inválida.');

    // Mesmo guard do asaas-proxy: a empresa vale no token e no perfil lido com a chave de serviço.
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const { data: profile } = await admin.from('profiles')
      .select('tenant_id, role, permissions').eq('id', user.id).maybeSingle();
    if (user.app_metadata?.tenant_id !== ASAAS_TENANT_ID || profile?.tenant_id !== ASAAS_TENANT_ID) {
      throw new Error('Repasses do MDT não estão habilitados para esta empresa.');
    }
    if (profile?.role !== 'admin' && profile?.permissions?.finance !== true) {
      throw new Error('Sem permissão para o financeiro.');
    }

    const res = await fetch(`${KAIVAA_URL}/rest/v1/rpc/repasses_para_ancora`, {
      method: 'POST',
      // Só o apikey: a chave publishable não é JWT e não vai em Authorization.
      headers: { 'Content-Type': 'application/json', apikey: KAIVAA_ANON_KEY },
      body: JSON.stringify({ p_token: KAIVAA_REPASSES_TOKEN }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) throw new Error(`Kaivaa respondeu ${res.status}.`);

    return json({ success: true, ...data });
  } catch (e) {
    return json({ success: false, error: (e as Error).message }, 400);
  }
});
