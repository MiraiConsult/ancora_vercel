// Supabase Edge Function: asaas-sync
// Importa/sincroniza customers, payments (cobranças) e subscriptions (assinaturas)
// da conta Asaas para o sistema. Idempotente (upsert por asaas id).
// Autorização: JWT de usuário (botão no app) OU header x-sync-secret (cron).
// Corpo {"modo":"extrato"}: rodada rápida, só os últimos dias do extrato e o
// saldo (agendada a cada 5 minutos). Sem corpo: rodada completa (de hora em hora).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
  applySplit, baixasQueDuplicamPix, carregarClassificacao, clienteIgnorado, descricaoIgnorada, normalize,
} from '../_shared/cobrancaAsaas.ts';
import {
  CATEGORIA_DEVOLUCAO, RUBRICA_REPASSE_CREDOR, credoresDosRepasses, devolucoesDoExtrato, ehRepasseAoCredor,
} from '../_shared/pagamentos.ts';
import { lerTudo } from '../_shared/banco.ts';

const ASAAS_BASE_URL = Deno.env.get('ASAAS_BASE_URL') || 'https://api.asaas.com/v3';
const ASAAS_API_KEY = Deno.env.get('ASAAS_API_KEY') || '';
const SYNC_SECRET = Deno.env.get('ASAAS_SYNC_SECRET') || '';
// Asaas é exclusivo de um único tenant (conta única). Alvo do cron e guard do app.
const ASAAS_TENANT_ID = Deno.env.get('ASAAS_TENANT_ID') || '';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-sync-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const digits = (s: string) => (s || '').replace(/\D/g, '');

/** O extrato entra a partir daqui; o que veio antes fica como estava. */
const EXTRATO_DESDE = '2026-11-01';
const diasEntre = (a: string, b: string) =>
  Math.round((Date.parse(b.slice(0, 10)) - Date.parse(a.slice(0, 10))) / 86400000);

/** Quanto esperar o Asaas responder, por chamada. */
const TEMPO_LIMITE_MS = 25_000;

/**
 * Uma chamada ao Asaas. Quando o Asaas está instável ele responde 404, 429 ou
 * 5xx sem dizer o motivo, ou demora minutos: a chamada desiste em 25 s, tenta
 * mais uma vez e, se falhar de novo, diz que é instabilidade do Asaas.
 */
async function asaas(path: string) {
  const rota = path.split('?')[0];
  let ultimo = '';
  for (let tentativa = 1; tentativa <= 2; tentativa++) {
    if (tentativa > 1) await new Promise((r) => setTimeout(r, 2000));
    let res: Response;
    try {
      res = await fetch(`${ASAAS_BASE_URL}${path}`, {
        headers: { 'Content-Type': 'application/json', 'access_token': ASAAS_API_KEY },
        signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
      });
    } catch (e) {
      ultimo = (e as Error)?.name === 'TimeoutError' ? `sem resposta em ${TEMPO_LIMITE_MS / 1000} s` : 'falha de conexão';
      continue;
    }
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data;
    const motivo = data?.errors?.[0]?.description;
    // Erro explicado pelo Asaas (dado inválido, sem permissão) não melhora tentando de novo.
    if (motivo) throw new Error(motivo);
    ultimo = `erro ${res.status}`;
    if (!(res.status === 404 || res.status === 429 || res.status >= 500)) break;
  }
  console.warn(`asaas ${rota}: ${ultimo}`);
  throw new Error(
    `o Asaas não respondeu (${ultimo} em ${rota}). Costuma ser instabilidade do Asaas ` +
    '(status.asaas.com); o sistema tenta de novo sozinho a cada 5 minutos.',
  );
}

async function asaasList(path: string): Promise<any[]> {
  const all: any[] = [];
  let offset = 0;
  while (true) {
    const sep = path.includes('?') ? '&' : '?';
    const page = await asaas(`${path}${sep}limit=100&offset=${offset}`);
    all.push(...(page.data || []));
    if (!page.hasMore) break;
    offset += 100;
    if (offset > 100000) break; // trava de segurança
  }
  return all;
}

// Contas pagas pelo Asaas (boletos/tributos). Vira despesa no sistema.
// FAILED/CANCELLED não geram lançamento: dinheiro nenhum saiu.
function mapBillStatus(s: string): string | null {
  if (s === 'PAID') return 'Pago';
  if (['FAILED', 'CANCELLED', 'REFUNDED'].includes(s)) return null;
  return 'Pendente';
}

// Apaga em lotes: .in() com centenas de ids estoura o tamanho da URL.
async function deleteIn(admin: any, table: string, ids: string[]) {
  for (let i = 0; i < ids.length; i += 100) {
    const { error } = await admin.from(table).delete().in('id', ids.slice(i, i + 100));
    if (error) throw new Error(`Erro ao remover de ${table}: ` + error.message);
  }
}

