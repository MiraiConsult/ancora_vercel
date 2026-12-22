import { describe, expect, it } from 'vitest';
import { dataDeCaixa, saldoAntesDe, saldoDaConta } from '../saldo';
import { PROJECTED_PREFIX } from '../subscriptionProjection';
import { FinancialRecord, TransactionStatus, TransactionType } from '../../types';

const conta = { id: 'asaas', initialBalance: 100 };
const lanc = (over: Partial<FinancialRecord>): FinancialRecord => ({
  id: 'f1', tenant_id: 't', description: '', amount: 0, type: TransactionType.INCOME,
  status: TransactionStatus.PAID, dueDate: '2026-12-10', category: '', bankId: 'asaas', ...over,
});

describe('saldoDaConta — a mesma conta em todas as telas', () => {
  const registros = [
    lanc({ id: 'a', amount: 50, paymentDate: '2026-12-20' }),
    lanc({ id: 'b', amount: -30, type: TransactionType.EXPENSE, paymentDate: '2026-12-22' }),
    // Cartão: está "Pago", mas o dinheiro só cai em janeiro.
    lanc({ id: 'c', amount: 1000, paymentDate: '2027-01-15' }),
    lanc({ id: 'd', amount: 70, status: TransactionStatus.PENDING }),
    lanc({ id: 'e', amount: 999, paymentDate: '2026-12-01', bankId: 'outra' }),
    lanc({ id: `${PROJECTED_PREFIX}x`, amount: 500, paymentDate: '2026-12-05' }),
  ];

  it('soma o saldo inicial e o que foi pago na conta até o dia', () => {
    expect(saldoDaConta(registros, conta, '2026-12-22')).toBe(120);
  });

  it('recebimento com data de crédito futura não entra no saldo de hoje', () => {
    expect(saldoDaConta(registros, conta, '2026-12-22')).toBe(120);
    expect(saldoDaConta(registros, conta, '2027-01-15')).toBe(1120);
  });

  it('pendente, outra conta e previsão de assinatura ficam de fora', () => {
    expect(saldoDaConta(registros, conta, '2099-01-01')).toBe(1120);
  });

  it('saldoAntesDe é o saldo no começo do dia', () => {
    expect(saldoAntesDe(registros, conta, '2026-12-22')).toBe(150);
    expect(saldoAntesDe(registros, conta, '2026-12-23')).toBe(120);
  });

  it('sem conta, zero; sem data de pagamento, vale a do lançamento', () => {
    expect(saldoDaConta(registros, undefined)).toBe(0);
    expect(dataDeCaixa({ dueDate: '2026-11-03' })).toBe('2026-11-03');
    expect(dataDeCaixa({ dueDate: '2026-11-03', paymentDate: '2026-11-07 10:00:00' })).toBe('2026-11-07');
  });

  it('fecha em centavos', () => {
    const quebrados = [lanc({ id: 'x', amount: 0.1, paymentDate: '2026-12-01' }), lanc({ id: 'y', amount: 0.2, paymentDate: '2026-12-01' })];
    expect(saldoDaConta(quebrados, { id: 'asaas', initialBalance: 0 }, '2026-12-31')).toBe(0.3);
  });
});
