import { Bank, ChartOfAccount, FinancialRecord, Product, Subscription, TransactionStatus } from '../types';
import { abateDespesa, rubricasDeDespesa } from './abateDespesa';
import { MOVEMENT_SCOPES, SystemOverride, computeMovement, normName, shiftMes } from './clientMovement';
import { dataDoLancamento } from './dataLancamento';
import { isProjected } from './subscriptionProjection';

/**
 * Fechamento do mês: o que vai para os sócios além do DRE (que vem de lib/dre).
 *
 * Caixa: pela data de pagamento, como a Evolução do Caixa, porque é o que
 * fecha com o extrato do banco. Clientes: o mesmo movimento da tela de
 * Clientes. Atrasos: o que estava vencido e não pago no último dia do mês.
 */

export const MESES_PT = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

/** "Novembro de 2026". */
export const nomeDoMes = (mes: string) => {
  const [y, m] = mes.split('-').map(Number);
  return `${MESES_PT[m - 1]} de ${y}`;
};

/** Último dia do mês, 'YYYY-MM-DD'. */
export const ultimoDia = (mes: string) => {
  const [y, m] = mes.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

/** O mês que se fecha por padrão: o anterior ao de hoje. */
export const mesParaFechar = (hoje = new Date()) => shiftMes(hoje.toISOString().slice(0, 7), -1);

/** Data em que o dinheiro entrou ou saiu da conta. */
const dataDeCaixa = (r: FinancialRecord) => String(r.paymentDate || r.dueDate || '').slice(0, 10);

export interface CaixaConta {
  bankId: string;
  nome: string;
  inicial: number;
  entradas: number;
  saidas: number;
  final: number;
}

const centavos = (v: number) => Math.round(v * 100) / 100;

/**
 * Saldo de cada conta no começo e no fim do mês, com o que entrou e saiu.
 * Conta é saldo inicial cadastrado + lançamentos pagos nela; conta sem saldo
 * e sem movimento fica de fora.
 */
export function caixaDoMes(records: FinancialRecord[], banks: Bank[], mes: string): { contas: CaixaConta[]; total: CaixaConta } {
  const inicioMes = `${mes}-01`;
  const fimMes = ultimoDia(mes);
  const contas = banks.map(b => {
    let inicial = Number(b.initialBalance) || 0;
    let entradas = 0;
    let saidas = 0;
    for (const r of records) {
      if (r.bankId !== b.id || r.status !== TransactionStatus.PAID || isProjected(r)) continue;
      const data = dataDeCaixa(r);
      if (!data || data > fimMes) continue;
      const v = Number(r.amount) || 0;
      if (data < inicioMes) inicial += v;
      else if (v >= 0) entradas += v;
      else saidas += v;
    }
    return {
      bankId: b.id, nome: b.name,
      inicial: centavos(inicial), entradas: centavos(entradas), saidas: centavos(saidas),
      final: centavos(inicial + entradas + saidas),
    };
  }).filter(c => c.inicial || c.entradas || c.saidas || c.final)
    .sort((a, b) => b.final - a.final);

  const soma = (k: keyof Omit<CaixaConta, 'bankId' | 'nome'>) => centavos(contas.reduce((a, c) => a + c[k], 0));
  return {
    contas,
    total: { bankId: 'TOTAL', nome: 'Total', inicial: soma('inicial'), entradas: soma('entradas'), saidas: soma('saidas'), final: soma('final') },
  };
}

export interface Atraso {
  record: FinancialRecord;
  vencimento: string;
  /** Dias de atraso no último dia do mês. */
  dias: number;
}

/**
 * Receitas vencidas e não recebidas no último dia do mês. O que foi pago
 * depois conta como atraso daquele mês. Acordo fica de fora: quem deve é o
 * devedor ao cliente do MDT, não à Mirai.
 */
export function atrasadosNoFim(records: FinancialRecord[], products: Product[], mes: string): Atraso[] {
  const fimMes = ultimoDia(mes);
  const acordo = new Set(products.filter(p => normName(p.name) === 'acordo').map(p => p.id));
  const fim = Date.parse(fimMes);
  return records
    .filter(r => {
      if (!(Number(r.amount) > 0) || r.needsValidation || r.non_operating || isProjected(r)) return false;
      if (r.product_id && acordo.has(r.product_id)) return false;
      const venc = String(r.dueDate || '').slice(0, 10);
      if (!venc || venc > fimMes) return false;
      if (r.status !== TransactionStatus.PAID) return true;
      const pago = String(r.paymentDate || '').slice(0, 10);
      return !!pago && pago > fimMes;
    })
    .map(r => {
      const vencimento = String(r.dueDate).slice(0, 10);
      return { record: r, vencimento, dias: Math.round((fim - Date.parse(vencimento)) / 86400000) };
    })
    .sort((a, b) => b.dias - a.dias || (Number(b.record.amount) || 0) - (Number(a.record.amount) || 0));
}

export interface ClientesEscopo {
  key: string;
  nome: string;
  ativos: number;
  ativosAntes: number;
  /** Ids dos clientes (companyId). */
  novos: string[];
  voltaram: string[];
  sairam: string[];
  /** Receita do mês dos produtos do escopo (sem acordo nem repasse). */
  receita: number;
  receitaAntes: number;
}

/**
 * Entradas e saídas de clientes no mês, por sistema, e a receita de cada um.
 * Mesmo critério da tela de Clientes: repasse (mensageria, ads) não mantém o
 * cliente ativo, e os ajustes manuais da lista valem.
 */
export function clientesDoMes(
  records: FinancialRecord[],
  subscriptions: Subscription[],
  products: Product[],
  chartOfAccounts: ChartOfAccount[],
  overrides: SystemOverride[],
  mes: string,
  hoje = new Date(),
): ClientesEscopo[] {
  const despesas = rubricasDeDespesa(chartOfAccounts);
  const semRepasse = records.filter(r => !abateDespesa(r, despesas));
  const atual = hoje.toISOString().slice(0, 7);
  const [ya, ma] = atual.split('-').map(Number);
  const [ym, mm] = mes.split('-').map(Number);
  // Meses até hoje, com um a mais para ter o mês anterior ao fechado.
  const meses = Math.max(2, (ya * 12 + ma) - (ym * 12 + mm) + 2);

  return MOVEMENT_SCOPES.map(scope => {
    const mov = computeMovement(semRepasse, subscriptions, products, scope, overrides, meses);
    const este = mov.find(m => m.mes === mes);
    const antes = mov.find(m => m.mes === shiftMes(mes, -1));
    const ids = scope.produtos
      ? new Set(products.filter(p => scope.produtos!.includes(normName(p.name))).map(p => p.id))
      : new Set(products.filter(p => normName(p.name) !== 'acordo').map(p => p.id));
    return {
      key: scope.key,
      nome: scope.nome,
      ativos: este?.ativos.length || 0,
      ativosAntes: antes?.ativos.length || 0,
      novos: este?.novos || [],
      voltaram: este?.voltaram || [],
      sairam: este?.sairam || [],
      receita: receitaDosProdutos(semRepasse, ids, mes, scope.produtos === null, products),
      receitaAntes: receitaDosProdutos(semRepasse, ids, shiftMes(mes, -1), scope.produtos === null, products),
    };
  });
}

/**
 * Receita do mês (pelo mês do DRE) dos produtos dados, respeitando o rateio.
 * `semProdutoConta`: no Geral, receita sem produto também é da empresa.
 */
function receitaDosProdutos(records: FinancialRecord[], ids: Set<string>, mes: string, semProdutoConta: boolean, products: Product[]) {
  const acordo = new Set(products.filter(p => normName(p.name) === 'acordo').map(p => p.id));
  const conta = (pid?: string | null) => (pid ? ids.has(pid) : semProdutoConta) && !(pid && acordo.has(pid));
  let total = 0;
  for (const r of records) {
    if (!(Number(r.amount) > 0) || r.needsValidation || r.non_operating) continue;
    if (dataDoLancamento(r).slice(0, 7) !== mes) continue;
    if (r.split_revenue?.length) {
      total += r.split_revenue.filter(sp => conta(sp.product_id)).reduce((a, sp) => a + (Number(sp.amount) || 0), 0);
    } else if (conta(r.product_id)) {
      total += Number(r.amount) || 0;
    }
  }
  return centavos(total);
}
