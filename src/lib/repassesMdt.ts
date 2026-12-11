/**
 * Repasses do MDT aos credores, vindos do Kaivaa (função kaivaa-repasses).
 *
 * Tipos de cada linha, por credor e mês:
 *  - previsto:    parcela a vencer; o repasse sai quando o devedor pagar.
 *  - atrasado:    parcela vencida e não paga; ainda não gera repasse.
 *  - a_repassar:  o devedor pagou e o PIX ao credor ainda não foi criado.
 *  - em_transito: PIX enviado, o Asaas ainda não concluiu.
 *  - repassado:   PIX concluído.
 *  - falhou:      PIX recusado; precisa de ação.
 */

export type TipoRepasse = 'previsto' | 'atrasado' | 'a_repassar' | 'em_transito' | 'repassado' | 'falhou';

export interface LinhaRepasse {
  credor_id: number | null;
  credor: string;
  mes: string; // AAAA-MM
  tipo: TipoRepasse;
  valor_cents: number;
  qtd: number;
}

export interface TransferenciaRepasse {
  transfer_id: string;
  valor_cents: number;
  status: string;
  credor: string;
  em: string;
}

export interface RepassesKaivaa {
  gerado_em: string;
  linhas: LinhaRepasse[];
  transferencias: TransferenciaRepasse[];
}

export const TIPOS: TipoRepasse[] = ['previsto', 'atrasado', 'a_repassar', 'em_transito', 'repassado', 'falhou'];

export type Totais = Record<TipoRepasse, { valor: number; qtd: number }>;
const vazio = (): Totais =>
  Object.fromEntries(TIPOS.map(t => [t, { valor: 0, qtd: 0 }])) as Totais;

const reais = (cents: number) => Math.round(cents) / 100;

/** Soma por tipo, das linhas que passam no filtro. */
export function totaisPorTipo(linhas: LinhaRepasse[], filtro: (l: LinhaRepasse) => boolean = () => true): Totais {
  const t = vazio();
  for (const l of linhas) {
    if (!filtro(l) || !t[l.tipo]) continue;
    t[l.tipo].valor += reais(l.valor_cents);
    t[l.tipo].qtd += l.qtd;
  }
  return t;
}

export interface CredorResumo {
  credor: string;
  totais: Totais;
  /** O que o credor tem a receber da Mirai: pago e não repassado, mais PIX em trânsito. */
  aReceber: number;
}

/** Um resumo por credor, com quem tem mais a repassar primeiro. */
export function porCredor(linhas: LinhaRepasse[]): CredorResumo[] {
  const nomes = [...new Set(linhas.map(l => l.credor))];
  return nomes
    .map(credor => {
      const totais = totaisPorTipo(linhas, l => l.credor === credor);
      return { credor, totais, aReceber: totais.a_repassar.valor + totais.falhou.valor };
    })
    .sort((a, b) => b.aReceber - a.aReceber || b.totais.previsto.valor - a.totais.previsto.valor || a.credor.localeCompare(b.credor));
}

/** Repasse previsto por mês (a vencer), para a agenda dos próximos meses. */
export function previstoPorMes(linhas: LinhaRepasse[]): { mes: string; valor: number; qtd: number }[] {
  const m = new Map<string, { valor: number; qtd: number }>();
  for (const l of linhas) {
    if (l.tipo !== 'previsto') continue;
    const x = m.get(l.mes) || { valor: 0, qtd: 0 };
    x.valor += reais(l.valor_cents);
    x.qtd += l.qtd;
    m.set(l.mes, x);
  }
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([mes, v]) => ({ mes, ...v }));
}

/**
 * PIX que o Kaivaa diz ter disparado e que não aparecem no extrato do Asaas
 * dentro do Ancóra: ou o extrato ainda não sincronizou, ou o PIX não saiu.
 */
export function semNoExtrato(transferencias: TransferenciaRepasse[], idsNoExtrato: Set<string>): TransferenciaRepasse[] {
  return transferencias.filter(t => t.transfer_id && !idsNoExtrato.has(t.transfer_id));
}
