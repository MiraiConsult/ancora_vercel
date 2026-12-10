import { Bank, FinancialRecord, TransactionStatus } from '../types';
import { dataDoLancamento } from './dataLancamento';
import { isProjected } from './subscriptionProjection';

/**
 * Conciliação do extrato do Asaas.
 *
 * O sync liga sozinho a linha do extrato ao lançamento de mesmo valor, até 5
 * dias de diferença. O que sobra chega "a classificar": PIX enviado ou
 * recebido por fora do sistema, conta paga direto no Asaas, valor que veio
 * com juros. Aqui fica o que a tela precisa para fechar esse resto na mão.
 */

const dia = (r: Pick<FinancialRecord, 'paymentDate' | 'dueDate' | 'competenceDate'>) =>
  (r.paymentDate || dataDoLancamento(r) || '').slice(0, 10);

const diasEntre = (a: string, b: string) =>
  Math.round(Math.abs(Date.parse(a.slice(0, 10)) - Date.parse(b.slice(0, 10))) / 86400000);

const centavos = (v: number) => Math.round((Number(v) || 0) * 100);

/** Linha que veio do Asaas sem lançamento: extrato (fx...) ou conta paga lá (fb...). */
export const ehMovimentoAsaas = (r: FinancialRecord) =>
  (r.id.startsWith('fx') && !!r.asaas_transaction_id) || (r.id.startsWith('fb') && !!r.asaas_bill_id);

/** O que espera conciliação ou classificação, do mais recente para o mais antigo. */
export const movimentosAConciliar = (records: FinancialRecord[]) =>
  records
    .filter(r => r.needsValidation && ehMovimentoAsaas(r))
    .sort((a, b) => dia(b).localeCompare(dia(a)));

/** Pendentes de validação que não vieram do Asaas (importação, lançamento gerado). */
export const outrosAValidar = (records: FinancialRecord[]) =>
  records.filter(r => r.needsValidation && !ehMovimentoAsaas(r) && !isProjected(r));

/** Lançamento que pode receber uma linha do Asaas: feito no sistema e ainda solto. */
export const podeReceberMovimento = (r: FinancialRecord) =>
  !isProjected(r) && !ehMovimentoAsaas(r) && !r.id.startsWith('fx') && !r.id.startsWith('fb')
  && !r.asaas_payment_id && !r.asaas_transfer_id && !r.asaas_bill_id && !r.asaas_transaction_id
  && !!r.amount;

export interface Sugestao {
  record: FinancialRecord;
  /** Diferença em reais entre o banco e o lançamento (banco − lançamento). */
  diferenca: number;
  dias: number;
  motivo: 'VALOR_IGUAL' | 'VALOR_PROXIMO';
}

/**
 * Lançamentos que provavelmente correspondem à linha: mesmo sentido (entrada
 * com receita, saída com despesa), valor igual ou até 25% de diferença, e data
 * até 45 dias de distância. Valor igual vem primeiro; depois o que ainda não
 * foi pago; depois a data mais perto.
 */
export function sugestoesPara(linha: FinancialRecord, records: FinancialRecord[], limite = 5): Sugestao[] {
  const alvo = centavos(linha.amount);
  if (!alvo) return [];
  const data = dia(linha);
  return records
    .filter(r => r.id !== linha.id && podeReceberMovimento(r) && Math.sign(r.amount) === Math.sign(linha.amount))
    .map(r => {
      const diferencaCent = alvo - centavos(r.amount);
      const dias = diasEntre(dataDoLancamento(r), data);
      const proporcao = Math.abs(diferencaCent) / Math.abs(alvo);
      return { record: r, diferenca: diferencaCent / 100, dias, proporcao };
    })
    .filter(s => s.dias <= 45 && (s.diferenca === 0 || s.proporcao <= 0.25))
    .sort((a, b) => {
      const igualA = a.diferenca === 0 ? 0 : 1;
      const igualB = b.diferenca === 0 ? 0 : 1;
      if (igualA !== igualB) return igualA - igualB;
      const pagoA = a.record.status === TransactionStatus.PAID ? 1 : 0;
      const pagoB = b.record.status === TransactionStatus.PAID ? 1 : 0;
      if (pagoA !== pagoB) return pagoA - pagoB;
      if (igualA === 1 && a.proporcao !== b.proporcao) return a.proporcao - b.proporcao;
      return a.dias - b.dias;
    })
    .slice(0, limite)
    .map(({ record, diferenca, dias }) => ({
      record, diferenca, dias, motivo: diferenca === 0 ? 'VALOR_IGUAL' as const : 'VALOR_PROXIMO' as const,
    }));
}

/** Rateio impede trocar o valor do lançamento: a soma das fatias deixaria de bater. */
export const temRateio = (r: FinancialRecord) =>
  (r.split_rubrics?.length || 0) > 0 || (r.split_revenue?.length || 0) > 0;

/** A conta Asaas, a única em uso. */
export const contaAsaas = (banks: Bank[]) =>
  banks.find(b => (b.name || '').trim().toLowerCase() === 'asaas');

/**
 * Saldo da conta Asaas no sistema até hoje (saldo inicial mais o que já foi
 * pago nela) comparado com o saldo real lido do Asaas.
 */
export function conferenciaSaldo(records: FinancialRecord[], banco: Bank | undefined, hoje: string) {
  if (!banco) return null;
  const sistema = (Number(banco.initialBalance) || 0) + records
    .filter(r => r.bankId === banco.id && r.status === TransactionStatus.PAID && !isProjected(r))
    .filter(r => (r.paymentDate || r.dueDate || '').slice(0, 10) <= hoje)
    .reduce((a, r) => a + (Number(r.amount) || 0), 0);
  const real = banco.asaas_balance;
  const diferenca = real === null || real === undefined ? null : Math.round((sistema - Number(real)) * 100) / 100;
  return { sistema: Math.round(sistema * 100) / 100, real: real ?? null, diferenca, lidoEm: banco.asaas_balance_at || null };
}

/** "agora", "há 3 min", "há 2 h", "há 3 dias". */
export function haQuanto(iso: string | null | undefined, agora = Date.now()): string {
  if (!iso) return 'nunca';
  const min = Math.floor((agora - Date.parse(iso)) / 60000);
  if (!Number.isFinite(min)) return 'nunca';
  if (min < 1) return 'agora';
  if (min < 60) return `há ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `há ${h} h`;
  const d = Math.floor(h / 24);
  return `há ${d} dia${d === 1 ? '' : 's'}`;
}
