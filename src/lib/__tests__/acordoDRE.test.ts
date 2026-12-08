import { describe, expect, it } from 'vitest';
import { paraDRE, PARTE_MIRAI_ACORDO, RUBRICA_REPASSE_CREDOR } from '../acordoDRE';
import { FinancialRecord, TransactionStatus, TransactionType } from '../../types';

const lanc = (over: Partial<FinancialRecord>): FinancialRecord => ({
  id: 'f1', tenant_id: 't', description: 'Lançamento', amount: 0,
  type: TransactionType.INCOME, status: TransactionStatus.PAID,
  dueDate: '2026-10-10', category: '', ...over,
});

const ACORDO = new Set(['p_acordo']);

describe('paraDRE — acordo entra no DRE só com a parte da Mirai', () => {
  it('a parte da Mirai é 20%', () => {
    expect(PARTE_MIRAI_ACORDO).toBe(0.2);
  });

  it('receita de acordo conta 20% do valor e avisa na descrição', () => {
    const [r] = paraDRE([lanc({ amount: 1000, product_id: 'p_acordo', description: 'Acordo João' })], ACORDO);
    expect(r.amount).toBe(200);
    expect(r.description).toBe('Acordo João (20% Mirai)');
  });

  it('arredonda em centavos', () => {
    const [r] = paraDRE([lanc({ amount: 333.33, product_id: 'p_acordo' })], ACORDO);
    expect(r.amount).toBe(66.67);
  });

  it('receita de outro produto não muda', () => {
    const original = lanc({ amount: 1000, product_id: 'p_kaivaa' });
    expect(paraDRE([original], ACORDO)[0]).toBe(original);
  });

  it('despesa ligada ao produto acordo não é cortada', () => {
    const [r] = paraDRE([lanc({ amount: -500, product_id: 'p_acordo', type: TransactionType.EXPENSE })], ACORDO);
    expect(r.amount).toBe(-500);
  });

  it('o repasse ao credor fica fora do DRE, com ou sem produto acordo cadastrado', () => {
    const repasse = lanc({ id: 'f2', amount: -800, rubricId: RUBRICA_REPASSE_CREDOR });
    const outro = lanc({ id: 'f3', amount: -50, rubricId: 'coa_aluguel' });
    expect(paraDRE([repasse, outro], ACORDO).map(r => r.id)).toEqual(['f3']);
    expect(paraDRE([repasse, outro], new Set()).map(r => r.id)).toEqual(['f3']);
  });

  it('no rateio entre produtos, só a fatia do acordo é cortada', () => {
    const [r] = paraDRE([lanc({
      amount: 1000,
      split_revenue: [{ product_id: 'p_acordo', amount: 500 }, { product_id: 'p_kaivaa', amount: 500 }],
    })], ACORDO);
    expect(r.split_revenue).toEqual([{ product_id: 'p_acordo', amount: 100 }, { product_id: 'p_kaivaa', amount: 500 }]);
    expect(r.amount).toBe(600);
  });

  it('rateio sem acordo não muda, mesmo com product_id de acordo no lançamento', () => {
    const original = lanc({
      amount: 1000, product_id: 'p_acordo',
      split_revenue: [{ product_id: 'p_kaivaa', amount: 1000 }],
    });
    expect(paraDRE([original], ACORDO)[0]).toBe(original);
  });

  it('não altera os lançamentos originais', () => {
    const original = lanc({ amount: 1000, product_id: 'p_acordo' });
    paraDRE([original], ACORDO);
    expect(original.amount).toBe(1000);
  });
});
