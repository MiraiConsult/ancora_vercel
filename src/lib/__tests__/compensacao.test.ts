import { describe, expect, it } from 'vitest';
import { contaSugerida, contasDeCompensacao, contrapartidasPossiveis, rubricaDoProduto, saldoDepois } from '../compensacao';
import { Bank, ChartOfAccount, FinancialRecord, Product, TransactionStatus, TransactionType } from '../../types';

const banco = (id: string, name: string): Bank => ({ id, tenant_id: 't', name, agency: '', account: '', initialBalance: 0 });
const banks = [banco('a', 'Asaas'), banco('d', 'Diego'), banco('m', 'Marcelo'), banco('btg', 'Banco BTG')];
const lanc = (over: Partial<FinancialRecord>): FinancialRecord => ({
  id: 'f1', tenant_id: 't', description: '', amount: -100, type: TransactionType.EXPENSE,
  status: TransactionStatus.PENDING, dueDate: '2026-12-10', category: '', ...over,
});

describe('conta de compensação', () => {
  it('nunca oferece o Asaas', () => {
    expect(contasDeCompensacao(banks).map(b => b.id)).toEqual(['btg', 'd', 'm']);
  });

  it('sugere a conta cujo nome está na descrição', () => {
    expect(contaSugerida(banks, 'REEMBOLSO DIEGO - fatura Itaú')?.id).toBe('d');
    expect(contaSugerida(banks, 'Débito da Mirai com Marcelo')?.id).toBe('m');
    expect(contaSugerida(banks, 'Conta de luz')).toBeUndefined();
  });

  it('nome com mais de uma palavra precisa de todas', () => {
    expect(contaSugerida(banks, 'tarifa do banco')).toBeUndefined();
    expect(contaSugerida(banks, 'transferência banco btg')?.id).toBe('btg');
  });
});

describe('rubricaDoProduto', () => {
  const contas: ChartOfAccount[] = [
    { id: 'r1', tenant_id: 't', classificationCode: '1', classificationName: 'Receitas', centerCode: '', centerName: '', rubricCode: '', rubricName: 'KAIVAA' },
    { id: 'r2', tenant_id: 't', classificationCode: '3', classificationName: 'Despesas', centerCode: '', centerName: '', rubricCode: '', rubricName: 'Kaivaa' },
  ];
  const produto = (name: string): Product => ({ id: 'p', tenant_id: 't', name, price: 0, active: true });

  it('acha a rubrica de receita com o nome do produto', () => {
    expect(rubricaDoProduto(produto('Kaivaa'), contas)?.id).toBe('r1');
    expect(rubricaDoProduto(produto('Hello Growth'), contas)).toBeUndefined();
    expect(rubricaDoProduto(undefined, contas)).toBeUndefined();
  });
});

describe('contrapartidas', () => {
  it('só receita em aberto e solta compensa uma despesa', () => {
    const despesa = lanc({ id: 'fatura', amount: -8360.79 });
    const lista = [
      despesa,
      lanc({ id: 'kaivaa_aberto', amount: 449, type: TransactionType.INCOME }),
      lanc({ id: 'kaivaa_pago', amount: 449, status: TransactionStatus.PAID }),
      lanc({ id: 'cobranca_asaas', amount: 449, asaas_payment_id: 'pay_1' }),
      lanc({ id: 'outra_despesa', amount: -50 }),
    ];
    expect(contrapartidasPossiveis(despesa, lista).map(r => r.id)).toEqual(['kaivaa_aberto']);
  });
});

describe('saldoDepois', () => {
  const fatura = lanc({ amount: -8360.79 });

  it('compensação inteira fecha a conta em zero', () => {
    expect(saldoDepois(0, fatura, 3592, 3592)).toBe(0);
  });

  it('recebimentos de menos: a conta fica devendo para a pessoa', () => {
    expect(saldoDepois(0, fatura, 3592, 3000)).toBe(-592);
  });

  it('parte do saldo que a conta já tinha', () => {
    expect(saldoDepois(100, fatura, 3592, 3592)).toBe(100);
  });
});
