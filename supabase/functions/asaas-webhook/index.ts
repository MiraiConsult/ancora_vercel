// Supabase Edge Function: asaas-webhook
// Recebe notificações de pagamento do Asaas e atualiza o status do lançamento financeiro.
// Público (sem JWT) — o Asaas chama diretamente. Validado por um token compartilhado.
// Configure a URL desta função no painel Asaas (Configurações > Webhooks) e o mesmo
// token em "Token de autenticação" e na secret ASAAS_WEBHOOK_TOKEN.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
  carregarClassificacao, clienteIgnorado, descricaoIgnorada, normalize,
} from '../_shared/cobrancaAsaas.ts';
import { casarPedidoPixQr, soData } from '../_shared/pagamentos.ts';
import { hojeSP, lerTudo } from '../_shared/banco.ts';

const WEBHOOK_TOKEN = Deno.env.get('ASAAS_WEBHOOK_TOKEN') || '';
// Conta Asaas única — as contas pagas não trazem tenant, então vêm daqui.
const ASAAS_TENANT_ID = Deno.env.get('ASAAS_TENANT_ID') || '';
const ASAAS_BASE_URL = Deno.env.get('ASAAS_BASE_URL') || 'https://api.asaas.com/v3';
const ASAAS_API_KEY = Deno.env.get('ASAAS_API_KEY') || '';

// Eventos de cobrança que não devem fazer nascer um lançamento.
const SEM_IMPORTAR = ['PAYMENT_DELETED', 'PAYMENT_REFUNDED', 'PAYMENT_PARTIALLY_REFUNDED'];

// "O cliente abriu o boleto": não muda nada no sistema e era um em cada sete
// eventos guardados. Não é registrado nem processado.
const SO_VISUALIZACAO = ['PAYMENT_CHECKOUT_VIEWED', 'PAYMENT_BANK_SLIP_VIEWED'];

/**
 * Cobrança que ainda não existe no sistema entra aqui, na hora em que o Asaas
 * avisa. Antes ela só aparecia quando alguém rodava o sync (botão Sincronizar),
 * porque o webhook apenas atualizava status de lançamento já existente.
 * Mesmas regras do sync: ignorados, produto, rateio, rubrica (mensageria e ads
 * vão para a rubrica de repasse).
 */
async function importarCobranca(admin: any, p: any) {
  if (!p?.id || p.deleted || !ASAAS_TENANT_ID) return;
  const tenantId = ASAAS_TENANT_ID;

  const { data: existe } = await admin.from('financial_records')
    .select('id').eq('asaas_payment_id', p.id).maybeSingle();
  if (existe) return;

  if (descricaoIgnorada(p.description)) return;
  const ctx = await carregarClassificacao(admin, tenantId);
  if (ctx.idsIgnorados.has(p.id)) return;

  // Cliente: o que já está vinculado; senão lê o cadastro no Asaas e vincula
  // pelo CNPJ ou cria, como o sync faria. Uma requisição só, e só para
  // cliente novo: a chave do Asaas é a mesma da cobrança do Kaivaa e é
  // bloqueada por excesso de chamadas.
  let companyId: string | null = null;
  if (p.customer) {
    const { data: cliente } = await admin.from('clients')
      .select('id, name').eq('tenant_id', tenantId).eq('asaas_customer_id', p.customer).maybeSingle();
    if (cliente) {
      if (clienteIgnorado(cliente.name)) return;
      companyId = cliente.id;
    } else if (ASAAS_API_KEY) {
      const res = await fetch(`${ASAAS_BASE_URL}/customers/${p.customer}`, {
        headers: { 'Content-Type': 'application/json', 'access_token': ASAAS_API_KEY },
      });
      const ac = res.ok ? await res.json().catch(() => null) : null;
      if (ac?.id) {
        if (clienteIgnorado(ac.name)) return;
        const doc = String(ac.cpfCnpj || '').replace(/\D/g, '');
        const clientes = doc
          ? await lerTudo(() => admin.from('clients').select('id, cnpj, asaas_customer_id').eq('tenant_id', tenantId))
          : [];
        const peloDoc = clientes.find((c: any) => String(c.cnpj || '').replace(/\D/g, '') === doc);
        if (peloDoc) {
          if (!peloDoc.asaas_customer_id) {
            await admin.from('clients').update({ asaas_customer_id: ac.id }).eq('id', peloDoc.id);
          }
          companyId = peloDoc.id;
        } else {
          const row = {
            id: `ca${ac.id}`,
            tenant_id: tenantId,
            name: ac.name || ac.company || 'Cliente Asaas',
            cnpj: ac.cpfCnpj || '',
            segment: '',
            status: 'Active',
            location: ac.city || '',
            asaas_customer_id: ac.id,
          };
          const { error } = await admin.from('clients').upsert(row, { onConflict: 'asaas_customer_id' });
          if (!error) companyId = row.id;
          else console.warn('cliente asaas:', error.message);
        }
      }
    }
  }

  const { data: bancos } = await admin.from('banks').select('id, name').eq('tenant_id', tenantId);
  const asaasBankId = (bancos || []).find((b: any) => normalize(b.name) === 'asaas')?.id || null;

  // ignoreDuplicates: o Asaas manda CREATED e, às vezes, RECEIVED quase juntos.
  // Quem chegar depois não sobrescreve o que o primeiro gravou.
  const { error } = await admin.from('financial_records')
    .upsert(ctx.linha(p, companyId, asaasBankId), { onConflict: 'asaas_payment_id', ignoreDuplicates: true });
  if (error) throw new Error(error.message);
}

