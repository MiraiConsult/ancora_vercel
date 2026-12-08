import { describe, expect, it } from 'vitest';
import { PROJECTED_PREFIX, isProjected, projectSubscriptions, shiftMonthKey } from '../subscriptionProjection';
import { FinancialRecord, Subscription, TransactionStatus, TransactionType } from '../../types';

const sub = (over: Partial<Subscription>): Subscription => ({
  id: 's1', tenant_id: 't', asaas_id: 'sub_1', client_id: 'c1', product_id: 'p1',
  description: 'Mensalidade', value: 100, cycle: 'MONTHLY', next_due_date: '2026-01-10', status: 'ACTIVE', ...over,
});
const cobranca = (dueDate: string, subId = 'sub_1'): FinancialRecord => ({
  id: `fa_${dueDate}`, tenant_id: 't', description: 'Cobrança', amount: 100,
  type: TransactionType.INCOME, status: TransactionStatus.PENDING, dueDate, category: '', asaas_subscription_id: subId,
});
const janela = { fromMonth: '2026-01', toMonth: '2026-04' };
const datas = (rs: FinancialRecord[]) => rs.map(r => r.dueDate);

describe('shiftMonthKey', () => {
  it('vira o ano para frente e para trás', () => {
    expect(shiftMonthKey('2026-12', 1)).toBe('2027-01');
    expect(shiftMonthKey('2026-01', -1)).toBe('2025-12');
    expect(shiftMonthKey('2026-03', 10)).toBe('2027-01');
  });
});

describe('projectSubscriptions — renovações que o Asaas ainda não emitiu', () => {
  it('projeta uma renovação por mês dentro da janela', () => {
    const out = projectSubscriptions([sub({})], [], janela);
    expect(datas(out)).toEqual(['2026-01-10', '2026-02-10', '2026-03-10', '2026-04-10']);
    expect(out.every(isProjected)).toBe(true);
    expect(out[0].id).toBe(`${PROJECTED_PREFIX}s1:2026-01-10`);
    expect(out[0].amount).toBe(100);
  });

  it('mês que já tem cobrança emitida não é projetado de novo', () => {
    const out = projectSubscriptions([sub({})], [cobranca('2026-02-10')], janela);
    expect(datas(out)).toEqual(['2026-01-10', '2026-03-10', '2026-04-10']);
  });

  it('cobrança de outra assinatura não esconde a renovação', () => {
    const out = projectSubscriptions([sub({})], [cobranca('2026-02-10', 'sub_outra')], janela);
    expect(out).toHaveLength(4);
  });

  it('assinatura inativa ou sem valor não rende', () => {
    expect(projectSubscriptions([sub({ status: 'INACTIVE' })], [], janela)).toEqual([]);
    expect(projectSubscriptions([sub({ value: 0 })], [], janela)).toEqual([]);
  });

  it('para na data final da assinatura', () => {
    const out = projectSubscriptions([sub({ end_date: '2026-02-28' })], [], janela);
    expect(datas(out)).toEqual(['2026-01-10', '2026-02-10']);
  });

  it('assinatura de 3 parcelas com 1 já emitida rende só mais 2', () => {
    const out = projectSubscriptions([sub({ max_payments: 3, next_due_date: '2026-02-10' })], [cobranca('2026-01-10')], janela);
    expect(datas(out)).toEqual(['2026-02-10', '2026-03-10']);
  });

  it('nunca projeta antes do primeiro mês pedido', () => {
    const out = projectSubscriptions([sub({ next_due_date: '2025-11-10' })], [], janela);
    expect(datas(out)[0]).toBe('2026-01-10');
  });

  it('assinatura anual aparece uma vez no ano', () => {
    const out = projectSubscriptions([sub({ cycle: 'YEARLY' })], [], { fromMonth: '2026-01', toMonth: '2026-12' });
    expect(datas(out)).toEqual(['2026-01-10']);
  });

  it('dia 31 cai no último dia do mês mais curto', () => {
    const out = projectSubscriptions([sub({ next_due_date: '2026-01-31' })], [], { fromMonth: '2026-01', toMonth: '2026-02' });
    expect(datas(out)).toEqual(['2026-01-31', '2026-02-28']);
  });

  it('o rateio em % da assinatura vira R$ na renovação', () => {
    const [r] = projectSubscriptions([sub({ value: 200, split_products: [{ product_id: 'a', pct: 75 }, { product_id: 'b', pct: 25 }] })], [], { fromMonth: '2026-01', toMonth: '2026-01' });
    expect(r.split_revenue).toEqual([{ product_id: 'a', amount: 150 }, { product_id: 'b', amount: 50 }]);
  });
});
