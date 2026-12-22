// Supabase Edge Function: asaas-proxy
// Proxy seguro para a API do Asaas. Mantém a ASAAS_API_KEY fora do frontend.
// O frontend chama via supabase.functions.invoke('asaas-proxy', { body: { action, ... } })
// com o JWT do usuário. Só atende a empresa dona da conta Asaas (ASAAS_TENANT_ID);
// os dados da empresa passam pelo RLS, e os pedidos de pagamento pela chave de serviço.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { hojeSP, lerTudo } from '../_shared/banco.ts';

const ASAAS_BASE_URL = Deno.env.get('ASAAS_BASE_URL') || 'https://api.asaas.com/v3';
const ASAAS_API_KEY = Deno.env.get('ASAAS_API_KEY') || '';
// Asaas é exclusivo de um único tenant (conta única). Bloqueia qualquer outro.
const ASAAS_TENANT_ID = Deno.env.get('ASAAS_TENANT_ID') || '';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

/**
 * O Asaas não respondeu a uma chamada que grava (criar transferência, pagar
 * boleto...). Não dá para saber se ela foi feita lá: quem chama não pode
 * tratar como "falhou" nem tentar de novo por conta própria.
 */
class SemResposta extends Error {}

/** Quanto esperar o Asaas: leitura é rápida, gravação pode demorar mais. */
const TEMPO_LEITURA_MS = 25_000;
const TEMPO_GRAVACAO_MS = 60_000;

/**
 * Uma chamada ao Asaas, com tempo-limite (antes a tela ficava presa até a
 * função morrer). Leitura tenta duas vezes; gravação nunca é repetida, para
 * não criar duas cobranças ou dois pagamentos.
 */