/** Uma linha do extrato como lançamento (a classificar, salvo taxa, devolução e repasse ao credor). */
function linhaDoExtrato(
  t: any, tenantId: string, asaasBankId: string, rubricaTaxa: any, devolucao?: string, rubricaRepasse?: any,
) {
  const valor = Math.round((Number(t.value) || 0) * 100) / 100;
  const tipo = String(t.type || '');
  const data = String(t.date || '').slice(0, 10);
  const rubrica = devolucao ? null : tipo.includes('FEE') ? rubricaTaxa : rubricaRepasse;
  const classificada = !!rubrica;
  return {
    id: `fx${t.id}`,
    tenant_id: tenantId,
    description: t.description || tipo || 'Movimento Asaas',
    amount: valor,
    type: valor >= 0 ? 'Receita' : 'Despesa',
    status: 'Pago',
    dueDate: data,
    competenceDate: data,
    paymentDate: data,
    bankId: asaasBankId,
    asaas_transaction_id: t.id,
    category: devolucao ? CATEGORIA_DEVOLUCAO : classificada ? rubrica.rubricName : 'A CLASSIFICAR',
    rubricId: classificada ? rubrica.id : null,
    // Devolução conta no saldo (foi e voltou) e fica fora do DRE.
    needsValidation: !classificada && !devolucao,
    non_operating: !!devolucao,
    product_manual: false,
  };
}

/**
 * Extrato do Asaas para dentro do sistema.
 *
 * Tudo que mexe no saldo do Asaas entra. Cobrança, conta paga e transferência
 * feitas por aqui já existem e não entram de novo. PIX para quem já recebeu
 * repasse ao credor entra já classificado como repasse. Lançamento feito à mão com
 * o mesmo valor, até 5 dias da data, é ligado à linha do extrato e vira pago
 * nela, em vez de duplicar; a ligação fica em `conciliacoes`, para poder ser
 * desfeita na tela de conciliação. Taxa do Asaas entra já classificada;
 * transferência debitada e devolvida entra com as duas linhas marcadas como
 * devolução; o resto (PIX enviado ou recebido por fora, estorno) chega a
 * classificar, e é conciliado na mão. Linha que já entrou e espera
 * classificação é ligada depois, se aparecer o lançamento dela. Só lançamento
 * de EXTRATO_DESDE em diante pode ser ligado ao extrato.
 *
 * `ehCobranca` diz se a linha é o recebimento de uma cobrança (que entra pela
 * importação das cobranças, não por aqui).
 */
