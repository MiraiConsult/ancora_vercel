import { describe, expect, it } from 'vitest';
import { montarDRE, NoDRE } from '../dre';
import { atrasadosNoFim, caixaDoMes, clientesDoMes, mesParaFechar, nomeDoMes, ultimoDia } from '../fechamento';
import { Bank, ChartOfAccount, FinancialRecord, Product, TransactionStatus, TransactionType } from '../../types';

const conta = (id: string, classificationCode: string, classificationName: string, centerCode: string, rubricCode: string): ChartOfAccount => ({
  id, tenant_id: 't', classificationCode, classificationName, centerCode, centerName: `Centro ${centerCode}`, rubricCode, rubricName: id,
});
const plano: ChartOfAccount[] = [
  conta('coa_receita', '1', 'RECEITA', '1.1', '1.1.1'),
  conta('coa_salario', '3', 'CUSTO FIXO', '3.1', '3.1.1'),
  conta('coa_repasse_credor', '3', 'CUSTO VARIÁVEL', '3.9', '3.9.1'),
];
const produto = (id: string, name: string): Product => ({ id, tenant_id: 't', name, active: true } as Product);
const produtos = [produto('p_hg', 'Hello Growth'), produto('p_kv', 'Kaivaa'), produto('p_acordo', 'Acordo')];

let seq = 0;
const lanc = (over: Partial<FinancialRecord>): FinancialRecord => ({
  id: `f${++seq}`, tenant_id: 't', description: '', amount: 0,
  type: (over.amount || 0) >= 0 ? TransactionType.INCOME : TransactionType.EXPENSE,
  status: TransactionStatus.PAID, dueDate: '2026-11-10', category: '', ...over,
});

const linha = (dre: ReturnType<typeof montarDRE>, nome: string): NoDRE | undefined => {
  const busca = (nos: NoDRE[]): NoDRE | undefined => {
    for (const n of nos) {
      if (n.name === nome) return n;
      const f = n.children && busca(n.children);
      if (f) return f;
    }
  };
  return busca(dre.hierarchy);
};

describe('montarDRE — a conta do DRE Gerencial e do Fechamento', () => {
  const records = [
    lanc({ amount: 1000, product_id: 'p_hg', companyId: 'c1' }),
    lanc({ amount: 500, product_id: 'p_acordo', companyId: 'c2' }),
    lanc({ amount: -300, rubricId: 'coa_salario' }),
    lanc({ amount: -400, rubricId: 'coa_repasse_credor' }),
    // Pix devolvido pelo banco: as duas pontas ficam fora do resultado.
    lanc({ amount: -2000, rubricId: 'coa_salario', non_operating: true }),
    lanc({ amount: 2000, non_operating: true }),
    lanc({ amount: 700, product_id: 'p_kv', dueDate: '2026-10-10' }),
  ];
  const dre = montarDRE({
    records, chartOfAccounts: plano, products: produtos, revenueTypes: [], itensMensageria: [],
    primaryKeys: ['2026-11'], compareKeys: ['2026-10'],
  });

  it('receita abre por produto, e o acordo entra só com os 20% da Mirai', () => {
    expect(linha(dre, 'Hello Growth')!.values['2026-11']).toBe(1000);
    expect(linha(dre, 'Acordo')!.values['2026-11']).toBe(100);
    expect(linha(dre, 'Kaivaa')!.prevValues['2026-10']).toBe(700);
  });

  it('não operacional fica fora da receita e da despesa', () => {
    expect(linha(dre, 'Sem produto')!.values['2026-11']).toBe(0);
    expect(linha(dre, 'coa_salario')!.values['2026-11']).toBe(-300);
  });

  it('repasse ao credor não vira linha nem despesa', () => {
    expect(linha(dre, 'coa_repasse_credor')).toBeUndefined();
  });

  it('resultado = receita − despesas, no mês e no comparativo', () => {
    expect(dre.netResult['2026-11']).toBe(1000 + 100 - 300);
    expect(dre.prevNetResult['2026-10']).toBe(700);
  });
});

