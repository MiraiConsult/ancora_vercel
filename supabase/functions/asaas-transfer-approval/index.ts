// Supabase Edge Function: asaas-transfer-approval
//
// Segunda chave da trava de saque. Com o "mecanismo de validação de saque"
// ligado no painel do Asaas, TODA saída de dinheiro pedida pela API fica
// retida: o Asaas chama esta função ~5s depois e só executa se respondermos
// APPROVED. Sem resposta em 3 tentativas, o Asaas cancela a operação sozinho.
//
// A regra é uma só: aprova apenas a operação que corresponde a uma intenção
// que o próprio sistema registrou (mesmo id, mesmo valor, mesmo destino, ainda
// não usada). Assim, uma chave de API vazada não consegue sacar nada — a
// transferência até é criada no Asaas, mas morre aqui.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const APPROVAL_TOKEN = Deno.env.get('ASAAS_TRANSFER_TOKEN') || '';
// A conta Asaas é de uma empresa só: pedido de qualquer outra nunca libera saque.
const ASAAS_TENANT_ID = Deno.env.get('ASAAS_TENANT_ID') || '';

const digits = (s: unknown) => String(s ?? '').replace(/\D/g, '');

const reply = (status: 'APPROVED' | 'REFUSED', refuseReason?: string) =>
  new Response(
    JSON.stringify(refuseReason ? { status, refuseReason } : { status }),
    { headers: { 'Content-Type': 'application/json' } },
  );

// Cada tipo de saque chega num campo diferente do payload e corresponde a um
// método registrado na intenção. O que não está neste mapa o sistema não emite
// — recarga de celular, devolução de PIX — e por isso nunca é aprovado.
const OPERACOES: Record<string, { campo: string; metodos: string[] }> = {
  TRANSFER: { campo: 'transfer', metodos: ['PIX_KEY', 'TED'] },
  BILL: { campo: 'bill', metodos: ['BOLETO'] },
  PIX_QR_CODE: { campo: 'pixQrCode', metodos: ['PIX_QR'] },
};

