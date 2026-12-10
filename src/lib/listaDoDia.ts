import { FinancialRecord } from '../types';
import { dataDoLancamento } from './dataLancamento';

/**
 * Como a lista de lançamentos é montada.
 *
 * Ordenada por data, ela anda dia a dia: um cabeçalho por dia (com o saldo do
 * fim do dia, que antes se repetia igual em toda linha), e dentro dele primeiro
 * o que entrou, depois o que saiu, e por último as taxas do Asaas numa linha
 * só. Ordenada por outra coluna, não há dia: as linhas seguem a ordem pedida,
 * e só as taxas e (se pedido) as receitas do mesmo produto são juntadas.
 */

export type ItemLista =
  | { kind: 'dia'; dia: string; rows: FinancialRecord[] }
  | { kind: 'row'; r: FinancialRecord }
  | { kind: 'group'; key: string; nome: string; rows: FinancialRecord[]; tarifa: boolean };

export interface OpcoesLista {
  /** Cabeçalho por dia e ordem entradas, saídas, taxas dentro do dia. */
  porDia: boolean;
  /** Junta as receitas do mesmo produto no mesmo dia. */
  agruparReceitas: boolean;
  nomeProduto: (id: string) => string;
}

export const RUBRICA_TARIFAS = 'coa_tarifas_asaas';

/** Taxa cobrada pelo Asaas (notificação, boleto, PIX, cartão...). */
export const ehTarifa = (r: FinancialRecord) => r.rubricId === RUBRICA_TARIFAS && r.amount < 0;

/** "Taxa do Pix da cobrança 123" → "Taxa do Pix". */
export const tipoDaTarifa = (r: FinancialRecord) =>
  (r.description || 'Taxa Asaas').replace(/\s+(da cobrança|- fatura|nr\.).*$/i, '').trim() || 'Taxa Asaas';

/** "Taxa de notificação por WhatsApp" → "Notificação por WhatsApp". */
const rotuloCurto = (tipo: string) => {
  const s = tipo.replace(/^taxas?\s+(de|do|da|dos|das)\s+/i, '').trim() || tipo;
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** As taxas de um grupo somadas por tipo, da maior para a menor. */
export function resumoTarifas(rows: FinancialRecord[]) {
  const porTipo = new Map<string, { tipo: string; n: number; total: number }>();
  for (const r of rows) {
    const tipo = rotuloCurto(tipoDaTarifa(r));
    const t = porTipo.get(tipo) || { tipo, n: 0, total: 0 };
    t.n += 1;
    t.total = Math.round((t.total + (Number(r.amount) || 0)) * 100) / 100;
    porTipo.set(tipo, t);
  }
  return [...porTipo.values()].sort((a, b) => a.total - b.total);
}

const diaDe = (r: FinancialRecord) => dataDoLancamento(r).slice(0, 10);

/** Grupos de um lançamento só não juntam nada: voltam a ser linha comum. */
const desfazerGruposDeUm = (itens: ItemLista[]): ItemLista[] =>
  itens.map(it => (it.kind === 'group' && it.rows.length === 1 ? { kind: 'row', r: it.rows[0] } : it));

/** Itens de um conjunto de lançamentos, cada grupo na posição do primeiro lançamento dele. */
function juntar(rows: FinancialRecord[], o: OpcoesLista, separarPorDia: boolean): ItemLista[] {
  const itens: ItemLista[] = [];
  const grupos = new Map<string, Extract<ItemLista, { kind: 'group' }>>();
  const noGrupo = (key: string, nome: string, r: FinancialRecord, tarifa: boolean) => {
    let g = grupos.get(key);
    if (!g) {
      g = { kind: 'group', key, nome, rows: [], tarifa };
      grupos.set(key, g);
      itens.push(g);
    }
    g.rows.push(r);
  };
  for (const r of rows) {
    const d = separarPorDia ? diaDe(r) : '';
    if (ehTarifa(r)) { noGrupo(`t|${d}`, 'Taxas do Asaas', r, true); continue; }
    if (o.agruparReceitas && r.amount >= 0) {
      const produto = r.product_id || '__sem_produto';
      noGrupo(`p|${produto}|${d}`, produto === '__sem_produto' ? 'Sem produto' : o.nomeProduto(produto), r, false);
      continue;
    }
    itens.push({ kind: 'row', r });
  }
  return desfazerGruposDeUm(itens);
}

export function montarLista(rows: FinancialRecord[], o: OpcoesLista): ItemLista[] {
  if (!o.porDia) return juntar(rows, o, true);

  // Dias na ordem em que aparecem (crescente ou decrescente, como a tela pediu).
  const dias: string[] = [];
  const porDia = new Map<string, FinancialRecord[]>();
  for (const r of rows) {
    const d = diaDe(r);
    if (!porDia.has(d)) { porDia.set(d, []); dias.push(d); }
    porDia.get(d)!.push(r);
  }

  const out: ItemLista[] = [];
  for (const d of dias) {
    const doDia = porDia.get(d)!;
    out.push({ kind: 'dia', dia: d, rows: doDia });
    const entradas = doDia.filter(r => r.amount >= 0);
    const saidas = doDia.filter(r => r.amount < 0 && !ehTarifa(r));
    const tarifas = doDia.filter(ehTarifa);
    out.push(...juntar(entradas, o, false), ...juntar(saidas, o, false), ...juntar(tarifas, o, false));
  }
  return out;
}
