/**
 * Saldo de uma conta: uma conta só, para todas as telas.
 *
 * Havia seis cálculos espalhados, com quatro regras. A conciliação somava o que
 * foi pago até hoje (e batia com o Asaas); a Evolução do Caixa e a compensação
 * somavam tudo que está "Pago", inclusive recebimento de cartão que só cai na
 * conta daqui a semanas, e mostravam um saldo maior que o real.
 *
 * A regra é a da conciliação: saldo inicial da conta + lançamentos pagos nela
 * cuja data de caixa já chegou. Previsão de assinatura nunca entra.
 */
import { Bank, FinancialRecord, TransactionStatus } from '../types';
import { isProjected } from './subscriptionProjection';
import { hojeISO } from './hoje';

type Lancamento = Pick<FinancialRecord, 'id' | 'bankId' | 'status' | 'amount' | 'paymentDate' | 'dueDate'>;
type Conta = Pick<Bank, 'id' | 'initialBalance'>;

/** O dia em que o lançamento mexe no caixa: o do pagamento (nos antigos sem ele, o do lançamento). */
export const dataDeCaixa = (r: Pick<FinancialRecord, 'paymentDate' | 'dueDate'>): string =>
  String(r.paymentDate || r.dueDate || '').slice(0, 10);

const centavos = (v: number) => Math.round(v * 100) / 100;

const somar = (records: Lancamento[], conta: Conta, entra: (data: string) => boolean) =>
  centavos((Number(conta.initialBalance) || 0) + records
    .filter(r => r.bankId === conta.id && r.status === TransactionStatus.PAID && !isProjected(r) && entra(dataDeCaixa(r)))
    .reduce((a, r) => a + (Number(r.amount) || 0), 0));

/** Saldo da conta no fim do dia `ate` (sem data: hoje). Sem conta, zero. */
export function saldoDaConta(records: Lancamento[], conta: Conta | null | undefined, ate: string = hojeISO()): number {
  if (!conta) return 0;
  return somar(records, conta, data => data <= ate);
}

/** Saldo da conta no começo do dia `data`: tudo que foi pago antes dele. */
export function saldoAntesDe(records: Lancamento[], conta: Conta | null | undefined, data: string): number {
  if (!conta) return 0;
  return somar(records, conta, d => d < data);
}