describe('caixaDoMes — saldo de cada conta pela data de pagamento', () => {
  const banks: Bank[] = [
    { id: 'b1', tenant_id: 't', name: 'Asaas', agency: '', account: '', initialBalance: 1000 },
    { id: 'b2', tenant_id: 't', name: 'Vazia', agency: '', account: '', initialBalance: 0 },
  ];
  const records = [
    lanc({ bankId: 'b1', amount: 200, paymentDate: '2026-10-20' }),
    lanc({ bankId: 'b1', amount: 500, paymentDate: '2026-11-05' }),
    lanc({ bankId: 'b1', amount: -150, paymentDate: '2026-11-30' }),
    lanc({ bankId: 'b1', amount: -999, paymentDate: '2026-12-01' }),
    lanc({ bankId: 'b1', amount: 50, status: TransactionStatus.PENDING, dueDate: '2026-11-10' }),
    // Vence em outubro, pago em novembro: é caixa de novembro.
    lanc({ bankId: 'b1', amount: 80, dueDate: '2026-10-28', paymentDate: '2026-11-02' }),
    // Lançamento ainda a classificar também é dinheiro na conta.
    lanc({ bankId: 'b1', amount: -20, paymentDate: '2026-11-15', needsValidation: true }),
  ];
  const { contas, total } = caixaDoMes(records, banks, '2026-11');

  it('saldo inicial, entradas, saídas e final', () => {
    expect(contas).toHaveLength(1);
    expect(contas[0]).toMatchObject({ nome: 'Asaas', inicial: 1200, entradas: 580, saidas: -170, final: 1610 });
  });

  it('total soma as contas', () => {
    expect(total.final).toBe(1610);
  });
});

describe('atrasadosNoFim — vencido e não recebido no último dia do mês', () => {
  const records = [
    lanc({ amount: 100, status: TransactionStatus.OVERDUE, dueDate: '2026-11-05', companyId: 'c1' }),
    lanc({ amount: 200, status: TransactionStatus.PAID, dueDate: '2026-11-10', paymentDate: '2026-12-03', companyId: 'c2' }),
    lanc({ amount: 300, status: TransactionStatus.PAID, dueDate: '2026-11-10', paymentDate: '2026-11-12' }),
    lanc({ amount: 400, status: TransactionStatus.PENDING, dueDate: '2026-12-05' }),
    lanc({ amount: 500, status: TransactionStatus.OVERDUE, dueDate: '2026-11-01', product_id: 'p_acordo' }),
    lanc({ amount: -50, status: TransactionStatus.PENDING, dueDate: '2026-11-01' }),
  ];
  const atrasos = atrasadosNoFim(records, produtos, '2026-11');

  it('pega o atrasado e o pago só depois do mês; deixa de fora acordo, despesa e o que vence depois', () => {
    expect(atrasos.map(a => a.record.amount)).toEqual([100, 200]);
  });

  it('conta os dias de atraso até o último dia do mês', () => {
    expect(atrasos[0].dias).toBe(25);
  });
});

describe('clientesDoMes — entrada e saída por sistema', () => {
  const records = [
    lanc({ amount: 100, product_id: 'p_hg', companyId: 'c1', competenceDate: '2026-10-05', dueDate: '2026-10-05' }),
    lanc({ amount: 100, product_id: 'p_hg', companyId: 'c1', competenceDate: '2026-11-05', dueDate: '2026-11-05' }),
    lanc({ amount: 100, product_id: 'p_hg', companyId: 'c2', competenceDate: '2026-10-05', dueDate: '2026-10-05' }),
    lanc({ amount: 250, product_id: 'p_kv', companyId: 'c3', competenceDate: '2026-11-05', dueDate: '2026-11-05' }),
    lanc({ amount: 900, product_id: 'p_acordo', companyId: 'c4', competenceDate: '2026-11-05', dueDate: '2026-11-05' }),
  ];
  const escopos = clientesDoMes(records, [], produtos, plano, [], '2026-11', new Date('2026-12-22T12:00:00Z'));
  const de = (k: string) => escopos.find(e => e.key === k)!;

  it('Hello Growth: um ficou, um saiu', () => {
    expect(de('HG')).toMatchObject({ ativos: 1, ativosAntes: 2, novos: [], sairam: ['c2'], receita: 100, receitaAntes: 200 });
  });

  it('Kaivaa: entrou um cliente novo', () => {
    expect(de('KAIVAA')).toMatchObject({ ativos: 1, novos: ['c3'], receita: 250 });
  });

  it('Geral não conta acordo como cliente nem como receita', () => {
    expect(de('GERAL').ativos).toBe(2);
    expect(de('GERAL').receita).toBe(350);
  });
});

describe('datas do fechamento', () => {
  it('fecha o mês anterior ao de hoje, inclusive na virada do ano', () => {
    expect(mesParaFechar(new Date('2026-12-22T12:00:00Z'))).toBe('2026-11');
    expect(mesParaFechar(new Date('2027-01-05T12:00:00Z'))).toBe('2026-12');
  });

  it('último dia e nome do mês', () => {
    expect(ultimoDia('2026-02')).toBe('2026-02-28');
    expect(ultimoDia('2026-11')).toBe('2026-11-30');
    expect(nomeDoMes('2026-11')).toBe('Novembro de 2026');
  });
});
