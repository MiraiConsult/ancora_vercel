// Regras que rodam no servidor (webhook e sync do Asaas), testadas daqui.
import { describe, expect, it } from 'vitest';
import {
  casarPedidoPixQr, credoresDosRepasses, destinatarioDoExtrato, devolucoesDoExtrato, ehRepasseAoCredor, soData,
} from '../../../supabase/functions/_shared/pagamentos';

describe('soData — a data da baixa nunca leva hora', () => {
  it('corta a hora que o Asaas manda', () => {
    expect(soData('2026-12-07 09:04:44')).toBe('2026-12-07');
    expect(soData('2026-12-07')).toBe('2026-12-07');
    expect(soData(null)).toBe('');
  });
});

describe('casarPedidoPixQr — baixa do PIX copia-e-cola', () => {
  const agora = Date.parse('2026-12-03T18:01:27Z');
  const pedido = (over: Record<string, unknown>) => ({
    id: 'pi_1', value: 220.15, created_at: '2026-12-03T18:01:24Z', record_description: 'AGILIZE CONTABILIDADE (4/4)', ...over,
  });

  it('casa pelo valor e pela descrição, que o Asaas devolve sem a barra', () => {
    const p = pedido({});
    expect(casarPedidoPixQr([p], { value: 220.15, description: 'AGILIZE CONTABILIDADE (44)' }, agora, false)).toBe(p);
  });

  it('a baixa que chega dias depois ainda casa pela descrição', () => {
    const p = pedido({});
    const quatroDiasDepois = Date.parse('2026-12-07T10:15:04Z');
    expect(casarPedidoPixQr([p], { value: 220.15, description: 'AGILIZE CONTABILIDADE (44)' }, quatroDiasDepois, false)).toBe(p);
  });

  it('valor diferente nunca casa, mesmo com a mesma descrição', () => {
    expect(casarPedidoPixQr([pedido({})], { value: 220.16, description: 'AGILIZE CONTABILIDADE (44)' }, agora, true)).toBeNull();
  });

  it('no aviso de criação, vale o pedido de mesmo valor feito há poucos minutos', () => {
    const p = pedido({ record_description: 'Conta de luz' });
    expect(casarPedidoPixQr([p], { value: 220.15, description: 'Pagamento' }, agora, true)).toBe(p);
  });

  it('fora do aviso de criação, descrição diferente não casa só pelo valor', () => {
    const p = pedido({ record_description: 'Conta de luz' });
    expect(casarPedidoPixQr([p], { value: 220.15, description: 'Pagamento' }, agora, false)).toBeNull();
  });

  it('pedido antigo de mesmo valor não é pego pelo aviso de criação de outro', () => {
    const antigo = pedido({ created_at: '2026-12-01T10:00:00Z', record_description: 'Conta de luz' });
    expect(casarPedidoPixQr([antigo], { value: 220.15, description: 'Pagamento' }, agora, true)).toBeNull();
  });

  it('entre dois pedidos iguais, fica com o mais novo', () => {
    const velho = pedido({ id: 'pi_velho', created_at: '2026-11-03T18:00:00Z' });
    const novo = pedido({ id: 'pi_novo' });
    expect(casarPedidoPixQr([velho, novo], { value: 220.15, description: 'AGILIZE CONTABILIDADE (44)' }, agora, false)?.id).toBe('pi_novo');
  });

  it('transferência sem valor não casa com nada', () => {
    expect(casarPedidoPixQr([pedido({})], { description: 'AGILIZE CONTABILIDADE (44)' }, agora, true)).toBeNull();
  });
});

