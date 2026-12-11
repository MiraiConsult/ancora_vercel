// Supabase Edge Function: uso-anthropic
// Quanto cada chave da API da Anthropic gastou num mês, em dólar, para repartir
// o custo de IA entre os sistemas (Hello Growth, Kaivaa, MDT...). Só leitura.
//
// Secret: ANTHROPIC_ADMIN_KEY (chave de administração, sk-ant-admin..., só lê uso e custo).
// Corpo: { "mes": "2026-11" }. Atende só a empresa dona da conta Asaas, com o JWT do usuário.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { CustoModelo, UsoChaveModelo, custoPorChave, somarUso } from '../_shared/usoIa.ts';

const ADMIN_KEY = Deno.env.get('ANTHROPIC_ADMIN_KEY') || '';
const ASAAS_TENANT_ID = Deno.env.get('ASAAS_TENANT_ID') || '';
const API = 'https://api.anthropic.com/v1/organizations';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

async function anthropic(path: string, params: [string, string][]) {
  const qs = new URLSearchParams(params).toString();
  const res = await fetch(`${API}${path}?${qs}`, {
    headers: { 'x-api-key': ADMIN_KEY, 'anthropic-version': '2023-06-01' },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message || `Anthropic respondeu ${res.status} em ${path}.`);
  return data;
}

/** Percorre as páginas de um relatório (um bucket por dia). */
async function relatorio(path: string, base: [string, string][]): Promise<any[]> {
  const buckets: any[] = [];
  let pagina = '';
  for (let i = 0; i < 20; i++) {
    const page = await anthropic(path, pagina ? [...base, ['page', pagina]] : base);
    buckets.push(...(page.data || []));
    if (!page.has_more || !page.next_page) break;
    pagina = page.next_page;
  }
  return buckets;
}

const n = (v: unknown) => Number(v) || 0;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  try {
    if (!ADMIN_KEY) throw new Error('ANTHROPIC_ADMIN_KEY não configurada nas secrets da função.');
    if (!ASAAS_TENANT_ID) throw new Error('ASAAS_TENANT_ID não configurado nas secrets da função.');

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) throw new Error('Não autorizado.');
    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: authHeader } } });
    const { data: { user }, error: userErr } = await supabase.auth.getUser();
    if (userErr || !user) throw new Error('Sessão inválida.');
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const { data: profile } = await admin.from('profiles')
      .select('tenant_id, role, permissions').eq('id', user.id).maybeSingle();
    if (user.app_metadata?.tenant_id !== ASAAS_TENANT_ID || profile?.tenant_id !== ASAAS_TENANT_ID) {
      throw new Error('Uso de IA não está habilitado para esta empresa.');
    }
    if (profile?.role !== 'admin' && profile?.permissions?.finance !== true) {
      throw new Error('Sem permissão para o financeiro.');
    }

    const { mes } = await req.json().catch(() => ({}));
    if (!/^\d{4}-\d{2}$/.test(String(mes || ''))) throw new Error('Informe o mês no formato AAAA-MM.');
    const [a, m] = String(mes).split('-').map(Number);
    const de = `${mes}-01T00:00:00Z`;
    const ate = `${m === 12 ? a + 1 : a}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01T00:00:00Z`;

    const [usoB, custoB, chavesP] = await Promise.all([
      relatorio('/usage_report/messages', [
        ['starting_at', de], ['ending_at', ate], ['bucket_width', '1d'], ['limit', '31'],
        ['group_by[]', 'api_key_id'], ['group_by[]', 'model'],
      ]),
      relatorio('/cost_report', [
        ['starting_at', de], ['ending_at', ate], ['bucket_width', '1d'], ['limit', '31'],
        ['group_by[]', 'description'],
      ]),
      anthropic('/api_keys', [['limit', '1000']]),
    ]);

    const uso: UsoChaveModelo[] = [];
    for (const b of usoB) for (const r of b.results || []) {
      if (!r.api_key_id) continue; // uso sem chave (console, workbench) não é de sistema nenhum
      uso.push({
        api_key_id: r.api_key_id, model: r.model || '',
        entrada: n(r.uncached_input_tokens), saida: n(r.output_tokens),
        cache_leitura: n(r.cache_read_input_tokens),
        cache_escrita: n(r.cache_creation?.ephemeral_5m_input_tokens) + n(r.cache_creation?.ephemeral_1h_input_tokens),
      });
    }

    // O custo vem em centavos de dólar, como texto decimal.
    const custos: CustoModelo[] = [];
    let totalUsd = 0;
    for (const b of custoB) for (const r of b.results || []) {
      const usd = n(r.amount) / 100;
      totalUsd += usd;
      custos.push({ model: r.model || '', usd });
    }

    const nomes = new Map<string, { nome: string; workspace_id: string | null; status: string }>();
    for (const k of chavesP.data || []) nomes.set(k.id, { nome: k.name || k.id, workspace_id: k.workspace_id || null, status: k.status || '' });

    const chaves = custoPorChave(somarUso(uso), custos, totalUsd).map(c => ({
      ...c, ...(nomes.get(c.api_key_id) || { nome: `Chave ${c.api_key_id.slice(-6)} (apagada)`, workspace_id: null, status: 'apagada' }),
    }));

    return json({ success: true, mes, total_usd: Math.round(totalUsd * 100) / 100, chaves });
  } catch (e) {
    return json({ success: false, error: (e as Error).message }, 400);
  }
});