async function processarExtrato(
  admin: any,
  tenantId: string,
  asaasBankId: string,
  extrato: any[],
  ehCobranca: (t: any) => boolean,
  counts: {
    extrato_novos: number; extrato_ligados: number; extrato_devolucoes: number; extrato_repasses: number;
    extrato_recusados: number;
  },
) {
  if (!extrato.length) return;

  // Todas as leituras daqui são paginadas (lerTudo): o banco corta em 1.000
  // linhas sem avisar, e com a lista de "já importadas" pela metade o sync
  // trataria linha antiga como nova.
  const ligadosRows = await lerTudo(() => admin.from('financial_records')
    .select('asaas_transaction_id').eq('tenant_id', tenantId).not('asaas_transaction_id', 'is', null));
  const ligados = new Set(ligadosRows.map((r: any) => r.asaas_transaction_id));

  // Linhas que já entraram e ainda esperam classificação. Se o lançamento que
  // elas pagam foi criado depois (comum: o PIX sai e a despesa é lançada em
  // seguida), elas são ligadas nesta rodada, em vez de esperar para sempre.
  const esperandoRows = await lerTudo(() => admin.from('financial_records')
    .select('*').eq('tenant_id', tenantId).like('id', 'fx%')
    .eq('needsValidation', true).eq('non_operating', false).is('rubricId', null)
    .not('asaas_transaction_id', 'is', null));
  const esperando = new Map(esperandoRows.map((r: any) => [r.asaas_transaction_id, r]));

  const conhecidos = await lerTudo(() => admin.from('financial_records')
    .select('asaas_transfer_id, asaas_bill_id').eq('tenant_id', tenantId)
    .or('asaas_transfer_id.not.is.null,asaas_bill_id.not.is.null'));
  const transferencias = new Set(conhecidos.map((r: any) => r.asaas_transfer_id).filter(Boolean));
  const contasPagas = new Set(conhecidos.map((r: any) => r.asaas_bill_id).filter(Boolean));

  const manuais = await lerTudo(() => admin.from('financial_records')
    .select('id, amount, dueDate, status, paymentDate, bankId').eq('tenant_id', tenantId)
    .is('asaas_payment_id', null).is('asaas_bill_id', null).is('asaas_transfer_id', null)
    .is('asaas_transaction_id', null).gte('dueDate', EXTRATO_DESDE));
  const usados = new Set<string>();

  // Com a empresa no filtro: o id da rubrica se repete entre empresas.
  const { data: rubricaTaxa } = await admin.from('chart_of_accounts')
    .select('id, rubricName').eq('id', 'coa_tarifas_asaas').eq('tenant_id', tenantId).maybeSingle();

  // Repasse ao credor dos acordos: o PIX para quem já recebeu repasse entra
  // classificado. Os credores saem dos repasses já classificados.
  const { data: rubricaRepasse } = await admin.from('chart_of_accounts')
    .select('id, rubricName').eq('id', RUBRICA_REPASSE_CREDOR).eq('tenant_id', tenantId).maybeSingle();
  let credores = new Set<string>();
  if (rubricaRepasse) {
    const repassesRows = await lerTudo(() => admin.from('financial_records')
      .select('description').eq('tenant_id', tenantId).eq('rubricId', rubricaRepasse.id).lt('amount', 0));
    credores = credoresDosRepasses(repassesRows.map((r: any) => r.description));
  }

  // Transferências que o sistema pediu e o Asaas não entregou. O id fica
  // no pedido (payment_intents) mesmo depois de sair do lançamento.
  const falhasRows = await lerTudo(() => admin.from('payment_intents')
    .select('asaas_transfer_id').eq('tenant_id', tenantId)
    .in('status', ['FAILED', 'REFUSED']).not('asaas_transfer_id', 'is', null));
  const devolucoes = devolucoesDoExtrato(
    extrato, new Set(falhasRows.map((r: any) => r.asaas_transfer_id)),
  );

  // Ligação desfeita na tela não volta: o mesmo par linha + lançamento fica
  // de fora das próximas rodadas.
  const desfeitasRows = await lerTudo(() => admin.from('conciliacoes')
    .select('transaction_id, record_id').eq('tenant_id', tenantId).not('desfeita_em', 'is', null));
  const desfeitas = new Set(desfeitasRows.map((c: any) => `${c.transaction_id}|${c.record_id}`));

  /** Lançamento de mesmo valor, até 5 dias da data, ainda solto. */
  const acharCandidato = (txId: string, valor: number, data: string) => manuais
    .filter((m: any) => !usados.has(m.id) && !desfeitas.has(`${txId}|${m.id}`)
      && Math.abs((Number(m.amount) || 0) - valor) < 0.005
      && m.dueDate && Math.abs(diasEntre(m.dueDate, data)) <= 5)
    .sort((a: any, b: any) => Math.abs(diasEntre(a.dueDate, data)) - Math.abs(diasEntre(b.dueDate, data)))[0];

  /** Registra a ligação automática, para poder ser desfeita na tela. */
  const registrar = async (t: any, candidato: any, linha: any) => {
    counts.extrato_ligados++;
    const { error } = await admin.from('conciliacoes').insert({
      tenant_id: tenantId,
      transaction_id: t.id,
      record_id: candidato.id,
      origem: 'AUTO',
      linha,
      antes: {
        status: candidato.status, paymentDate: candidato.paymentDate,
        bankId: candidato.bankId, amount: candidato.amount,
      },
    });
    if (error) console.warn('conciliacao auto:', error.message);
  };

  const novos: any[] = [];
  for (const t of extrato) {
    if (!t?.id) continue;
    if (ligados.has(t.id)) {
      const parada = esperando.get(t.id);
      if (!parada) continue;
      const valor = Math.round((Number(parada.amount) || 0) * 100) / 100;
      const data = String(parada.paymentDate || parada.dueDate || '').slice(0, 10);
      const candidato = valor && data ? acharCandidato(t.id, valor, data) : null;
      if (!candidato) continue;
      usados.add(candidato.id);
      // A linha sai antes: o id do extrato é único e passa para o lançamento.
      // Se o lançamento não puder ser ligado, a linha volta como estava.
      const { data: saiu } = await admin.from('financial_records').delete()
        .eq('id', parada.id).eq('needsValidation', true).is('rubricId', null).select('id');
      if (!saiu?.length) continue;
      const { data: ligou, error } = await admin.from('financial_records')
        .update({ status: 'Pago', paymentDate: data, bankId: parada.bankId || asaasBankId, asaas_transaction_id: t.id })
        .eq('id', candidato.id).is('asaas_transaction_id', null).select('id');
      if (error || !ligou?.length) {
        if (error) console.warn('extrato religar:', error.message);
        await admin.from('financial_records').insert(parada);
        continue;
      }
      await registrar(t, candidato, parada);
      continue;
    }
    const valor = Math.round((Number(t.value) || 0) * 100) / 100;
    if (!valor) continue;
    const data = String(t.date || '').slice(0, 10);
    const ehTaxa = String(t.type || '').includes('FEE');
    // Débito devolvido e o estorno dele: o dinheiro foi e voltou. Não é
    // pagamento de nada, então não procura lançamento para dar baixa.
    const devolucao = devolucoes.get(t.id);
    const repasse = !ehTaxa && !devolucao && ehRepasseAoCredor(t, credores);
    const linha = linhaDoExtrato(t, tenantId, asaasBankId, rubricaTaxa, devolucao, repasse ? rubricaRepasse : null);
    if (!ehTaxa && !devolucao) {
      if (t.paymentId && ehCobranca(t)) continue;
      if (t.transferId && transferencias.has(t.transferId)) continue;
      if (t.billId && contasPagas.has(t.billId)) continue;

      const candidato = acharCandidato(t.id, valor, data);
      if (candidato) {
        usados.add(candidato.id);
        // Só liga o que ninguém ligou antes: o agendamento e o botão da tela
        // podem rodar ao mesmo tempo.
        const { data: ligou, error } = await admin.from('financial_records')
          .update({ status: 'Pago', paymentDate: data, bankId: asaasBankId, asaas_transaction_id: t.id })
          .eq('id', candidato.id).is('asaas_transaction_id', null).select('id');
        if (error) console.warn('extrato ligar:', error.message);
        if (ligou?.length) {
          await registrar(t, candidato, linha);
          continue;
        }
      }
    }
    if (devolucao) counts.extrato_devolucoes++;
    if (repasse) counts.extrato_repasses++;
    novos.push(linha);
  }
  if (novos.length) {
    // Só insere: reescrever apagaria a classificação feita na tela.
    const { error } = await admin.from('financial_records')
      .upsert(novos, { onConflict: 'id', ignoreDuplicates: true });
    if (!error) {
      counts.extrato_novos += novos.length;
    } else {
      // O lote inteiro é recusado quando uma linha só tem problema. Aí entram
      // uma a uma, para a linha ruim não segurar as outras fora do sistema.
      console.warn('extrato (lote):', error.message);
      for (const linha of novos) {
        const { error: e1 } = await admin.from('financial_records')
          .upsert(linha, { onConflict: 'id', ignoreDuplicates: true });
        if (e1) {
          counts.extrato_recusados++;
          console.warn(`extrato ${linha.id}:`, e1.message);
        } else {
          counts.extrato_novos++;
        }
      }
    }
  }
}