Deno.serve(async (req: Request) => {
  const admin = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );

  try {
    // Sem o token configurado a função não atende ninguém. Antes, sem ele, a
    // conferência era pulada e qualquer chamada chegava até a decisão.
    const token = req.headers.get('asaas-access-token');
    if (!APPROVAL_TOKEN || token !== APPROVAL_TOKEN) {
      return new Response('unauthorized', { status: 401 });
    }

    const body = await req.json();
    const tipo = String(body?.type || '').toUpperCase();
    const spec = OPERACOES[tipo];
    // Sem `type` o payload é o objeto da operação na raiz (formato antigo).
    const op = (spec ? body?.[spec.campo] : null) ?? body?.transfer ?? body;

    // Auditoria antes de decidir: uma recusa precisa deixar rastro.
    await admin.from('asaas_webhook_events').insert({
      event: 'TRANSFER_APPROVAL_REQUEST',
      payment_id: op?.id ?? null,
      payload: body,
    });

    if (!ASAAS_TENANT_ID) {
      return reply('REFUSED', 'Empresa da conta Asaas não configurada no sistema.');
    }

    // Tipo conhecido pelo Asaas mas que o sistema não emite: nada a conferir.
    if (tipo && !spec) {
      return reply('REFUSED', `Este sistema não emite operações do tipo ${tipo}.`);
    }

    // A intenção é achada pela referência que mandamos na criação. O PIX
    // copia-e-cola não aceita externalReference, e o pagamento de conta leva o
    // id do lançamento — por isso os dois caminhos alternativos abaixo.
    // Em todos eles só vale pedido da empresa dona da conta Asaas.
    let intent: any = null;
    const ref: string | undefined = op?.externalReference;

    if (ref) {
      const { data } = await admin.from('payment_intents').select('*')
        .eq('id', ref).eq('tenant_id', ASAAS_TENANT_ID).maybeSingle();
      intent = data;
      if (!intent) {
        const { data: porLancamento } = await admin.from('payment_intents')
          .select('*')
          .eq('tenant_id', ASAAS_TENANT_ID)
          .eq('record_id', ref)
          .eq('status', 'AWAITING_APPROVAL')
          .order('created_at', { ascending: false })
          .limit(1);
        intent = porLancamento?.[0] || null;
      }
    }

    if (!intent) {
      // Sem referência: casa por valor entre os pedidos do mesmo método que
      // ainda esperam e foram feitos há poucos minutos. Continua valendo a
      // regra — sem pedido registrado pelo sistema, nada é aprovado.
      const desde = new Date(Date.now() - 15 * 60 * 1000).toISOString();
      let q = admin.from('payment_intents')
        .select('*')
        .eq('tenant_id', ASAAS_TENANT_ID)
        .eq('status', 'AWAITING_APPROVAL')
        .gte('created_at', desde)
        .order('created_at', { ascending: false });
      if (spec) q = q.in('method', spec.metodos);

      const { data } = await q;
      const qrPayload = String(op?.qrCode?.payload ?? op?.payload ?? '').trim();
      intent = (data || []).find((i: any) => {
        const mesmoValor = Math.round(Number(i.value) * 100) === Math.round(Number(op?.value) * 100);
        const esperado = String(i.destination?.payload || '').trim();
        return mesmoValor && (!qrPayload || !esperado || qrPayload === esperado);
      }) || null;
    }

    if (!intent || intent.tenant_id !== ASAAS_TENANT_ID) {
      return reply('REFUSED', 'Nenhuma solicitação de pagamento corresponde a esta operação.');
    }
    if (intent.status !== 'AWAITING_APPROVAL') {
      return reply('REFUSED', `Solicitação já processada (${intent.status}).`);
    }

    const metodo = String(intent.method || 'PIX_KEY').toUpperCase();
    // O tipo que o Asaas mandou tem que ser o mesmo que pedimos: sem isso, uma
    // intenção de PIX poderia liberar um saque de outra natureza.
    if (spec && !spec.metodos.includes(metodo)) {
      return reply('REFUSED', 'Tipo de operação diferente do que foi pedido no sistema.');
    }

    // Valor e destino têm que bater exatamente com o que foi pedido no sistema.
    const mesmoValor = Math.round(Number(intent.value) * 100) === Math.round(Number(op?.value) * 100);
    const dest = intent.destination || {};

    let mesmoDestino = false;
    let porque = 'Destino divergente do pedido.';
    // Boleto é o único caso em que o valor pode subir sozinho (juros e multa
    // entre o registro do pedido e o pagamento). Quando a linha digitável
    // volta e confere, é ela que autoriza — o valor quem manda é o emissor.
    let linhaConferida = false;

    if (metodo === 'TED') {
      // Conta bancária: banco, agência, conta e documento do titular.
      const ba = op?.bankAccount ?? {};
      mesmoDestino = digits(ba?.bank?.code ?? ba?.bankCode) === digits(dest.bankCode)
        && digits(ba?.agency) === digits(dest.agency)
        && digits(ba?.account) === digits(dest.account)
        && digits(ba?.cpfCnpj) === digits(dest.cpfCnpj);
      porque = 'Conta bancária de destino divergente do pedido.';
    } else if (metodo === 'PIX_QR') {
      const veio = String(op?.qrCode?.payload ?? op?.payload ?? '').trim();
      const esperado = String(dest.payload || '').trim();
      // Asaas nem sempre devolve o payload na validação; o casamento por valor
      // + janela de tempo já foi feito acima.
      mesmoDestino = !veio || !esperado || veio === esperado;
      porque = 'Código PIX de destino divergente do pedido.';
    } else if (metodo === 'BOLETO') {
      const veio = digits(op?.identificationField);
      const esperado = digits(dest.line);
      mesmoDestino = !veio || !esperado || veio === esperado;
      linhaConferida = !!veio && !!esperado && veio === esperado;
      porque = 'Linha digitável divergente do pedido.';
    } else {
      const chave = op?.pixAddressKey ?? op?.bankAccount?.pixAddressKey ?? '';
      const esperado = dest.pixKey ?? intent.pix_key;
      mesmoDestino = String(chave).trim() === String(esperado || '').trim()
        // CPF/CNPJ e telefone podem voltar formatados de outro jeito.
        || (digits(chave) !== '' && digits(chave) === digits(esperado));
      porque = 'Chave PIX de destino divergente do pedido.';
    }

    if ((!mesmoValor && !linhaConferida) || !mesmoDestino) {
      const motivo = !mesmoDestino
        ? porque
        : `Valor divergente (pedido ${intent.value}, recebido ${op?.value}).`;
      await admin.from('payment_intents')
        .update({ status: 'REFUSED', refuse_reason: motivo, decided_at: new Date().toISOString() })
        .eq('id', intent.id);
      return reply('REFUSED', motivo);
    }

    // Marca como aprovada na mesma condição que foi lida: se duas chamadas
    // chegarem juntas, só uma consegue mudar de AWAITING_APPROVAL.
    const { data: claimed } = await admin.from('payment_intents')
      .update({
        status: 'APPROVED',
        decided_at: new Date().toISOString(),
        asaas_transfer_id: op?.id ?? intent.asaas_transfer_id,
      })
      .eq('id', intent.id).eq('status', 'AWAITING_APPROVAL')
      .select('id');

    if (!claimed?.length) return reply('REFUSED', 'Solicitação já processada.');

    return reply('APPROVED');
  } catch (e) {
    // Erro nosso não pode virar aprovação por acidente.
    console.error('transfer-approval:', String((e as Error)?.message || e));
    return reply('REFUSED', 'Falha ao validar a solicitação no sistema.');
  }
});
