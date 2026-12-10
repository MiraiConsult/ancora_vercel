import { describe, expect, it } from 'vitest';
import {
  conferenciaSaldo, ehMovimentoAsaas, haQuanto, movimentosAConciliar, outrosAValidar,
  podeReceberMovimento, sugestoesPara, temRateio,
} from '../conciliacao';
import { Bank, FinancialRecord, TransactionStatus, TransactionType } from '../../types';

const lanc = (over: Partial<FinancialRecord>): FinancialRecord => ({
  id: 'f1', tenant_id: 't', description: 'Lançamento', amount: -100,
  type: TransactionType.EXPENSE, status: TransactionStatus.PENDING, dueDate: '2026-12-01', category: '', ...over,
});

// O caso de 09/12/2026: PIX de R$ 4.768,79 ao Diego, e o REEMBOLSO DIEGO lançado
// com R$ 4.686,51 e rateio em dez rubricas.
const pix = lanc({
  id: 'fxftn_1', asaas_transaction_id: 'ftn_1', amount: -4768.79, status: TransactionStatus.PAID,
  dueDate: '2026-12-09', paymentDate: '2026-12-09', needsValidation: true, description: 'Transação via Pix com chave para DIEGO',
});
const reembolso = lanc({
  id: 'f_reembolso', amount: -4686.51, dueDate: '2026-12-01', description: 'REEMBOLSO DIEGO',
  split_rubrics: [{ rubric_id: 'coa_api', amount: -4000 }, { rubric_id: 'coa_x', amount: -686.51 }],
});

describe('o que é movimento do Asaas', () => {
  it('linha do extrato e conta paga lá são; o resto não', () => {
    expect(ehMovimentoAsaas(pix)).toBe(true);
    expect(ehMovimentoAsaas(lanc({ id: 'fbabc', asaas_bill_id: 'abc' }))).toBe(true);
    expect(ehMovimentoAsaas(reembolso)).toBe(false);
    expect(ehMovimentoAsaas(lanc({ id: 'fxsem' }))).toBe(false);
  });

  it('separa o que vai para a conciliação do resto que espera validação', () => {
    const importado = lanc({ id: 'f_imp', needsValidation: true });
    const lista = [reembolso, pix, importado];
    expect(movimentosAConciliar(lista).map(r => r.id)).toEqual(['fxftn_1']);
    expect(outrosAValidar(lista).map(r => r.id)).toEqual(['f_imp']);
  });

  it('conciliados mais recentes primeiro', () => {
    const antigo = { ...pix, id: 'fxftn_0', asaas_transaction_id: 'ftn_0', paymentDate: '2026-11-10', dueDate: '2026-11-10' };
    expect(movimentosAConciliar([antigo, pix]).map(r => r.id)).toEqual(['fxftn_1', 'fxftn_0']);
  });
});

describe('sugestoesPara — que lançamento a linha paga', () => {
  it('acha o reembolso mesmo com valor diferente, e diz a diferença', () => {
    const [s] = sugestoesPara(pix, [reembolso, pix]);
    expect(s.record.id).toBe('f_reembolso');
    expect(s.motivo).toBe('VALOR_PROXIMO');
    expect(s.diferenca).toBe(-82.28);
    expect(s.dias).toBe(8);
  });

  it('valor igual vem antes de valor próximo, mesmo mais longe na data', () => {
    const igual = lanc({ id: 'f_igual', amount: -4768.79, dueDate: '2026-11-20' });
    expect(sugestoesPara(pix, [reembolso, igual]).map(s => s.record.id)).toEqual(['f_igual', 'f_reembolso']);
  });

  it('entre iguais, o que ainda não foi pago vem primeiro', () => {
    const pago = lanc({ id: 'f_pago', amount: -4768.79, dueDate: '2026-12-09', status: TransactionStatus.PAID });
    const aberto = lanc({ id: 'f_aberto', amount: -4768.79, dueDate: '2026-12-01' });
    expect(sugestoesPara(pix, [pago, aberto]).map(s => s.record.id)).toEqual(['f_aberto', 'f_pago']);
  });

  it('nunca sugere o sentido contrário, outro movimento do Asaas ou cobrança', () => {
    const receita = lanc({ id: 'f_rec', amount: 4768.79, type: TransactionType.INCOME });
    const outraLinha = { ...pix, id: 'fxftn_2', asaas_transaction_id: 'ftn_2' };
    const cobranca = lanc({ id: 'fa_x', amount: -4768.79, asaas_payment_id: 'pay_x' });
    expect(sugestoesPara(pix, [receita, outraLinha, cobranca])).toEqual([]);
  });

  it('valor muito diferente ou data muito longe fica de fora', () => {
    const longe = lanc({ id: 'f_longe', amount: -4768.79, dueDate: '2026-09-01' });
    const metade = lanc({ id: 'f_metade', amount: -2384.4, dueDate: '2026-12-09' });
    expect(sugestoesPara(pix, [longe, metade])).toEqual([]);
  });

  it('respeita o limite', () => {
    const varios = Array.from({ length: 8 }, (_, i) => lanc({ id: `f${i}`, amount: -4768.79, dueDate: '2026-12-09' }));
    expect(sugestoesPara(pix, varios, 3)).toHaveLength(3);
  });
});

describe('regras de apoio', () => {
  it('rateio impede trocar o valor', () => {
    expect(temRateio(reembolso)).toBe(true);
    expect(temRateio(lanc({}))).toBe(false);
  });

  it('lançamento já ligado ao Asaas não recebe outra linha', () => {
    expect(podeReceberMovimento(lanc({ asaas_transfer_id: 't' }))).toBe(false);
    expect(podeReceberMovimento(lanc({ asaas_transaction_id: 'ftn_9' }))).toBe(false);
    expect(podeReceberMovimento(lanc({ id: 'prev:s1:2026-12-01' }))).toBe(false);
    expect(podeReceberMovimento(lanc({}))).toBe(true);
  });

  it('confere o saldo do sistema com o do Asaas, só até hoje', () => {
    const banco: Bank = { id: 'b', tenant_id: 't', name: 'Asaas', agency: '', account: '', initialBalance: 1000, asaas_balance: 900, asaas_balance_at: '2026-12-10T12:00:00Z' };
    const registros = [
      lanc({ id: 'a', bankId: 'b', amount: -100, status: TransactionStatus.PAID, paymentDate: '2026-12-09' }),
      lanc({ id: 'b', bankId: 'b', amount: 500, status: TransactionStatus.PAID, paymentDate: '2026-12-15' }),
      lanc({ id: 'c', bankId: 'b', amount: -50, status: TransactionStatus.PENDING, dueDate: '2026-12-09' }),
    ];
    expect(conferenciaSaldo(registros, banco, '2026-12-10')).toEqual({ sistema: 900, real: 900, diferenca: 0, lidoEm: '2026-12-10T12:00:00Z' });
    expect(conferenciaSaldo(registros, undefined, '2026-12-10')).toBeNull();
  });

  it('haQuanto', () => {
    const agora = Date.parse('2026-12-10T12:00:00Z');
    expect(haQuanto('2026-12-10T11:59:40Z', agora)).toBe('agora');
    expect(haQuanto('2026-12-10T11:57:00Z', agora)).toBe('há 3 min');
    expect(haQuanto('2026-12-10T09:00:00Z', agora)).toBe('há 3 h');
    expect(haQuanto('2026-12-09T12:00:00Z', agora)).toBe('há 1 dia');
    expect(haQuanto(null, agora)).toBe('nunca');
  });
});