/**
 * Registra a rodada em sync_situacao. É por ali que a tela e o vigia
 * (vigiar_sync) sabem se o sync está funcionando: o agendador só dispara a
 * chamada, não confere a resposta.
 */
async function registrarRodada(
  admin: any, tenantId: string, modo: string, ok: boolean, inicio: number,
  erro?: string | null, contagens?: unknown,
) {
  if (!tenantId) return;
  const { error } = await admin.rpc('registrar_sync', {
    p_tenant: tenantId, p_modo: modo, p_ok: ok, p_erro: erro ?? null,
    p_duracao_ms: Date.now() - inicio, p_contagens: contagens ?? null,
  });
  if (error) console.warn('registrar_sync:', error.message);
}

/** Dias de extrato que o modo rápido relê a cada rodada. */
const JANELA_RAPIDA_DIAS = 7;

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const comecou = Date.now();
  const admin = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );
  // Fora do try: o registro da rodada precisa deles também quando ela falha.
  let tenantId = '';
  let modo = 'completo';

  try {
    if (!ASAAS_API_KEY) throw new Error('ASAAS_API_KEY não configurada.');

    // ---- Autorização + resolução do tenant ----
    const syncSecret = req.headers.get('x-sync-secret');
    const authHeader = req.headers.get('Authorization');

    if (SYNC_SECRET && syncSecret && syncSecret === SYNC_SECRET) {
      // Chamada pelo cron
      tenantId = ASAAS_TENANT_ID;
      if (!tenantId) throw new Error('ASAAS_TENANT_ID não configurado.');
    } else if (authHeader) {
      // Chamada pelo app (JWT do usuário)
      const userClient = createClient(
        Deno.env.get('SUPABASE_URL')!,
        Deno.env.get('SUPABASE_ANON_KEY')!,
        { global: { headers: { Authorization: authHeader } } },
      );
      const { data: { user } } = await userClient.auth.getUser();
      if (!user) throw new Error('Sessão inválida.');
      const { data: profile } = await admin.from('profiles').select('tenant_id').eq('id', user.id).single();
      if (!profile?.tenant_id) throw new Error('Tenant do usuário não encontrado.');
      // Guard: Asaas habilitado só para o tenant configurado.
      if (ASAAS_TENANT_ID && profile.tenant_id !== ASAAS_TENANT_ID) {
        throw new Error('Asaas não está habilitado para esta empresa.');
      }
      tenantId = profile.tenant_id;
    } else {
      throw new Error('Não autorizado.');
    }

    const counts = {
      customers_new: 0, customers_linked: 0, payments: 0, subscriptions: 0, bills: 0,
      payments_removed: 0, subscriptions_removed: 0, baixas_duplicadas: 0,
      extrato_novos: 0, extrato_ligados: 0, extrato_devolucoes: 0, extrato_repasses: 0, extrato_recusados: 0,
      asaas_balance: null as number | null,
    };

    // ---- Modo rápido: só extrato e saldo ----
    // Roda a cada 5 minutos (agendamento) e quando a tela de lançamentos abre.
    // Duas chamadas ao Asaas: os últimos dias do extrato e o saldo. Cobranças,
    // assinaturas e contas seguem na rodada completa, de hora em hora, e o
    // recebimento de cobrança chega na hora pelo webhook.
    const corpo = await req.json().catch(() => ({}));
    if (corpo?.modo === 'extrato') {
      modo = 'extrato';
      const { data: bancosRapido } = await admin.from('banks').select('id, name').eq('tenant_id', tenantId);
      const bancoAsaas: string | null = (bancosRapido || []).find((b: any) => normalize(b.name) === 'asaas')?.id || null;
      if (!bancoAsaas) throw new Error('Conta Asaas não cadastrada: rode a sincronização completa primeiro.');

      const inicio = new Date(Date.now() - JANELA_RAPIDA_DIAS * 86400000).toISOString().slice(0, 10);
      const desde = inicio > EXTRATO_DESDE ? inicio : EXTRATO_DESDE;
      const recentes = await asaasList(`/financialTransactions?startDate=${desde}`);
      // Recebimento de cobrança tem paymentId: entra pela importação de cobranças.
      await processarExtrato(admin, tenantId, bancoAsaas, recentes, (t) => !!t.paymentId, counts);

      // O saldo inicial é ancorado na rodada completa e não muda aqui: só o
      // saldo real do Asaas, para a tela comparar.
      try {
        const bal = await asaas('/finance/balance');
        const saldoAsaas = Number(bal?.balance);
        if (Number.isFinite(saldoAsaas)) {
          await admin.from('banks')
            .update({ asaas_balance: saldoAsaas, asaas_balance_at: new Date().toISOString() })
            .eq('id', bancoAsaas);
          counts.asaas_balance = saldoAsaas;
        }
      } catch (e) {
        console.warn('saldo asaas:', String((e as Error)?.message || e));
      }

      await registrarRodada(admin, tenantId, modo, true, comecou, null, counts);
      return new Response(JSON.stringify({ success: true, modo: 'extrato', desde, ...counts }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // ---- 1) Customers ----
    const asaasCustomers = await asaasList('/customers');

    // Paginado: com a lista de clientes cortada, o sync criaria de novo (com
    // outro id) clientes que já existem.
    const clients = await lerTudo(() => admin
      .from('clients').select('id, cnpj, asaas_customer_id').eq('tenant_id', tenantId));
    const byAsaas = new Map<string, any>();
    const byCnpj = new Map<string, any>();
    for (const c of clients) {
      if (c.asaas_customer_id) byAsaas.set(c.asaas_customer_id, c);
      if (c.cnpj) byCnpj.set(digits(c.cnpj), c);
    }

    // Produto, rubrica e rateio de cada cobrança (regras em _shared/cobrancaAsaas.ts).
    const { idsIgnorados, splitBySub, manualSub, matchProduct, linha } =
      await carregarClassificacao(admin, tenantId);

    // Conta bancária "Asaas" do tenant: tudo que entra e sai pelo Asaas fica
    // nela, senão o saldo da conta não tem como bater com o do Asaas.
    const { data: bancos } = await admin.from('banks').select('id, name').eq('tenant_id', tenantId);
    let asaasBankId: string | null = (bancos || []).find((b: any) => normalize(b.name) === 'asaas')?.id || null;
    if (!asaasBankId) {
      asaasBankId = `b_asaas_${Date.now()}`;
      const { error } = await admin.from('banks').insert({
        id: asaasBankId, tenant_id: tenantId, name: 'Asaas', agency: '', account: '', initialBalance: 0,
      });
      if (error) { console.warn('banco asaas:', error.message); asaasBankId = null; }
    }

    const custToClient = new Map<string, string>();
    const newClients: any[] = [];
    const linkUpdates: { id: string; asaas_customer_id: string }[] = [];

    for (const ac of asaasCustomers) {
      const norm = digits(ac.cpfCnpj);
      const existing = byAsaas.get(ac.id) || (norm ? byCnpj.get(norm) : undefined);
      if (existing) {
        custToClient.set(ac.id, existing.id);
        if (!existing.asaas_customer_id) {
          linkUpdates.push({ id: existing.id, asaas_customer_id: ac.id });
          existing.asaas_customer_id = ac.id;
          byAsaas.set(ac.id, existing);
          counts.customers_linked++;
        }
      } else {
        const newId = `ca${ac.id}`;
        const row = {
          id: newId,
          tenant_id: tenantId,
          name: ac.name || ac.company || 'Cliente Asaas',
          cnpj: ac.cpfCnpj || '',
          segment: '',
          status: 'Active',
          location: ac.city || '',
          asaas_customer_id: ac.id,
        };
        newClients.push(row);
        custToClient.set(ac.id, newId);
        byAsaas.set(ac.id, row);
        if (norm) byCnpj.set(norm, row);
        counts.customers_new++;
      }
    }

    if (newClients.length) {
      const { error } = await admin.from('clients').upsert(newClients, { onConflict: 'asaas_customer_id' });
      if (error) throw new Error('Erro ao inserir clientes: ' + error.message);
    }
    for (const u of linkUpdates) {
      await admin.from('clients').update({ asaas_customer_id: u.asaas_customer_id }).eq('id', u.id);
    }

    // ---- 2) Payments (cobranças) ----

    // Cliente ignorado (outro negócio na mesma conta) é cortado pelo nome dele
    // no Asaas; as listas ficam em _shared/cobrancaAsaas.ts.
    const customersIgnorados = new Set(
      asaasCustomers.filter((c: any) => clienteIgnorado(c.name)).map((c: any) => c.id),
    );

    // Cobranças e assinaturas tiradas do sistema uma a uma (cliente que saiu,
    // mês que não vale) ficam no Asaas, então sem idsIgnorados o upsert as
    // traria de volta na rodada seguinte.
    const ehIgnorada = (descricao: unknown, customer?: unknown, asaasId?: unknown) => {
      if (asaasId && idsIgnorados.has(asaasId as string)) return true;
      if (customer && customersIgnorados.has(customer as string)) return true;
      return descricaoIgnorada(descricao);
    };

    // A listagem completa, antes do filtro, é a referência do que ainda existe
    // no Asaas. Cobrança apagada lá não vem nela.
    const allPayments = (await asaasList('/payments')).filter((p: any) => !p.deleted);
    // Baixa "em dinheiro" de cobrança que o cliente pagou por PIX direto: o
    // PIX já entrou como cobrança própria, então a baixa sai do sistema.
    const baixasDuplicadas = baixasQueDuplicamPix(allPayments);
    const payments = allPayments.filter((p: any) =>
      !ehIgnorada(p.description, p.customer, p.id) && !baixasDuplicadas.has(p.id));
    if (baixasDuplicadas.size) {
      const { data: dup } = await admin.from('financial_records').select('id')
        .eq('tenant_id', tenantId).in('asaas_payment_id', [...baixasDuplicadas]);
      await deleteIn(admin, 'financial_records', (dup || []).map((r: any) => r.id));
      counts.baixas_duplicadas = baixasDuplicadas.size;
    }
    const paymentRows = payments.map((p: any) =>
      linha(p, custToClient.get(p.customer) || byAsaas.get(p.customer)?.id || null, asaasBankId));
    if (paymentRows.length) {
      const { error } = await admin.from('financial_records').upsert(paymentRows, { onConflict: 'asaas_payment_id' });
      if (error) throw new Error('Erro ao gravar cobranças: ' + error.message);
      counts.payments = paymentRows.length;
    }

    // Cobrança apagada no Asaas não aparece mais na listagem e o upsert não
    // tem como tirá-la daqui: ficava "Pendente" para sempre, inflando
    // faturamento e inadimplência. Remove o que não existe mais lá.
    // Pago nunca é tocado (o Asaas não deixa apagar cobrança recebida), e
    // listagem vazia não apaga nada — pode ser falha, não conta zerada.
    if (allPayments.length) {
      const vivos = new Set(allPayments.map((p: any) => p.id));
      const locais = await lerTudo(() => admin.from('financial_records')
        .select('id, asaas_payment_id')
        .eq('tenant_id', tenantId).eq('type', 'Receita').neq('status', 'Pago')
        .not('asaas_payment_id', 'is', null));
      const orfas = locais.filter((r: any) => !vivos.has(r.asaas_payment_id)).map((r: any) => r.id);
      await deleteIn(admin, 'financial_records', orfas);
      counts.payments_removed = orfas.length;
    }

    // ---- 3) Subscriptions (assinaturas) ----
    // Mesma regra nas assinaturas: senão a ignorada continua na lista e segue
    // gerando cobrança visível.
    const allSubs = (await asaasList('/subscriptions')).filter((s: any) => !s.deleted);
    const subs = allSubs.filter((s: any) => !ehIgnorada(s.description, s.customer, s.id));
    const subRows = subs.map((s: any) => {
      // Mesma regra das cobranças: manual manda, depois o rateio, depois a descrição.
      const split = splitBySub.get(s.id);
      const productId = manualSub.has(s.id)
        ? manualSub.get(s.id)!
        : split
          ? applySplit(split, Number(s.value) || 0)
              .reduce((a, b) => (b.amount > a.amount ? b : a), { product_id: null as any, amount: -1 }).product_id
          : matchProduct(s.description);
      return {
      id: `sa${s.id}`,
      tenant_id: tenantId,
      client_id: custToClient.get(s.customer) || byAsaas.get(s.customer)?.id || null,
      product_id: productId,
      asaas_id: s.id,
      description: s.description || '',
      value: Number(s.value) || 0,
      cycle: s.cycle || 'MONTHLY',
      billing_type: s.billingType || 'UNDEFINED',
      next_due_date: s.nextDueDate || null,
      end_date: s.endDate || null,
      status: s.status || 'ACTIVE',
      };
    });
    if (subRows.length) {
      const { error } = await admin.from('subscriptions').upsert(subRows, { onConflict: 'asaas_id' });
      if (error) throw new Error('Erro ao gravar assinaturas: ' + error.message);
      counts.subscriptions = subRows.length;
    }

    // Assinatura excluída no Asaas ficava ACTIVE aqui e seguia projetando
    // receita. Mesma regra das cobranças: some o que não existe mais lá.
    // A cancelada pelo sistema (INACTIVE) fica, como histórico.
    if (allSubs.length) {
      const vivas = new Set(allSubs.map((s: any) => s.id));
      const locais = await lerTudo(() => admin.from('subscriptions')
        .select('id, asaas_id, status').eq('tenant_id', tenantId).not('asaas_id', 'is', null));
      const orfas = locais
        .filter((s: any) => !vivas.has(s.asaas_id) && String(s.status || '').toUpperCase() !== 'INACTIVE')
        .map((s: any) => s.id);
      await deleteIn(admin, 'subscriptions', orfas);
      counts.subscriptions_removed = orfas.length;
    }

    // ---- 4) Bills (contas pagas pelo Asaas) ----
    // Saídas de dinheiro: boletos e tributos pagos pela conta Asaas. Sem isso,
    // o extrato do Asaas e o caixa do sistema não fecham.
    // A rubrica não dá para adivinhar pelo beneficiário, então entra como
    // pendente de validação para o usuário classificar.
    let bills: any[] = [];
    try {
      bills = await asaasList('/bill');
    } catch (e) {
      // Conta sem permissão de "contas a pagar" não deve derrubar o sync inteiro.
      console.warn('bills:', String((e as Error)?.message || e));
    }
    const billRows = bills.map((b: any) => {
      const status = mapBillStatus(b.status);
      if (!status) return null;
      const who = b.beneficiaryName || b.companyName || 'Conta paga pelo Asaas';
      return {
        id: `fb${b.id}`,
        tenant_id: tenantId,
        description: b.description ? `${who} — ${b.description}` : who,
        amount: -Math.abs(Number(b.value) || 0),
        type: 'Despesa',
        status,
        dueDate: b.dueDate || b.scheduleDate || null,
        competenceDate: b.dueDate || b.scheduleDate || null,
        paymentDate: b.paymentDate || null,
        category: 'A CLASSIFICAR',
        needsValidation: true,
        bankId: asaasBankId,
        asaas_bill_id: b.id,
      };
    }).filter(Boolean);

    if (billRows.length) {
      // Só insere o que ainda não existe: reescrever apagaria a rubrica que o
      // usuário já tiver classificado na tela de Validação.
      const known = await lerTudo(() => admin.from('financial_records')
        .select('asaas_bill_id, status, paymentDate')
        .eq('tenant_id', tenantId).not('asaas_bill_id', 'is', null));
      const byId = new Map(known.map((r: any) => [r.asaas_bill_id, r]));

      const toInsert = billRows.filter((r: any) => !byId.has(r.asaas_bill_id));
      if (toInsert.length) {
        const { error } = await admin.from('financial_records').insert(toInsert);
        if (error) throw new Error('Erro ao gravar contas pagas: ' + error.message);
      }
      // Nas que já existem, só o status/baixa acompanha o Asaas.
      for (const r of billRows as any[]) {
        const prev = byId.get(r.asaas_bill_id);
        if (!prev) continue;
        if (prev.status !== r.status || prev.paymentDate !== r.paymentDate) {
          await admin.from('financial_records')
            .update({ status: r.status, paymentDate: r.paymentDate })
            .eq('asaas_bill_id', r.asaas_bill_id);
        }
      }
      counts.bills = billRows.length;
    }

    // ---- 5) Extrato (de EXTRATO_DESDE em diante) ----
    // Regras em processarExtrato. Aqui a referência do que é recebimento de
    // cobrança é a listagem completa do Asaas, inclusive as ignoradas.
    let extrato: any[] = [];
    if (asaasBankId) {
      try {
        extrato = await asaasList(`/financialTransactions?startDate=${EXTRATO_DESDE}`);
      } catch (e) {
        console.warn('extrato:', String((e as Error)?.message || e));
      }
      const cobrancas = new Set(allPayments.map((p: any) => p.id));
      await processarExtrato(admin, tenantId, asaasBankId, extrato, (t) => cobrancas.has(t.paymentId), counts);
    }

    // ---- 6) Saldo da conta Asaas ----
    // Pagamento feito pelo Asaas (PIX, TED, boleto) nasce de um lançamento que
    // pode estar em outra conta: ele saiu do Asaas, então fica na conta Asaas.
    if (asaasBankId) {
      // Duas rodadas: `neq` não pega a conta vazia (null <> x não é verdadeiro).
      for (const semConta of [true, false]) {
        let q = admin.from('financial_records').update({ bankId: asaasBankId })
          .eq('tenant_id', tenantId)
          .or('asaas_bill_id.not.is.null,asaas_transfer_id.not.is.null');
        q = semConta ? q.is('bankId', null) : q.neq('bankId', asaasBankId);
        const { error } = await q;
        if (error) console.warn('conta asaas:', error.message);
      }

      // O saldo da conta no sistema é saldo inicial + lançamentos pagos dela.
      // Antes do extrato, taxa, PIX por fora e estorno não viravam lançamento,
      // e a diferença acumulada fica no saldo inicial. A âncora é o saldo real
      // do Asaas na véspera de EXTRATO_DESDE: o saldo de hoje menos tudo que o
      // extrato movimentou desde então. Assim o fim de outubro bate com o
      // Asaas e novembro segue dali, movimento a movimento. Sem extrato, vale
      // o jeito antigo: o saldo de hoje fecha com o do Asaas.
      try {
        const bal = await asaas('/finance/balance');
        const saldoAsaas = Number(bal?.balance);
        if (Number.isFinite(saldoAsaas)) {
          const ancora = extrato.length
            ? saldoAsaas - extrato.reduce((a: number, t: any) => a + (Number(t.value) || 0), 0)
            : null;

          let soma = 0;
          for (let from = 0; ; from += 1000) {
            const { data, error } = await admin.from('financial_records').select('amount, paymentDate, dueDate')
              .eq('tenant_id', tenantId).eq('bankId', asaasBankId).eq('status', 'Pago')
              .order('id').range(from, from + 999);
            if (error) throw new Error(error.message);
            soma += (data || [])
              .filter((r: any) => ancora === null || String(r.paymentDate || r.dueDate || '') < EXTRATO_DESDE)
              .reduce((a: number, r: any) => a + (Number(r.amount) || 0), 0);
            if (!data || data.length < 1000) break;
          }
          const inicial = Math.round(((ancora ?? saldoAsaas) - soma) * 100) / 100;
          const { error } = await admin.from('banks')
            .update({ initialBalance: inicial, asaas_balance: saldoAsaas, asaas_balance_at: new Date().toISOString() })
            .eq('id', asaasBankId);
          if (error) throw new Error(error.message);
          counts.asaas_balance = saldoAsaas;
        }
      } catch (e) {
        // Sem saldo, o resto do sync continua valendo.
        console.warn('saldo asaas:', String((e as Error)?.message || e));
      }
    }

    await registrarRodada(admin, tenantId, modo, true, comecou, null, counts);
    return new Response(JSON.stringify({ success: true, ...counts }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (e) {
    await registrarRodada(admin, tenantId, modo, false, comecou, String((e as Error)?.message || e));
    return new Response(JSON.stringify({ success: false, error: String((e as Error)?.message || e) }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
