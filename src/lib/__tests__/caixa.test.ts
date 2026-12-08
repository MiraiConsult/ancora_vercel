import { describe, expect, it } from 'vitest';
import { abateDespesa, rubricasDeDespesa } from '../abateDespesa';
import { dataDoLancamento } from '../dataLancamento';
import { cycleLabel, cycleStep, monthlyFactor } from '../cycles';
import { ChartOfAccount, FinancialRecord, TransactionStatus, TransactionType } from '../../types';

const conta = (id: string, classificationCode: string): ChartOfAccount => ({
  id, tenant_id: 't', classificationCode, classificationName: '', centerCode: '', centerName: '', rubricCode: '', rubricName: id,
});
const lanc = (over: Partial<FinancialRecord>): FinancialRecord => ({
  id: 'f1', tenant_id: 't', description: '', amount: 0,
  type: TransactionType.INCOME, status: TransactionStatus.PAID, dueDate: '2026-10-10', category: '', ...over,
});

describe('abateDespesa — entrada em rubrica de despesa abate a despesa', () => {
  const despesas = rubricasDeDespesa([conta('coa_receita', '1'), conta('coa_imposto', '3'), conta('coa_msg', '4')]);

  it('rubrica de despesa é tudo que não é da classificação 1', () => {
    expect([...despesas].sort()).toEqual(['coa_imposto', 'coa_msg']);
  });

  it('entrada em rubrica de despesa abate', () => {
    expect(abateDespesa(lanc({ amount: 300, rubricId: 'coa_msg' }), despesas)).toBe(true);
  });

  it('saída, receita de verdade e lançamento sem rubrica não abatem', () => {
    expect(abateDespesa(lanc({ amount: -300, rubricId: 'coa_msg' }), despesas)).toBe(false);
    expect(abateDespesa(lanc({ amount: 300, rubricId: 'coa_receita' }), despesas)).toBe(false);
    expect(abateDespesa(lanc({ amount: 300 }), despesas)).toBe(false);
  });
});

describe('dataDoLancamento — uma data só, sempre no mês do DRE', () => {
  it('vencimento no mesmo mês da data de referência: vale o vencimento', () => {
    expect(dataDoLancamento({ competenceDate: '2026-10-01', dueDate: '2026-10-25' })).toBe('2026-10-25');
  });

  it('vencimento em outro mês: vale a data que define o mês do DRE', () => {
    expect(dataDoLancamento({ competenceDate: '2026-09-30', dueDate: '2026-10-05' })).toBe('2026-09-30');
  });

  it('sem data de referência, vale o vencimento; sem os dois, o pagamento', () => {
    expect(dataDoLancamento({ dueDate: '2026-10-05' })).toBe('2026-10-05');
    expect(dataDoLancamento({ dueDate: '', paymentDate: '2026-10-07' })).toBe('2026-10-07');
  });
});

describe('ciclos de assinatura', () => {
  it('normaliza o valor para um mês', () => {
    expect(monthlyFactor('MONTHLY')).toBe(1);
    expect(monthlyFactor('YEARLY')).toBeCloseTo(1 / 12);
    expect(monthlyFactor('quarterly')).toBeCloseTo(1 / 3);
    expect(monthlyFactor('WEEKLY')).toBeCloseTo(52 / 12);
  });

  it('ciclo vazio ou desconhecido conta como mensal', () => {
    expect(monthlyFactor()).toBe(1);
    expect(monthlyFactor('XYZ')).toBe(1);
    expect(cycleStep('XYZ')).toEqual({ months: 1 });
  });

  it('semanal anda em dias, os demais em meses', () => {
    expect(cycleStep('WEEKLY')).toEqual({ days: 7 });
    expect(cycleStep('YEARLY')).toEqual({ months: 12 });
  });

  it('rótulo em português', () => {
    expect(cycleLabel('SEMIANNUALLY')).toBe('Semestral');
    expect(cycleLabel()).toBe('—');
  });
});