async function asaas(path: string, method: string, body?: unknown) {
  const leitura = method === 'GET';
  let ultimo = '';
  for (let tentativa = 1; tentativa <= (leitura ? 2 : 1); tentativa++) {
    if (tentativa > 1) await new Promise((r) => setTimeout(r, 1500));
    let res: Response;
    try {
      res = await fetch(`${ASAAS_BASE_URL}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', 'access_token': ASAAS_API_KEY },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(leitura ? TEMPO_LEITURA_MS : TEMPO_GRAVACAO_MS),
      });
    } catch (e) {
      ultimo = (e as Error)?.name === 'TimeoutError' ? 'sem resposta' : 'falha de conexão';
      if (!leitura) throw new SemResposta(`O Asaas não respondeu (${ultimo}).`);
      continue;
    }
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data;
    const motivo = data?.errors?.[0]?.description;
    if (motivo) throw new Error(motivo);
    ultimo = `erro ${res.status}`;
    // Erro do servidor do Asaas numa gravação: também não se sabe se gravou.
    if (!leitura && res.status >= 500) throw new SemResposta(`O Asaas respondeu ${ultimo}.`);
    if (!(leitura && (res.status === 429 || res.status >= 500))) break;
  }
  throw new Error(
    `O Asaas não respondeu (${ultimo}). Costuma ser instabilidade do Asaas (status.asaas.com); tente de novo em alguns minutos.`,
  );
}

/** Pedidos de pagamento que ainda podem virar dinheiro saindo. */
const PEDIDO_VIVO = ['PENDING_APPROVAL', 'AWAITING_APPROVAL'];

const NAO_TENTE_DE_NOVO =
  'O Asaas não respondeu ao pedido de pagamento, e pode ser que ele tenha saído. NÃO tente de novo agora: ' +
  'o sistema dá a baixa sozinho quando o Asaas avisar. Se nada aparecer em 10 minutos, tente outra vez — ' +
  'o sistema confere no Asaas antes de mandar um segundo pagamento.';

const digits = (v: unknown) => String(v || '').replace(/\D/g, '');

/** CPF/CNPJ com a máscara — o documento só é guardado formatado aqui. */
function formatDoc(d: string) {
  if (d.length === 11) return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
  if (d.length === 14) return d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');
  return d;
}

/**
 * Chave PIX no formato que o Asaas exige: CPF, CNPJ e telefone só com dígitos,
 * telefone com DDD e sem o 55 do país. Chave gravada com a máscara do cadastro
 * — "63.481.382/0001-32" — é recusada na criação da transferência, e o
 * pagamento morre com "chave inválida" sem explicação melhor.
 * A chave aleatória (EVP) tem hífen de verdade e não pode ser tocada.
 */
function normalizePixKey(key: unknown, type?: unknown) {
  const raw = String(key ?? '').trim();
  const t = String(type ?? '').toUpperCase();
  if (t === 'PHONE') {
    const d = digits(raw);
    return d.length > 11 && d.startsWith('55') ? d.slice(2) : d;
  }
  if (t === 'CPF' || t === 'CNPJ') return digits(raw);
  if (t === 'EMAIL') return raw.toLowerCase();
  if (t === 'EVP') return raw;
  // Sem tipo declarado, só mexe no que é claramente documento mascarado.
  const d = digits(raw);
  if (!/[a-zA-Z@]/.test(raw) && (d.length === 11 || d.length === 14)) return d;
  return raw;
}

// Aplica um rateio percentual sobre o valor da cobrança. O resto do
// arredondamento vai para a maior fatia, para o rateio fechar exatamente com o
// valor cobrado. Mesma regra do asaas-sync.
function applySplit(
  splits: { product_id: string; pct: number }[],
  amount: number,
): { product_id: string; amount: number }[] {
  const valid = (splits || []).filter((s) => s?.product_id && Number(s.pct) > 0);
  if (!valid.length) return [];
  const parts = valid.map((s) => ({
    product_id: s.product_id,
    amount: Math.round(amount * Number(s.pct)) / 100,
  }));
  const diff = Math.round((amount - parts.reduce((t, p) => t + p.amount, 0)) * 100) / 100;
  if (diff !== 0) {
    let big = 0;
    parts.forEach((p, i) => { if (p.amount > parts[big].amount) big = i; });
    parts[big].amount = Math.round((parts[big].amount + diff) * 100) / 100;
  }
  return parts;
}

/**
 * Multa, juros e desconto — as condições que o Asaas aplica sozinho na cobrança.
 * Só entram no payload quando têm valor: mandar zero configura "sem multa"
 * explicitamente e sobrescreve o padrão da conta.
 */
function chargeTerms(p: Record<string, any>) {
  const terms: Record<string, unknown> = {};
  if (Number(p.fineValue) > 0) {
    terms.fine = { value: Number(p.fineValue), type: p.fineType || 'PERCENTAGE' };
  }
  if (Number(p.interestValue) > 0) {
    terms.interest = { value: Number(p.interestValue) };
  }
  if (Number(p.discountValue) > 0) {
    terms.discount = {
      value: Number(p.discountValue),
      dueDateLimitDays: Math.max(0, Math.floor(Number(p.discountDeadline) || 0)),
      type: p.discountType || 'PERCENTAGE',
    };
  }
  return terms;
}


/**
 * Monta o corpo que vai ao Asaas a partir do destino ja registrado na intencao.
 * Existe para o pagamento aprovado depois sair exatamente igual ao que foi
 * pedido — o destino nao e remontado a partir de parametros novos.
 */
function payloadFromDestination(
  method: string,
  dest: Record<string, any>,
  value: number,
  description: string,
  scheduleDate?: string | null,
  externalReference?: string,
) {
  const sched = scheduleDate ? { scheduleDate } : {};
  if (method === 'PIX_QR') {
    return { qrCode: { payload: dest.payload }, value, description, ...sched };
  }
  if (method === 'TED') {
    return {
      value,
      bankAccount: {
        bank: { code: dest.bankCode },
        ownerName: dest.ownerName,
        cpfCnpj: dest.cpfCnpj,
        agency: dest.agency,
        account: dest.account,
        accountDigit: dest.accountDigit || undefined,
        bankAccountType: dest.bankAccountType || 'CONTA_CORRENTE',
      },
      operationType: 'TED',
      description,
      externalReference,
      ...sched,
    };
  }
  if (method === 'BOLETO') {
    return {
      identificationField: dest.line,
      externalReference,
      description,
      ...sched,
      ...(dest.value ? { value: Number(dest.value) } : {}),
      ...(dest.dueDate ? { dueDate: dest.dueDate } : {}),
    };
  }
  return {
    value,
    pixAddressKey: normalizePixKey(dest.pixKey, dest.pixKeyType),
    pixAddressKeyType: dest.pixKeyType || undefined,
    description,
    externalReference,
    ...sched,
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    if (!ASAAS_API_KEY) throw new Error('ASAAS_API_KEY não configurada nas secrets da função.');

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) throw new Error('Não autorizado.');

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: authHeader } } },
    );

    const { data: { user }, error: userErr } = await supabase.auth.getUser();
    if (userErr || !user) throw new Error('Sessão inválida.');

    // Guard: Asaas habilitado só para o tenant configurado. Sem o secret a
    // função não atende ninguém — antes, sem ele, atendia qualquer empresa.
    if (!ASAAS_TENANT_ID) throw new Error('ASAAS_TENANT_ID não configurado nas secrets da função.');

    // Chave de serviço: perfil, configuração da empresa e pedidos de pagamento
    // são lidos e gravados por aqui, nunca com o que o usuário consegue editar.
    const admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    );

    // A empresa precisa bater em dois lugares que o usuário não escreve: o
    // app_metadata do token (só o servidor grava) e o perfil lido com a chave
    // de serviço. Antes valia só o perfil lido com o token do próprio usuário,
    // e bastava ele trocar o tenant_id da própria linha para passar.
    const { data: profile } = await admin.from('profiles')
      .select('tenant_id, role, permissions').eq('id', user.id).maybeSingle();
    if (user.app_metadata?.tenant_id !== ASAAS_TENANT_ID || profile?.tenant_id !== ASAAS_TENANT_ID) {
      throw new Error('Asaas não está habilitado para esta empresa.');
    }

    // Aprovacao no sistema: quando ligada, o pagamento nao vai direto ao Asaas.
    const { data: orgCfg } = await admin.from('organization_settings')
      .select('require_payment_approval').eq('id', ASAAS_TENANT_ID).maybeSingle();
    const requireApproval = !!orgCfg?.require_payment_approval;
    const isAdmin = profile?.role === 'admin';
    const temModulo = (...modulos: string[]) =>
      isAdmin || modulos.some((m) => profile?.permissions?.[m] === true);
    // Mesma regra da tela: paga quem é administrador ou tem o módulo financeiro.
    const podePagar = temModulo('finance');
    // Cobranças, assinaturas e notas: quem tem o módulo de cobranças ou o financeiro.
    const podeCobrar = temModulo('billing', 'finance');

    /** Lançamento de outra empresa nunca vira pagamento na conta Asaas desta. */
    const daEmpresa = (row: any) => !!row && row.tenant_id === ASAAS_TENANT_ID;

    const { action, ...params } = await req.json();

    const ACOES_DE_COBRANCA = [
      'create_charge', 'create_subscription', 'update_charge', 'delete_charge', 'update_subscription',
      'cancel_subscription', 'delete_subscription', 'schedule_invoice', 'subscription_invoice_settings',
    ];
    if (ACOES_DE_COBRANCA.includes(action) && !podeCobrar) {
      throw new Error('Você não tem permissão para mexer em cobranças.');
    }

    // A conta Asaas é dividida com outro negócio, e as cobranças dele ficam
    // fora do sistema. Toda ação sobre uma cobrança ou assinatura confere
    // antes que ela é de um registro desta empresa: sem isso, bastava mandar
    // o id de qualquer cobrança da conta para alterá-la ou apagá-la.
    async function lancamentoDaCobranca(recordId: unknown, paymentId: unknown) {
      const { data: rec } = await supabase.from('financial_records')
        .select('id, tenant_id, asaas_payment_id').eq('id', String(recordId || '')).maybeSingle();
      if (!daEmpresa(rec)) throw new Error('Lançamento não encontrado.');
      if (paymentId && paymentId !== rec.asaas_payment_id) {
        throw new Error('Esta cobrança não é a deste lançamento.');
      }
      return rec;
    }
    async function linhaDaAssinatura(rowId: unknown, subscriptionId: unknown) {
      const { data: sub } = await supabase.from('subscriptions')
        .select('id, tenant_id, asaas_id').eq('id', String(rowId || '')).maybeSingle();
      if (!daEmpresa(sub)) throw new Error('Assinatura não encontrada.');
      if (subscriptionId && subscriptionId !== sub.asaas_id) {
        throw new Error('Esta assinatura do Asaas não é a desta linha.');
      }
      return sub;
    }
    async function cobrancaDaEmpresa(paymentId: string) {
      const { data: rec } = await supabase.from('financial_records')
        .select('id, tenant_id').eq('asaas_payment_id', paymentId).maybeSingle();
      if (!daEmpresa(rec)) throw new Error('Esta cobrança não está no sistema.');
    }
    async function assinaturaDaEmpresa(subscriptionId: string) {
      const { data: sub } = await supabase.from('subscriptions')
        .select('id, tenant_id').eq('asaas_id', subscriptionId).maybeSingle();
      if (!daEmpresa(sub)) throw new Error('Esta assinatura não está no sistema.');
    }

    /** Procura no Asaas (até 1.000 itens) o item que `ehEste` reconhece. */
    async function acharNoAsaas(path: string, ehEste: (item: any) => boolean) {
      const sep = path.includes('?') ? '&' : '?';
      for (let offset = 0; offset < 1000; offset += 100) {
        const page = await asaas(`${path}${sep}limit=100&offset=${offset}`, 'GET');
        const achado = (page?.data || []).find(ehEste);
        if (achado) return achado;
        if (!page?.hasMore) break;
      }
      return null;
    }

    /**
     * Só um pedido vivo por lançamento (o banco também garante, com índice
     * único). Chamado antes de registrar um pedido novo.
     *
     * Pedido parado sem o id do Asaas quer dizer que a função caiu ou o Asaas
     * não respondeu: não se sabe se o dinheiro saiu. Antes de liberar outro
     * pagamento, confere lá pela referência que foi mandada. Achou: amarra o
     * id e barra. Não achou: o pedido antigo é encerrado e o novo segue.
     */
    async function conferirPedidoVivo(rec: any) {
      const { data: vivos, error } = await admin.from('payment_intents').select('*')
        .eq('tenant_id', ASAAS_TENANT_ID).eq('record_id', rec.id).in('status', PEDIDO_VIVO)
        .order('created_at', { ascending: false });
      if (error) throw new Error('Falha ao conferir os pedidos de pagamento: ' + error.message);

      for (const pedido of vivos || []) {
        if (pedido.status === 'PENDING_APPROVAL') {
          throw new Error('Já existe um pedido deste pagamento aguardando aprovação.');
        }
        if (pedido.asaas_transfer_id) {
          throw new Error('Este pagamento já foi enviado ao Asaas e está em andamento.');
        }
        const minutos = (Date.now() - Date.parse(pedido.created_at)) / 60000;
        if (!(minutos >= 10)) {
          throw new Error('Há um pedido deste pagamento em andamento. Aguarde alguns minutos antes de tentar de novo.');
        }

        const metodo = String(pedido.method || 'PIX_KEY').toUpperCase();
        if (metodo === 'PIX_QR') {
          // O copia-e-cola não leva referência: não há como procurar no Asaas.
          if (minutos < 24 * 60) {
            throw new Error(
              'Não foi possível confirmar se o PIX copia-e-cola pedido antes saiu. Confira no extrato do Asaas; ' +
              'o sistema libera uma nova tentativa 24 horas depois do pedido.',
            );
          }
        } else if (metodo === 'BOLETO') {
          const conta = await acharNoAsaas('/bill', (b) =>
            b.externalReference === rec.id && !['FAILED', 'CANCELLED', 'REFUNDED'].includes(b.status));
          if (conta) {
            await admin.from('payment_intents')
              .update({ status: 'APPROVED', asaas_transfer_id: conta.id, decided_at: new Date().toISOString() })
              .eq('id', pedido.id);
            await supabase.from('financial_records').update({ asaas_bill_id: conta.id }).eq('id', rec.id);
            throw new Error('Este boleto já foi enviado ao Asaas no pedido anterior.');
          }
        } else {
          // Um dia antes do pedido: a data dele é em UTC e a do Asaas, em Brasília.
          const desde = new Date(Date.parse(pedido.created_at) - 86400000).toISOString().slice(0, 10);
          const transferencia = await acharNoAsaas(`/transfers?dateCreated[ge]=${desde}`, (t) =>
            t.externalReference === pedido.id);
          if (transferencia) {
            await admin.from('payment_intents')
              .update({ asaas_transfer_id: transferencia.id }).eq('id', pedido.id);
            await supabase.from('financial_records')
              .update({ asaas_transfer_id: transferencia.id }).eq('id', rec.id);
            throw new Error('Este pagamento já foi enviado ao Asaas no pedido anterior e está em andamento.');
          }
        }

        await admin.from('payment_intents')
          .update({
            status: 'FAILED',
            refuse_reason: 'Pedido expirou sem chegar ao Asaas.',
            decided_at: new Date().toISOString(),
          })
          .eq('id', pedido.id).in('status', PEDIDO_VIVO);
      }
    }

    /** Mensagem para a recusa do índice único (dois pedidos ao mesmo tempo). */
    const erroDoPedido = (e: { code?: string; message?: string }, oQue: string) =>
      e.code === '23505'
        ? 'Já existe um pedido deste pagamento em andamento (outra aba ou outra pessoa acabou de pedir).'
        : `Falha ao registrar ${oQue}: ${e.message}`;

    // Garante que o cliente exista como customer no Asaas (cria se necessário).
    async function ensureCustomer(clientId: string) {
      const { data: client, error } = await supabase.from('clients').select('*').eq('id', clientId).single();
      if (error || !daEmpresa(client)) throw new Error('Cliente não encontrado.');
      if (client.asaas_customer_id) return { client, customerId: client.asaas_customer_id as string };

      const cpfCnpj = (client.cnpj || '').replace(/\D/g, '');
      if (!cpfCnpj) throw new Error('Cliente sem CNPJ/CPF — obrigatório para o Asaas.');

      const created = await asaas('/customers', 'POST', {
        name: client.name,
        cpfCnpj,
      });
      await supabase.from('clients').update({ asaas_customer_id: created.id }).eq('id', clientId);
      return { client, customerId: created.id as string };
    }

    let result: Record<string, unknown>;

    switch (action) {
      case 'create_client': {
        // Cadastro de cliente feito de dentro da cobrança: grava aqui e no Asaas
        // na mesma ação, para não ter que passar pela tela de Clientes antes.
        const name = String(params.name || '').trim();
        const cpfCnpj = digits(params.cnpj);
        const email = String(params.email || '').trim();
        const phone = digits(params.phone);

        if (!name) throw new Error('Informe o nome do cliente.');
        if (cpfCnpj.length !== 11 && cpfCnpj.length !== 14) {
          throw new Error('CNPJ/CPF inválido — informe 11 dígitos (CPF) ou 14 (CNPJ).');
        }

        // Mesmo documento já cadastrado por aqui: não abre um segundo cliente.
        if (!temModulo('billing', 'finance', 'companies')) {
          throw new Error('Você não tem permissão para cadastrar clientes.');
        }
        const existing = await lerTudo<any>(() => supabase.from('clients').select('id, name, cnpj'));
        const dup = existing.find((c) => digits(c.cnpj) === cpfCnpj);
        if (dup) throw new Error(`Já existe um cliente com este CNPJ/CPF: ${dup.name}.`);

        // Se o documento já é customer no Asaas, vincula em vez de duplicar lá.
        const found = await asaas(`/customers?cpfCnpj=${cpfCnpj}`, 'GET');
        const remote = found?.data?.[0];
        const customer = remote || await asaas('/customers', 'POST', {
          name,
          cpfCnpj,
          email: email || undefined,
          mobilePhone: phone || undefined,
        });

        // tenant_id vem do trigger set_record_tenant_id, igual ao cadastro em Clientes.
        const row = {
          id: `c${Date.now()}`,
          name,
          cnpj: formatDoc(cpfCnpj),
          segment: String(params.segment || ''),
          status: 'Active',
          location: '',
          notes: [],
          asaas_customer_id: customer.id,
        };
        const { data: client, error: insErr } = await supabase
          .from('clients').insert(row).select().single();
        if (insErr) throw new Error('Cliente criado no Asaas, mas falhou ao gravar aqui: ' + insErr.message);

        result = { client, linked: !!remote };
        break;
      }

      case 'sync_customer': {
        const { customerId } = await ensureCustomer(params.clientId);
        result = { customerId };
        break;
      }

      case 'create_charge': {
        const { client, customerId } = await ensureCustomer(params.clientId);
        const installments = Math.max(1, Math.floor(Number(params.installmentCount) || 1));
        const value = Number(params.value);

        const payload: Record<string, unknown> = {
          customer: customerId,
          billingType: params.billingType || 'UNDEFINED',
          dueDate: params.dueDate,
          description: params.description || '',
          externalReference: params.clientId,
          ...chargeTerms(params),
        };
        // Parcelado: o Asaas recebe o total e o número de parcelas, e divide.
        if (installments > 1) {
          payload.installmentCount = installments;
          payload.totalValue = value;
        } else {
          payload.value = value;
        }

        const payment = await asaas('/payments', 'POST', payload);

        // Parcelamento gera N cobranças lá; o financeiro precisa das N, senão o
        // previsto fica só com a primeira parcela.
        let charges: any[] = [payment];
        if (installments > 1 && payment.installment) {
          const list = await asaas(`/payments?installment=${payment.installment}&limit=100`, 'GET');
          if (list?.data?.length) {
            charges = list.data.sort((a: any, b: any) => String(a.dueDate).localeCompare(String(b.dueDate)));
          }
        }

        const baseDescription = params.description || `Cobrança — ${client.name}`;
        const stamp = Date.now();
        const seriesId = installments > 1 ? `i${stamp}` : null;
        // MESMO id do asaas-sync (fa{payment_id}), pelo mesmo motivo das
        // assinaturas: sem isso são duas linhas para a mesma cobrança.
        const records = charges.map((p: any, i: number) => ({
          id: `fa${p.id}`,
          tenant_id: client.tenant_id,
          description: installments > 1 ? `${baseDescription} (${i + 1}/${charges.length})` : baseDescription,
          amount: Number(p.value),
          type: 'Receita',
          status: 'Pendente',
          dueDate: p.dueDate,
          competenceDate: p.dueDate,
          category: 'Cobrança Asaas',
          companyId: params.clientId,
          revenueTypeId: params.revenueTypeId || null,
          product_id: params.productId || null,
          seriesId,
          asaas_payment_id: p.id,
          asaas_invoice_url: p.invoiceUrl,
        }));
        // Upsert, e não insert: com o id igual ao do sync e do webhook, um deles
        // pode gravar a mesma cobrança antes — e isso não é erro.
        const { error: insErr } = await supabase.from('financial_records').upsert(records, { onConflict: 'id' });
        if (insErr) throw new Error('Cobrança criada no Asaas, mas falhou ao gravar o lançamento: ' + insErr.message);

        result = { payment, record: records[0], records };
        break;
      }

      case 'create_subscription': {
        const { client, customerId } = await ensureCustomer(params.clientId);
        const asaasBody: Record<string, unknown> = {
          customer: customerId,
          billingType: params.billingType || 'UNDEFINED',
          value: Number(params.value),
          nextDueDate: params.nextDueDate,
          cycle: params.cycle || 'MONTHLY',
          description: params.description || '',
          ...chargeTerms(params),
        };
        if (params.endDate) asaasBody.endDate = params.endDate;
        const sub = await asaas('/subscriptions', 'POST', asaasBody);

        // MESMO id que o asaas-sync usaria. Antes a criação gravava
        // s{timestamp} e o sync sa{asaas_id}: a reconciliação dependia de haver
        // constraint única em asaas_id, e sem ela nascia uma segunda linha.
        const row: Record<string, unknown> = {
          id: `sa${sub.id}`,
          tenant_id: client.tenant_id,
          client_id: params.clientId,
          product_id: params.productId || null,
          split_products: (params.splitProducts as any[])?.length ? params.splitProducts : null,
          product_manual: !!params.productId || !!(params.splitProducts as any[])?.length,
          asaas_id: sub.id,
          description: params.description || '',
          value: Number(params.value),
          cycle: params.cycle || 'MONTHLY',
          billing_type: params.billingType || 'UNDEFINED',
          next_due_date: params.nextDueDate,
          status: 'ACTIVE',
        };
        if (params.endDate) row.end_date = params.endDate;
        if (params.maxPayments) row.max_payments = Number(params.maxPayments);
        const { error: insErr } = await supabase.from('subscriptions').insert(row);
        if (insErr) throw new Error('Assinatura criada no Asaas, mas falhou ao gravar: ' + insErr.message);

        result = { subscription: sub, row };
        break;
      }

      case 'customer_contacts': {
        // Lista telefone/e-mail dos clientes direto do Asaas (não guardamos no banco)
        const all: any[] = [];
        let offset = 0;
        while (true) {
          const page = await asaas(`/customers?limit=100&offset=${offset}`, 'GET');
          all.push(...(page.data || []));
          if (!page.hasMore) break;
          offset += 100;
          if (offset > 10000) break;
        }
        result = {
          contacts: all.map((c: any) => ({
            id: c.id,
            name: c.name,
            phone: c.mobilePhone || c.phone || null,
            email: c.email || null,
          })),
        };
        break;
      }

      case 'fiscal_status': {
        // A emissão depende da configuração fiscal municipal feita na conta
        // Asaas (certificado/credenciais da prefeitura). Sem ela, nada emite —
        // então a tela pergunta antes de oferecer.
        const optional = async (path: string) => {
          try { return await asaas(path, 'GET'); } catch { return null; }
        };
        const [info, services] = await Promise.all([
          optional('/fiscalInfo'),
          optional('/fiscalInfo/services?limit=100'),
        ]);
        result = {
          configured: !!(info && (info.municipalInscription || info.serviceListItem || info.certificateSent || info.accessTokenSent)),
          info: info
            ? {
                email: info.email || null,
                municipalInscription: info.municipalInscription || null,
                simplesNacional: !!info.simplesNacional,
                specialTaxRegime: info.specialTaxRegime || null,
                serviceListItem: info.serviceListItem || null,
                certificateSent: !!info.certificateSent,
                accessTokenSent: !!info.accessTokenSent,
              }
            : null,
          services: (services?.data || []).map((s: any) => ({
            id: s.id, description: s.description, issTax: s.issTax ?? null,
          })),
        };
        break;
      }

      case 'schedule_invoice': {
        // Nota avulsa: amarrada a uma cobrança quando existe, senão ao cliente.
        const payload: Record<string, unknown> = {
          serviceDescription: params.serviceDescription || '',
          observations: params.observations || '',
          value: Number(params.value),
          deductions: Number(params.deductions) || 0,
          effectiveDate: params.effectiveDate,
          taxes: params.taxes,
        };
        if (params.paymentId) {
          await cobrancaDaEmpresa(String(params.paymentId));
          payload.payment = params.paymentId;
        } else if (params.clientId) {
          const { customerId } = await ensureCustomer(params.clientId);
          payload.customer = customerId;
        } else {
          throw new Error('Informe a cobrança ou o cliente da nota.');
        }
        if (params.municipalServiceId) payload.municipalServiceId = params.municipalServiceId;
        else if (params.municipalServiceCode) payload.municipalServiceCode = params.municipalServiceCode;
        else throw new Error('Informe o serviço municipal da nota.');
        if (params.updatePayment !== undefined) payload.updatePayment = !!params.updatePayment;

        result = { invoice: await asaas('/invoices', 'POST', payload) };
        break;
      }

      case 'subscription_invoice_settings': {
        // Configuração de NF automática: vale para toda cobrança que a
        // assinatura gerar daqui pra frente.
        const subId = String(params.subscriptionId || '');
        if (!subId) throw new Error('Assinatura sem vínculo no Asaas.');
        await assinaturaDaEmpresa(subId);

        if (params.remove) {
          await asaas(`/subscriptions/${subId}/invoiceSettings`, 'DELETE');
          result = { settings: null };
        } else if (params.settings) {
          result = { settings: await asaas(`/subscriptions/${subId}/invoiceSettings`, 'POST', params.settings) };
        } else {
          // Sem configuração, o Asaas responde erro — aqui isso é só "não tem".
          let current: any = null;
          try { current = await asaas(`/subscriptions/${subId}/invoiceSettings`, 'GET'); } catch { current = null; }
          result = { settings: current };
        }
        break;
      }

      case 'customer_notifications': {
        // Notificação no Asaas é por cliente, não por cobrança — é aqui que se
        // escolhe e-mail, SMS, WhatsApp ou ligação, evento a evento.
        const { data: client } = await supabase.from('clients')
          .select('id, asaas_customer_id').eq('id', params.clientId).single();
        if (!client) throw new Error('Cliente não encontrado.');
        if (!client.asaas_customer_id) {
          // Não força a criação no Asaas só para ler configuração.
          result = { linked: false, notificationDisabled: false, notifications: [] };
          break;
        }
        const [customer, list] = await Promise.all([
          asaas(`/customers/${client.asaas_customer_id}`, 'GET'),
          asaas(`/customers/${client.asaas_customer_id}/notifications`, 'GET'),
        ]);
        result = {
          linked: true,
          notificationDisabled: !!customer.notificationDisabled,
          notifications: (list.data || []).map((n: any) => ({
            id: n.id,
            event: n.event,
            enabled: !!n.enabled,
            emailEnabledForProvider: !!n.emailEnabledForProvider,
            smsEnabledForProvider: !!n.smsEnabledForProvider,
            emailEnabledForCustomer: !!n.emailEnabledForCustomer,
            smsEnabledForCustomer: !!n.smsEnabledForCustomer,
            phoneCallEnabledForCustomer: !!n.phoneCallEnabledForCustomer,
            whatsappEnabledForCustomer: !!n.whatsappEnabledForCustomer,
            scheduleOffset: n.scheduleOffset ?? 0,
          })),
        };
        break;
      }

      case 'update_customer_notifications': {
        const { data: client } = await supabase.from('clients')
          .select('id, asaas_customer_id').eq('id', params.clientId).single();
        if (!client?.asaas_customer_id) throw new Error('Cliente ainda não está no Asaas.');

        if (params.notificationDisabled !== undefined) {
          await asaas(`/customers/${client.asaas_customer_id}`, 'PUT', {
            notificationDisabled: !!params.notificationDisabled,
          });
        }
        const list = (params.notifications as any[]) || [];
        if (list.length) {
          await asaas('/notifications/batch', 'PUT', {
            customer: client.asaas_customer_id,
            notifications: list,
          });
        }
        result = { updated: true };
        break;
      }

      case 'payment_share_info': {
        // Tudo que dá para mandar na mão para o cliente: link da fatura, PDF do
        // boleto, linha digitável e PIX copia-e-cola.
        // Cada parte é opcional de propósito — cobrança só de cartão não tem
        // boleto, cobrança já paga não tem mais QR de PIX — e a falta de uma não
        // pode derrubar as outras.
        const paymentId = String(params.paymentId || '');
        if (!paymentId) throw new Error('Cobrança sem vínculo no Asaas.');
        await cobrancaDaEmpresa(paymentId);

        const payment = await asaas(`/payments/${paymentId}`, 'GET');
        const optional = async (path: string) => {
          try { return await asaas(path, 'GET'); } catch { return null; }
        };
        const [slip, pix] = await Promise.all([
          optional(`/payments/${paymentId}/identificationField`),
          optional(`/payments/${paymentId}/pixQrCode`),
        ]);

        result = {
          info: {
            status: payment.status || null,
            value: payment.value ?? null,
            dueDate: payment.dueDate || null,
            billingType: payment.billingType || null,
            invoiceUrl: payment.invoiceUrl || null,
            bankSlipUrl: payment.bankSlipUrl || null,
            identificationField: slip?.identificationField || null,
            barCode: slip?.barCode || null,
            pixPayload: pix?.payload || null,
            pixQrCode: pix?.encodedImage || null,
          },
        };
        break;
      }

      case 'update_charge': {
        // params: paymentId, recordId, value?, dueDate?, description?, billingType?, productId?
        await lancamentoDaCobranca(params.recordId, params.paymentId);
        const asaasPayload: Record<string, unknown> = {};
        if (params.value != null) asaasPayload.value = Number(params.value);
        if (params.dueDate) asaasPayload.dueDate = params.dueDate;
        if (params.description != null) asaasPayload.description = params.description;
        if (params.billingType) asaasPayload.billingType = params.billingType;

        let payment: any = null;
        if (Object.keys(asaasPayload).length && params.paymentId) {
          payment = await asaas(`/payments/${params.paymentId}`, 'PUT', asaasPayload);
        }

        const localUpdate: Record<string, unknown> = {};
        if (params.value != null) localUpdate.amount = Number(params.value);
        if (params.dueDate) { localUpdate.dueDate = params.dueDate; localUpdate.competenceDate = params.dueDate; }
        if (params.description != null) localUpdate.description = params.description;
        if (params.productId !== undefined) localUpdate.product_id = params.productId || null;
        // Rateio entre produtos + trava para o sync não desfazer a classificação.
        if (params.splitRevenue !== undefined) {
          localUpdate.split_revenue = (params.splitRevenue as any[])?.length ? params.splitRevenue : null;
        }
        if (params.productManual !== undefined) localUpdate.product_manual = !!params.productManual;

        if (Object.keys(localUpdate).length) {
          const { error } = await supabase.from('financial_records').update(localUpdate).eq('id', params.recordId);
          if (error) throw new Error('Falha ao atualizar o lançamento: ' + error.message);
        }
        result = { payment };
        break;
      }

      case 'delete_charge': {
        await lancamentoDaCobranca(params.recordId, params.paymentId);
        if (params.paymentId) await asaas(`/payments/${params.paymentId}`, 'DELETE');
        const { error } = await supabase.from('financial_records').delete().eq('id', params.recordId);
        if (error) throw new Error('Cobrança removida no Asaas, mas falhou ao remover o lançamento: ' + error.message);
        result = { deleted: true };
        break;
      }

      case 'update_subscription': {
        // params: subscriptionId, rowId, value?, nextDueDate?, cycle?, description?, billingType?, productId?, endDate?, maxPayments?
        await linhaDaAssinatura(params.rowId, params.subscriptionId);
        const asaasPayload: Record<string, unknown> = {};
        if (params.value != null) asaasPayload.value = Number(params.value);
        if (params.nextDueDate) asaasPayload.nextDueDate = params.nextDueDate;
        if (params.cycle) asaasPayload.cycle = params.cycle;
        if (params.description != null) asaasPayload.description = params.description;
        if (params.billingType) asaasPayload.billingType = params.billingType;
        if (params.endDate !== undefined) asaasPayload.endDate = params.endDate || null;

        let subscription: any = null;
        if (Object.keys(asaasPayload).length && params.subscriptionId) {
          subscription = await asaas(`/subscriptions/${params.subscriptionId}`, 'PUT', asaasPayload);
        }

        const localUpdate: Record<string, unknown> = {};
        if (params.value != null) localUpdate.value = Number(params.value);
        if (params.nextDueDate) localUpdate.next_due_date = params.nextDueDate;
        if (params.cycle) localUpdate.cycle = params.cycle;
        if (params.description != null) localUpdate.description = params.description;
        if (params.billingType) localUpdate.billing_type = params.billingType;
        if (params.endDate !== undefined) localUpdate.end_date = params.endDate || null;
        if (params.maxPayments !== undefined) localUpdate.max_payments = params.maxPayments || null;
        if (params.productId !== undefined) localUpdate.product_id = params.productId || null;
        const splitProducts = (params.splitProducts as { product_id: string; pct: number }[] | null | undefined);
        if (splitProducts !== undefined) {
          localUpdate.split_products = splitProducts?.length ? splitProducts : null;
        }
        if (params.productManual !== undefined) localUpdate.product_manual = !!params.productManual;

        if (Object.keys(localUpdate).length) {
          const { error } = await supabase.from('subscriptions').update(localUpdate).eq('id', params.rowId);
          if (error) throw new Error('Falha ao atualizar a assinatura: ' + error.message);
        }

        // Propaga o rateio para as cobranças desta assinatura já na hora, em vez
        // de esperar o sync da próxima hora. Cobranças com produto definido na
        // mão ficam de fora — lá o usuário já decidiu.
        let chargesUpdated = 0;
        if (splitProducts !== undefined && params.subscriptionId) {
          const { data: charges } = await supabase.from('financial_records')
            .select('id, amount')
            .eq('asaas_subscription_id', params.subscriptionId)
            .eq('product_manual', false);
          for (const c of charges || []) {
            const parts = applySplit(splitProducts || [], Number(c.amount) || 0);
            const dominant = parts.length
              ? parts.reduce((a, b) => (b.amount > a.amount ? b : a), parts[0]).product_id
              : (params.productId || null);
            const { error } = await supabase.from('financial_records')
              .update({ split_revenue: parts.length ? parts : null, product_id: dominant })
              .eq('id', c.id);
            if (!error) chargesUpdated++;
          }
        }
        result = { subscription, chargesUpdated };
        break;
      }

      /**
       * Saque a partir de um lançamento de despesa: PIX por chave, PIX
       * copia-e-cola ou TED. A intenção é gravada ANTES de chamar o Asaas — a
       * validação de saque chega ~5s depois da criação e precisa ter contra o
       * que conferir. Sem intenção correspondente, o saque morre lá.
       *
       * method: PIX_KEY (padrão, mantém o comportamento antigo) | PIX_QR | TED
       */
      case 'create_transfer': {
        if (!podePagar) throw new Error('Você não tem permissão para fazer pagamentos.');
        const { data: rec, error: recErr } = await supabase
          .from('financial_records').select('*').eq('id', params.recordId).single();
        if (recErr || !daEmpresa(rec)) throw new Error('Lançamento não encontrado.');
        if (rec.type !== 'Despesa') throw new Error('Só é possível pagar lançamentos de despesa.');
        if (rec.status === 'Pago') throw new Error('Este lançamento já está pago.');
        if (rec.asaas_transfer_id) throw new Error('Já existe uma transferência para este lançamento.');
        if (rec.asaas_bill_id) throw new Error('Este lançamento já foi enviado como boleto.');

        const method = String(params.method || 'PIX_KEY').toUpperCase();
        const acc = rec.payment_account || {};
        const value = Math.abs(Number(rec.amount) || 0);
        if (!value) throw new Error('Valor do lançamento inválido.');

        const intentId = `pi_${crypto.randomUUID()}`;
        const description = (params.description || rec.description || 'Pagamento').slice(0, 120);

        // Monta o destino conforme o meio, e guarda na intenção exatamente o
        // que a função de aprovação vai conferir depois.
        let pixKey: string | null = null;
        let pixKeyType: string | null = null;
        let destination: Record<string, unknown> | null = null;
        let payload: Record<string, unknown>;

        if (method === 'PIX_QR') {
          const code = String(params.payload || '').trim();
          if (!code) throw new Error('Cole o PIX copia-e-cola.');
          destination = { payload: code };
          payload = {
            qrCode: { payload: code },
            value,
            description,
            ...(params.scheduleDate ? { scheduleDate: params.scheduleDate } : {}),
          };
        } else if (method === 'TED') {
          const b = params.bankAccount || {};
          const bankCode = digits(b.bankCode);
          const agency = digits(b.agency);
          const account = digits(b.account);
          const ownerDoc = digits(b.cpfCnpj);
          if (!bankCode || !agency || !account || !b.ownerName || !ownerDoc) {
            throw new Error('Informe banco, agência, conta, titular e CPF/CNPJ do favorecido.');
          }
          destination = { bankCode, agency, account, accountDigit: digits(b.accountDigit), cpfCnpj: ownerDoc, ownerName: String(b.ownerName).trim(), bankAccountType: b.bankAccountType || 'CONTA_CORRENTE' };
          payload = {
            value,
            bankAccount: {
              bank: { code: bankCode },
              ownerName: String(b.ownerName).trim(),
              cpfCnpj: ownerDoc,
              agency,
              account,
              accountDigit: digits(b.accountDigit) || undefined,
              bankAccountType: b.bankAccountType || 'CONTA_CORRENTE',
            },
            operationType: 'TED',
            description,
            externalReference: intentId,
            ...(params.scheduleDate ? { scheduleDate: params.scheduleDate } : {}),
          };
        } else {
          // PIX por chave: a do lançamento, ou a informada na hora do pagamento.
          // A chave vai normalizada — o Asaas recusa CPF/CNPJ com máscara.
          pixKeyType = params.pixKeyType || acc.pixKeyType || null;
          pixKey = normalizePixKey(params.pixKey || acc.pixKey || '', pixKeyType);
          if (!pixKey) throw new Error('Informe a chave PIX do favorecido.');
          destination = { pixKey, pixKeyType };
          payload = {
            value,
            pixAddressKey: pixKey,
            pixAddressKeyType: pixKeyType || undefined,
            description,
            externalReference: intentId,
            ...(params.scheduleDate ? { scheduleDate: params.scheduleDate } : {}),
          };
        }

        await conferirPedidoVivo(rec);

        // Pedido de pagamento só é gravado com a chave de serviço: é ele que
        // libera o saque na validação, então o usuário não pode escrever nele.
        const { error: intErr } = await admin.from('payment_intents').insert({
          id: intentId,
          tenant_id: ASAAS_TENANT_ID,
          record_id: rec.id,
          value,
          method,
          destination,
          pix_key: pixKey,
          pix_key_type: pixKeyType,
          holder: params.holder || acc.holder || null,
          description: rec.description || null,
          record_description: rec.description || null,
          schedule_date: params.scheduleDate || null,
          requested_by: user.id,
          // Com aprovacao ligada o dinheiro nao sai agora: o pedido espera aval.
          status: requireApproval ? 'PENDING_APPROVAL' : 'AWAITING_APPROVAL',
        });
        if (intErr) throw new Error(erroDoPedido(intErr, 'o pedido de pagamento'));

        if (requireApproval) {
          result = { pendingApproval: true, intentId };
          break;
        }

        let transfer: any;
        try {
          // O copia-e-cola não passa por /transfers: é uma transação PIX.
          transfer = method === 'PIX_QR'
            ? await asaas('/pix/qrCodes/pay', 'POST', payload)
            : await asaas('/transfers', 'POST', payload);
        } catch (e) {
          // Sem resposta: pode ter saído. O pedido fica vivo, segurando uma
          // segunda tentativa, até o Asaas avisar ou a próxima tentativa conferir.
          if (e instanceof SemResposta) throw new Error(NAO_TENTE_DE_NOVO);
          // Sem transferência criada a intenção não pode ficar viva: ela é o que
          // autoriza um saque na validação.
          await admin.from('payment_intents')
            .update({ status: 'FAILED', refuse_reason: String((e as Error)?.message || e), decided_at: new Date().toISOString() })
            .eq('id', intentId);
          throw e;
        }

        await admin.from('payment_intents')
          .update({ asaas_transfer_id: transfer.id }).eq('id', intentId);
        await supabase.from('financial_records')
          .update({ asaas_transfer_id: transfer.id }).eq('id', rec.id);

        result = { transfer, intentId };
        break;
      }

      /**
       * Pagamento de boleto/tributo pela conta Asaas (Pague Contas).
       * O dinheiro sai do saldo do Asaas — por isso o lançamento é conferido
       * antes, e o asaas_bill_id é gravado na hora para o sync não abrir uma
       * segunda despesa para a mesma conta.
       */
      case 'pay_bill': {
        const line = digits(params.identificationField);
        if (!podePagar) throw new Error('Você não tem permissão para fazer pagamentos.');
        if (line.length < 44) throw new Error('Linha digitável inválida — confira os números do boleto.');

        const { data: rec, error: recErr } = await supabase
          .from('financial_records').select('*').eq('id', params.recordId).single();
        if (recErr || !daEmpresa(rec)) throw new Error('Lançamento não encontrado.');
        if (rec.type !== 'Despesa') throw new Error('Só é possível pagar lançamentos de despesa.');
        if (rec.status === 'Pago') throw new Error('Este lançamento já está pago.');
        if (rec.asaas_bill_id) throw new Error('Este lançamento já tem um pagamento no Asaas.');
        if (rec.asaas_transfer_id) throw new Error('Este lançamento já foi pago por PIX.');

        const payload: Record<string, unknown> = {
          identificationField: line,
          externalReference: rec.id,
          description: (params.description || rec.description || 'Pagamento').slice(0, 120),
        };
        // Conta vencida o Asaas não agenda — manda pagar na hora.
        if (params.scheduleDate) payload.scheduleDate = params.scheduleDate;
        // Boleto sem valor/vencimento no código de barras (concessionária, tributo).
        if (params.value) payload.value = Number(params.value);
        if (params.dueDate) payload.dueDate = params.dueDate;

        await conferirPedidoVivo(rec);

        // O boleto também passa a ter pedido registrado, com ou sem aprovação
        // ligada: é ele (e o índice único) que segura um segundo pagamento da
        // mesma conta quando dois pedidos chegam juntos.
        const intentId = `pi_${crypto.randomUUID()}`;
        const { error: intErr } = await admin.from('payment_intents').insert({
          id: intentId,
          tenant_id: ASAAS_TENANT_ID,
          record_id: rec.id,
          value: Math.abs(Number(rec.amount) || 0),
          method: 'BOLETO',
          destination: { line, value: params.value || null, dueDate: params.dueDate || null },
          description: rec.description || null,
          record_description: rec.description || null,
          schedule_date: params.scheduleDate || null,
          requested_by: user.id,
          status: requireApproval ? 'PENDING_APPROVAL' : 'AWAITING_APPROVAL',
        });
        if (intErr) throw new Error(erroDoPedido(intErr, 'o pedido de pagamento'));

        if (requireApproval) {
          result = { pendingApproval: true, intentId };
          break;
        }

        let bill: any;
        try {
          bill = await asaas('/bill', 'POST', payload);
        } catch (e) {
          if (e instanceof SemResposta) throw new Error(NAO_TENTE_DE_NOVO);
          await admin.from('payment_intents')
            .update({ status: 'FAILED', refuse_reason: String((e as Error)?.message || e), decided_at: new Date().toISOString() })
            .eq('id', intentId);
          throw e;
        }

        // Boleto não passa pela validação de saque: enviado, o pedido está resolvido.
        await admin.from('payment_intents')
          .update({ status: 'APPROVED', asaas_transfer_id: bill.id, decided_at: new Date().toISOString() })
          .eq('id', intentId);

        const { error: upErr } = await supabase.from('financial_records')
          .update({ asaas_bill_id: bill.id }).eq('id', rec.id);
        if (upErr) throw new Error('Conta enviada ao Asaas, mas falhou ao vincular ao lançamento: ' + upErr.message);

        result = { bill, intentId };
        break;
      }

      /**
       * Aprova um pedido parado e so entao cria o pagamento no Asaas. E aqui
       * que o dinheiro comeca a sair — por isso exige admin, e o destino vem da
       * intencao registrada, nao de parametros novos da chamada.
       */
      case 'approve_payment': {
        if (!isAdmin) throw new Error('Somente um administrador pode aprovar pagamentos.');

        const { data: intent, error: intErr } = await admin
          .from('payment_intents').select('*')
          .eq('id', params.intentId).eq('tenant_id', ASAAS_TENANT_ID).maybeSingle();
        if (intErr || !intent) throw new Error('Pedido de pagamento não encontrado.');
        if (intent.status !== 'PENDING_APPROVAL') {
          throw new Error(`Este pedido já foi processado (${intent.status}).`);
        }

        const { data: rec } = await supabase
          .from('financial_records').select('*').eq('id', intent.record_id).single();
        if (!daEmpresa(rec)) throw new Error('Lançamento do pedido não existe mais.');
        if (rec.status === 'Pago') throw new Error('Este lançamento já está pago.');
        if (rec.asaas_transfer_id || rec.asaas_bill_id) {
          throw new Error('Este lançamento já foi enviado ao Asaas.');
        }

        const method = String(intent.method || 'PIX_KEY').toUpperCase();
        const value = Math.abs(Number(intent.value) || 0);
        const description = (intent.record_description || rec.description || 'Pagamento').slice(0, 120);
        const payload = payloadFromDestination(
          method, intent.destination || {}, value, description, intent.schedule_date, intent.id,
        );

        // Fica com o pedido antes de chamar o Asaas, na mesma condição em que
        // foi lido: se dois administradores aprovarem juntos, só um passa.
        const { data: meu } = await admin.from('payment_intents')
          .update({ status: 'AWAITING_APPROVAL', approved_by: user.id })
          .eq('id', intent.id).eq('status', 'PENDING_APPROVAL').select('id');
        if (!meu?.length) throw new Error('Este pedido acabou de ser processado por outra pessoa.');

        let feito: any;
        try {
          feito = method === 'BOLETO' ? await asaas('/bill', 'POST', payload)
            : method === 'PIX_QR' ? await asaas('/pix/qrCodes/pay', 'POST', payload)
              : await asaas('/transfers', 'POST', payload);
        } catch (e) {
          if (e instanceof SemResposta) throw new Error(NAO_TENTE_DE_NOVO);
          await admin.from('payment_intents')
            .update({ status: 'FAILED', refuse_reason: String((e as Error)?.message || e), decided_at: new Date().toISOString(), approved_by: user.id })
            .eq('id', intent.id);
          throw e;
        }

        // Boleto nao passa pela validacao de saque: ja nasce resolvido.
        await admin.from('payment_intents').update({
          status: method === 'BOLETO' ? 'APPROVED' : 'AWAITING_APPROVAL',
          approved_by: user.id,
          asaas_transfer_id: feito.id,
          ...(method === 'BOLETO' ? { decided_at: new Date().toISOString() } : {}),
        }).eq('id', intent.id);

        await supabase.from('financial_records')
          .update(method === 'BOLETO' ? { asaas_bill_id: feito.id } : { asaas_transfer_id: feito.id })
          .eq('id', rec.id);

        result = { approved: true, method, payment: feito };
        break;
      }

      case 'reject_payment': {
        if (!isAdmin) throw new Error('Somente um administrador pode recusar pagamentos.');
        const { data: intent } = await admin
          .from('payment_intents').select('id, status')
          .eq('id', params.intentId).eq('tenant_id', ASAAS_TENANT_ID).maybeSingle();
        if (!intent) throw new Error('Pedido de pagamento não encontrado.');
        if (intent.status !== 'PENDING_APPROVAL') {
          throw new Error(`Este pedido já foi processado (${intent.status}).`);
        }
        await admin.from('payment_intents').update({
          status: 'REJECTED',
          refuse_reason: String(params.reason || 'Recusado no sistema.'),
          approved_by: user.id,
          decided_at: new Date().toISOString(),
        }).eq('id', params.intentId);
        result = { rejected: true };
        break;
      }

      case 'cancel_subscription': {
        // Cancelar no Asaas é remover a assinatura (para de gerar cobrança).
        // Aqui ela fica, como INACTIVE, para o histórico e a lista de
        // encerradas; o asaas-sync não apaga as INACTIVE.
        await linhaDaAssinatura(params.rowId, params.subscriptionId);
        const hoje = hojeSP();
        if (params.subscriptionId) await asaas(`/subscriptions/${params.subscriptionId}`, 'DELETE');
        const { error } = await supabase.from('subscriptions')
          .update({ status: 'INACTIVE', end_date: hoje }).eq('id', params.rowId);
        if (error) throw new Error('Assinatura cancelada no Asaas, mas falhou ao marcar aqui: ' + error.message);
        result = { cancelled: true, end_date: hoje };
        break;
      }

      case 'delete_subscription': {
        await linhaDaAssinatura(params.rowId, params.subscriptionId);
        if (params.subscriptionId) await asaas(`/subscriptions/${params.subscriptionId}`, 'DELETE');
        const { error } = await supabase.from('subscriptions').delete().eq('id', params.rowId);
        if (error) throw new Error('Assinatura removida no Asaas, mas falhou ao remover: ' + error.message);
        result = { deleted: true };
        break;
      }

      default:
        throw new Error('Ação inválida: ' + action);
    }

    return new Response(JSON.stringify({ success: true, ...result }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (e) {
    return new Response(JSON.stringify({ success: false, error: String((e as Error)?.message || e) }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