describe('devolucoesDoExtrato — PIX debitado e devolvido', () => {
  // O caso real de 04/12/2026: três salários de R$ 2.000 no mesmo dia, um
  // rejeitado depois de sair e refeito três dias depois.
  const falhou = new Set(['t_caio_falhou']);
  const extrato = [
    { id: 'l1', value: -2000, date: '2026-12-04', type: 'TRANSFER', description: 'Transferência', transferId: 't_giulia' },
    { id: 'l2', value: -2000, date: '2026-12-04', type: 'TRANSFER', description: 'Transferência', transferId: 't_alex' },
    { id: 'l3', value: -2000, date: '2026-12-04', type: 'TRANSFER', description: 'Transferência', transferId: 't_caio_falhou' },
    { id: 'l4', value: 2000, date: '2026-12-04', type: 'PIX_TRANSACTION_DEBIT_REFUND', description: 'Estorno de transação via Pix' },
    { id: 'l5', value: -2000, date: '2026-12-07', type: 'TRANSFER', description: 'Transferência', transferId: 't_caio_refeito' },
  ];

  it('marca só o débito da transferência que falhou e o estorno dele', () => {
    const d = devolucoesDoExtrato(extrato, falhou);
    expect([...d.entries()]).toEqual([['l3', 'DEBITO'], ['l4', 'ESTORNO']]);
  });

  it('as duas linhas se anulam: o saldo não muda', () => {
    const d = devolucoesDoExtrato(extrato, falhou);
    const soma = extrato.filter(t => d.has(t.id)).reduce((a, t) => a + t.value, 0);
    expect(soma).toBe(0);
  });

  it('sem transferência que falhou, estorno nenhum é tratado como devolução', () => {
    expect(devolucoesDoExtrato(extrato, new Set()).size).toBe(0);
  });

  it('estorno de outro valor ou muito depois fica para classificar na mão', () => {
    const outros = [
      extrato[2],
      { id: 'e1', value: 1500, date: '2026-12-04', description: 'Estorno de transação via Pix' },
      { id: 'e2', value: 2000, date: '2026-12-10', description: 'Estorno de transação via Pix' },
    ];
    expect([...devolucoesDoExtrato(outros, falhou).keys()]).toEqual(['l3']);
  });

  it('um estorno só cobre um débito', () => {
    const dois = [
      extrato[2],
      { id: 'e1', value: 2000, date: '2026-12-04', description: 'Estorno de transação via Pix' },
      { id: 'e2', value: 2000, date: '2026-12-05', description: 'Estorno de transação via Pix' },
    ];
    expect([...devolucoesDoExtrato(dois, falhou).entries()]).toEqual([['l3', 'DEBITO'], ['e1', 'ESTORNO']]);
  });

  it('recebimento de cobrança com a palavra estorno não é devolução', () => {
    const comCobranca = [extrato[2], { id: 'c1', value: 2000, date: '2026-12-04', description: 'Estorno', paymentId: 'pay_1' }];
    expect([...devolucoesDoExtrato(comCobranca, falhou).keys()]).toEqual(['l3']);
  });

  it('taxa da transferência que falhou continua sendo taxa', () => {
    const comTaxa = [extrato[2], { id: 'f1', value: -3.49, date: '2026-12-04', type: 'TRANSFER_FEE', transferId: 't_caio_falhou' }];
    expect([...devolucoesDoExtrato(comTaxa, falhou).keys()]).toEqual(['l3']);
  });
});

describe('repasse ao credor — PIX para quem já recebeu repasse entra classificado', () => {
  const credores = credoresDosRepasses([
    'Transação via Pix com chave para LUNICA ODONTOLOGIA LTDA',
    'Transação via Pix com chave para Bruno paes wanderley',
    'Repasse lançado à mão',
  ]);

  it('tira o destinatário da descrição do extrato', () => {
    expect(destinatarioDoExtrato('Transação via Pix com chave para LEONARDO B. LOPES CLINICA ODONTOLOGICA ME'))
      .toBe('leonardoblopesclinicaodontologicame');
    expect(destinatarioDoExtrato('Débito automático da fatura do Cartão Asaas')).toBe('');
    expect(destinatarioDoExtrato(null)).toBe('');
  });

  it('credor conhecido: é repasse, sem ligar para maiúsculas e pontuação', () => {
    expect(ehRepasseAoCredor({ value: -277.15, description: 'Transação via Pix com chave para LUNICA ODONTOLOGIA LTDA' }, credores)).toBe(true);
    expect(ehRepasseAoCredor({ value: '-373.43', description: 'Transação via Pix com chave para BRUNO PAES WANDERLEY' }, credores)).toBe(true);
  });

  it('credor novo, entrada ou fatura do cartão: fica a classificar', () => {
    expect(ehRepasseAoCredor({ value: -100, description: 'Transação via Pix com chave para CLINICA NOVA LTDA' }, credores)).toBe(false);
    expect(ehRepasseAoCredor({ value: 277.15, description: 'Transação via Pix com chave para LUNICA ODONTOLOGIA LTDA' }, credores)).toBe(false);
    expect(ehRepasseAoCredor({ value: -765.88, description: 'Débito automático da fatura do Cartão Asaas' }, credores)).toBe(false);
  });

  it('sem nenhum repasse classificado, nada é repasse', () => {
    expect(ehRepasseAoCredor({ value: -10, description: 'Transação via Pix com chave para LUNICA ODONTOLOGIA LTDA' }, new Set())).toBe(false);
  });
});
