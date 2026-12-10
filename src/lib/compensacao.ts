import { Bank, ChartOfAccount, FinancialRecord, Product } from '../types';
import { podeReceberMovimento } from './conciliacao';

/**
 * Compensação (encontro de contas): parte de um lançamento não passa pelo
 * Asaas porque foi acertada com outro valor. Ex.: a fatura que o Diego pagou
 * custou R$ 8.360,79, a Mirai mandou R$ 4.768,79 de PIX e o resto foi abatido
 * de mensalidades de Kaivaa que ele recebeu. O registro (função
 * registrar_compensacao no banco) divide o lançamento e põe a parte compensada
 * e os recebimentos numa conta com o nome da pessoa, que fecha em zero.
 */

const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const normalizar = (s?: string) => semAcento(s || '').replace(/[^a-z0-9]/g, '');

/** Contas onde a compensação pode ir: todas menos o Asaas. */
export const contasDeCompensacao = (banks: Bank[]) =>
  banks.filter(b => normalizar(b.name) !== 'asaas').sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));

/** A conta cujo nome aparece na descrição ("REEMBOLSO DIEGO" → Diego). */
export function contaSugerida(banks: Bank[], descricao?: string): Bank | undefined {
  const palavras = new Set(semAcento(descricao || '').split(/[^a-z0-9]+/).filter(Boolean));
  return contasDeCompensacao(banks).find(b => {
    const nome = semAcento(b.name).split(/[^a-z0-9]+/).filter(Boolean);
    return nome.length > 0 && nome.every(p => palavras.has(p));
  });
}

/** Rubrica de receita com o nome do produto (Kaivaa → KAIVAA), como faz o sync. */
export function rubricaDoProduto(produto: Product | undefined, contas: ChartOfAccount[]): ChartOfAccount | undefined {
  if (!produto) return undefined;
  const alvo = normalizar(produto.name);
  return contas.find(c => c.classificationCode === '1' && normalizar(c.rubricName) === alvo);
}

/**
 * O que pode entrar como contrapartida: lançamento solto, no sentido
 * contrário (despesa compensada com receita e vice-versa), ainda não pago.
 */
export const contrapartidasPossiveis = (lancamento: FinancialRecord, records: FinancialRecord[]) =>
  records.filter(r => r.id !== lancamento.id && podeReceberMovimento(r)
    && Math.sign(r.amount) === -Math.sign(lancamento.amount) && r.status !== 'Pago');

const centavos = (v: number) => Math.round((Number(v) || 0) * 100);

/**
 * Como a conta da pessoa fica depois: o que já tinha, menos a parte
 * compensada do lançamento, mais as contrapartidas. Zero é o acerto fechado.
 */
export function saldoDepois(saldoAtual: number, lancamento: FinancialRecord, valorCompensado: number, contrapartidas: number) {
  const parte = Math.sign(lancamento.amount) * Math.abs(valorCompensado);
  return (centavos(saldoAtual) + centavos(parte) - Math.sign(lancamento.amount) * centavos(contrapartidas)) / 100;
}
