import { describe, expect, it } from 'vitest';
import {
  RUBRICA_ENTRADA, RUBRICA_SAIDA, cobrancasMensageria, custosMensageria,
  itensMensageriaDRE, mesDeConsumo,
} from '../mensageria';
import { PROJECTED_PREFIX } from '../subscriptionProjection';
import { FinancialRecord, TransactionStatus, TransactionType } from '../../types';

const lanc = (over: Partial<FinancialRecord>): FinancialRecord => ({
  id: 'f1', tenant_id: 't', description: 'Mensageria', amount: 0,
  type: TransactionType.INCOME, status: TransactionStatus.PAID,
  dueDate: '2026-10-10', category: '', ...over,
});

describe('mesDeConsumo — a mensageria conta no mês em que foi usada', () => {
  it('sem pista na descrição, vale o mês anterior ao do lançamento', () => {
    expect(mesDeConsumo(lanc({ dueDate: '2026-10-10' }))).toBe('2026-09');
  });

  it('lançamento de janeiro cai em dezembro do ano anterior', () => {
    expect(mesDeConsumo(lanc({ dueDate: '2026-01-15' }))).toBe('2025-12');
  });

  it('mês escrito na descrição manda', () => {
    expect(mesDeConsumo(lanc({ description: 'Mensageria Kaivaa - Setembro/2026', dueDate: '2026-11-05' }))).toBe('2026-09');
    expect(mesDeConsumo(lanc({ description: 'Ads set/26', dueDate: '2026-11-05' }))).toBe('2026-09');
    expect(mesDeConsumo(lanc({ description: 'Mensageria Março/2026', dueDate: '2026-05-05' }))).toBe('2026-03');
  });

  it('a descrição da fatia manda mais que a do lançamento', () => {
    const r = lanc({ description: 'Reembolso cartão Outubro/2026', dueDate: '2026-11-05' });
    expect(mesDeConsumo(r, 'Facebook Agosto/2026')).toBe('2026-08');
  });

  it('"uso de out" no reembolso do cartão aponta o mês da fatura', () => {
    const r = lanc({
      description: 'Reembolso cartão', dueDate: '2026-11-10', amount: -1000,
      split_rubrics: [{ rubric_id: RUBRICA_SAIDA, description: 'Facebook uso de out', amount: -1000 }],
    });
    expect(mesDeConsumo(r)).toBe('2026-10');
  });

  it('"uso de dez" lançado em janeiro é dezembro do ano anterior', () => {
    expect(mesDeConsumo(lanc({ description: 'Facebook uso de dez', dueDate: '2026-01-10' }))).toBe('2025-12');
  });
});

describe('linha MENSAGERIA E ADS do DRE — só o gasto da Mirai aparece', () => {
  const saida = lanc({ id: 's', amount: -1000, rubricId: RUBRICA_SAIDA, type: TransactionType.EXPENSE, dueDate: '2026-10-05' });
  const entrada = lanc({ id: 'e', amount: 300, rubricId: RUBRICA_ENTRADA, dueDate: '2026-10-20' });

  it('entrada e saída caem no mesmo mês de consumo e se abatem', () => {
    const itens = itensMensageriaDRE([saida, entrada]);
    expect(itens.map(i => i.mes)).toEqual(['2026-09', '2026-09']);
    expect(itens.reduce((t, i) => t + i.valor, 0)).toBe(-700);
  });

  it('lançamento de outra rubrica não entra', () => {
    expect(itensMensageriaDRE([lanc({ amount: 500, rubricId: 'coa_kaivaa' })])).toEqual([]);
  });

  it('renovação prevista de assinatura não entra', () => {
    expect(itensMensageriaDRE([{ ...entrada, id: `${PROJECTED_PREFIX}s1:2026-10-20` }])).toEqual([]);
  });

  it('no lançamento com várias rubricas, conta só a fatia da mensageria', () => {
    const cartao = lanc({
      id: 'c', description: 'Reembolso cartão', amount: -1500, type: TransactionType.EXPENSE, dueDate: '2026-11-10',
      split_rubrics: [
        { rubric_id: RUBRICA_SAIDA, description: 'Facebook uso de out', amount: -400 },
        { rubric_id: 'coa_software', description: 'Assinaturas', amount: -1100 },
      ],
    });
    expect(itensMensageriaDRE([cartao])).toEqual([{ record: cartao, mes: '2026-10', valor: -400 }]);
    expect(custosMensageria([cartao])).toEqual([{ record: cartao, mes: '2026-10', valor: 400, descricao: 'Facebook uso de out' }]);
  });

  it('cobranças são só as entradas na rubrica de repasse', () => {
    expect(cobrancasMensageria([saida, entrada])).toEqual([{ record: entrada, mes: '2026-09', valor: 300 }]);
  });

  it('custo sem rateio é a saída inteira, em valor positivo', () => {
    expect(custosMensageria([saida, entrada])).toEqual([{ record: saida, mes: '2026-09', valor: 1000, descricao: 'Mensageria' }]);
  });
});