Deno.serve(async (req: Request) => {
  try {
    // Sem o token configurado a função não atende ninguém. Antes, sem ele, a
    // conferência era pulada e qualquer um podia dar baixa em cobrança.
    const token = req.headers.get('asaas-access-token');
    if (!WEBHOOK_TOKEN || token !== WEBHOOK_TOKEN) {
      return new Response('unauthorized', { status: 401 });
    }

    const body = await req.json();
    const event: string | undefined = body?.event;
    const payment = body?.payment;

    if (SO_VISUALIZACAO.includes(event || '')) {
      return new Response(JSON.stringify({ received: true }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    );

    // Auditoria: o evento é guardado antes de qualquer coisa.
    const { data: registro } = await admin.from('asaas_webhook_events').insert({
      event,
      payment_id: payment?.id ?? null,
      // Evento de assinatura traz o objeto em body.subscription, não no payment.
      subscription_id: payment?.subscription ?? body?.subscription?.id ?? null,
      payload: body,
    }).select('id').maybeSingle();

    // O supabase-js não lança exceção quando o banco recusa uma gravação: ele
    // devolve { error }. Cada gravação passa por aqui, e o que falhar fica no
    // log e deixa o evento marcado como não processado (processed = false).
    // A resposta ao Asaas continua 200: erro seguido faz o Asaas pausar a fila
    // inteira, e o sync de hora em hora repõe o que este evento não gravou.
    const falhas: string[] = [];
    const gravar = async (oQue: string, operacao: PromiseLike<{ error: { message?: string } | null }>) => {
      try {
        const { error } = await operacao;
        if (error) falhas.push(`${oQue}: ${error.message || 'erro'}`);
      } catch (e) {
        falhas.push(`${oQue}: ${String((e as Error)?.message || e)}`);
      }
    };

    if (payment?.id) {
      if (!SEM_IMPORTAR.includes(event || '')) {
        // Falha aqui não pode virar erro do webhook: o Asaas pausa a fila
        // depois de erros seguidos, e aí nem o status das outras cobranças
        // chega. O sync segue como rede de segurança.
        try {
          await importarCobranca(admin, payment);
        } catch (e) {
          console.warn('importar cobrança:', String((e as Error)?.message || e));
        }
      }

      let update: Record<string, unknown> | null = null;

      switch (event) {
        case 'PAYMENT_CONFIRMED':
        case 'PAYMENT_RECEIVED':
          update = {
            status: 'Pago',
            // Mesma regra do sync (_shared/cobrancaAsaas.ts): vale o dia em que
            // o dinheiro cai na conta. Sem isso a baixa entrava com a data do
            // pagamento e o sync da hora seguinte a trocava pela de crédito.
            paymentDate: payment.creditDate || payment.estimatedCreditDate
              || payment.paymentDate || payment.confirmedDate || hojeSP(),
          };
          break;
        case 'PAYMENT_OVERDUE':
          update = { status: 'Atrasado' };
          break;
        case 'PAYMENT_REFUNDED':
          update = { status: 'Pendente' };
          break;
        default:
          update = null;
      }

      if (event === 'PAYMENT_DELETED') {
        // Cobrança apagada no Asaas não existe mais: o lançamento some junto.
        // Antes ela voltava para "Pendente" e ficava inflando o faturamento e a
        // inadimplência para sempre. Se for restaurada, o sync traz de volta.
        await gravar('apagar cobrança', admin.from('financial_records').delete()
          .eq('asaas_payment_id', payment.id).neq('status', 'Pago'));
      } else if (update) {
        await gravar('status da cobrança',
          admin.from('financial_records').update(update).eq('asaas_payment_id', payment.id));
      }
    }

    // ---- Assinaturas (eventos SUBSCRIPTION_*) ----
    // Assinatura excluída no Asaas continuava ACTIVE aqui e seguia projetando receita.
    const subscription = body?.subscription;
    if (subscription?.id) {
      if (event === 'SUBSCRIPTION_DELETED' || subscription.deleted) {
        await gravar('apagar assinatura', admin.from('subscriptions').delete().eq('asaas_id', subscription.id));
      } else if (event === 'SUBSCRIPTION_INACTIVATED' && subscription.status) {
        await gravar('status da assinatura',
          admin.from('subscriptions').update({ status: subscription.status }).eq('asaas_id', subscription.id));
      }
    }

    // ---- Transferências enviadas pelo sistema (eventos TRANSFER_*) ----
    const transfer = body?.transfer;
    if (transfer?.id) {
      // Casa pelo externalReference (id da intenção) e cai no id do Asaas
      // quando o evento não trouxer a referência.
      const ref = transfer.externalReference;
      let intent: any = null;
      if (ref) {
        intent = (await admin.from('payment_intents').select('*').eq('id', ref).maybeSingle()).data;
      }
      if (!intent) {
        intent = (await admin.from('payment_intents').select('*')
          .eq('asaas_transfer_id', transfer.id).limit(1).maybeSingle()).data;
      }
      if (!intent && !ref && ASAAS_TENANT_ID) {
        // PIX copia-e-cola: o Asaas avisa com um id que não é o devolvido na
        // hora do pagamento, e sem referência. Casa pelo valor e pela
        // descrição, e grava o id de verdade no pedido e no lançamento — é por
        // ele que os próximos avisos e o extrato reconhecem este pagamento.
        const { data: abertos } = await admin.from('payment_intents').select('*')
          .eq('tenant_id', ASAAS_TENANT_ID).eq('method', 'PIX_QR')
          .in('status', ['AWAITING_APPROVAL', 'APPROVED'])
          .order('created_at', { ascending: false }).limit(50);
        intent = casarPedidoPixQr(abertos || [], transfer, Date.now(), event === 'TRANSFER_CREATED');
        if (intent) {
          await gravar('id da transferência no pedido',
            admin.from('payment_intents').update({ asaas_transfer_id: transfer.id }).eq('id', intent.id));
          if (intent.record_id) {
            await gravar('id da transferência no lançamento',
              admin.from('financial_records').update({ asaas_transfer_id: transfer.id }).eq('id', intent.record_id));
          }
        }
      }

      // Pedido achado pela referência mas ainda sem o id do Asaas: a resposta
      // da criação não chegou (o Asaas demorou ou a função caiu). Amarra agora,
      // para o extrato reconhecer este pagamento e a tela saber que ele saiu.
      if (intent && !intent.asaas_transfer_id) {
        await gravar('id da transferência no pedido',
          admin.from('payment_intents').update({ asaas_transfer_id: transfer.id }).eq('id', intent.id));
        if (intent.record_id) {
          await gravar('id da transferência no lançamento',
            admin.from('financial_records').update({ asaas_transfer_id: transfer.id })
              .eq('id', intent.record_id).is('asaas_transfer_id', null));
        }
      }

      if (intent) {
        const done = event === 'TRANSFER_DONE';
        const dead = ['TRANSFER_FAILED', 'TRANSFER_CANCELLED', 'TRANSFER_BLOCKED'].includes(event || '');

        if (done || dead) {
          await gravar('desfecho do pedido', admin.from('payment_intents').update({
            status: done ? 'DONE' : 'FAILED',
            refuse_reason: dead ? (transfer.failReason || event) : null,
            decided_at: new Date().toISOString(),
          }).eq('id', intent.id));
        }

        if (intent.record_id) {
          if (done) {
            await gravar('baixa do pagamento', admin.from('financial_records').update({
              status: 'Pago',
              // Só a data: o Asaas manda "2026-12-07 09:04:44".
              paymentDate: soData(transfer.effectiveDate) || hojeSP(),
            }).eq('id', intent.record_id));
          } else if (dead) {
            // Dinheiro não saiu: volta a conta para a fila de pagamento.
            await gravar('pagamento que não saiu', admin.from('financial_records').update({
              status: 'Pendente', paymentDate: null, asaas_transfer_id: null,
            }).eq('id', intent.record_id));
          }
        }
      }
    }

    // ---- Contas pagas pelo Asaas (eventos BILL_*) ----
    // Chegam com body.bill (e não body.payment), por isso passavam batido.
    const bill = body?.bill;
    if (bill?.id && ASAAS_TENANT_ID) {
      const status = bill.status === 'PAID' ? 'Pago'
        : ['FAILED', 'CANCELLED', 'REFUNDED'].includes(bill.status) ? null
        : 'Pendente';

      if (status === null) {
        // Pagamento não aconteceu. A linha que o próprio Asaas criou (fb...)
        // some; o lançamento feito no sistema (pago por aqui, ou conciliado
        // com a conta) fica, de volta à fila de pagamento. Antes ele era
        // apagado junto, e a despesa sumia do sistema.
        await gravar('apagar conta que não foi paga', admin.from('financial_records').delete()
          .eq('asaas_bill_id', bill.id).like('id', 'fb%'));
        await gravar('conta de volta à fila', admin.from('financial_records')
          .update({ status: 'Pendente', paymentDate: null, asaas_bill_id: null })
          .eq('asaas_bill_id', bill.id));
        // O pedido deste boleto deixa de valer: a conta pode ser paga de novo.
        await gravar('pedido do boleto', admin.from('payment_intents')
          .update({ status: 'FAILED', refuse_reason: `Boleto ${bill.status}`, decided_at: new Date().toISOString() })
          .eq('asaas_transfer_id', bill.id).eq('method', 'BOLETO').in('status', ['AWAITING_APPROVAL', 'APPROVED']));
      } else {
        const { data: existing } = await admin.from('financial_records')
          .select('id').eq('asaas_bill_id', bill.id).maybeSingle();

        if (existing) {
          // Já classificado pelo usuário: só acompanha status e baixa.
          await gravar('status da conta', admin.from('financial_records')
            .update({ status, paymentDate: bill.paymentDate || null })
            .eq('asaas_bill_id', bill.id));
        } else {
          const who = bill.beneficiaryName || bill.companyName || 'Conta paga pelo Asaas';
          await gravar('conta paga pelo Asaas', admin.from('financial_records').insert({
            id: `fb${bill.id}`,
            tenant_id: ASAAS_TENANT_ID,
            description: bill.description ? `${who} — ${bill.description}` : who,
            amount: -Math.abs(Number(bill.value) || 0),
            type: 'Despesa',
            status,
            dueDate: bill.dueDate || bill.scheduleDate || null,
            competenceDate: bill.dueDate || bill.scheduleDate || null,
            paymentDate: bill.paymentDate || null,
            category: 'A CLASSIFICAR',
            needsValidation: true,
            asaas_bill_id: bill.id,
          }));
        }
      }
    }

    if (falhas.length) console.error(`webhook ${event}: ${falhas.join(' | ')}`);
    if (registro?.id) {
      await admin.from('asaas_webhook_events').update({ processed: falhas.length === 0 }).eq('id', registro.id);
    }

    return new Response(JSON.stringify({ received: true }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: String((e as Error)?.message || e) }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }
});
