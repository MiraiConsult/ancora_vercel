/**
 * Gasto de IA por sistema, a partir do uso de cada chave da API da Anthropic
 * (função uso-anthropic). O nome da chave diz de que sistema ela é; chave que
 * não bate com nenhum fica "sem sistema" para o Diego resolver.
 */

export interface ChaveUso {
  api_key_id: string;
  nome: string;
  usd: number;
  tokens: number;
  status: string;
}

export interface UsoAnthropic {
  mes: string;
  total_usd: number;
  chaves: ChaveUso[];
}

export type SistemaIa = 'Hello Growth' | 'Kaivaa' | 'MDT Cobranças' | 'Outros' | 'Sem sistema';

const soLetras = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');

/** Palavras do nome da chave que apontam para o sistema, da mais específica para a menos. */
const REGRAS: [SistemaIa, string[]][] = [
  ['MDT Cobranças', ['mdt', 'cobranca']],
  ['Kaivaa', ['kaivaa', 'kaiva']],
  ['Hello Growth', ['hellogrowth', 'hellorating', 'hello', 'hg']],
  ['Outros', ['huk', 'brava', 'fidc', 'clinica', 'cliente']],
];

export function sistemaDaChave(nome: string): SistemaIa {
  const n = soLetras(nome);
  for (const [sistema, palavras] of REGRAS) {
    if (palavras.some(p => (p === 'hg' ? /(^|[^a-z])hg([^a-z]|$)/i.test(nome) : n.includes(p)))) return sistema;
  }
  return 'Sem sistema';
}

export interface FatiaSistema { sistema: SistemaIa; usd: number; pct: number; chaves: ChaveUso[] }

/** Quanto cada sistema consumiu, em dólar e em % do total do mês. */
export function porSistema(uso: UsoAnthropic): FatiaSistema[] {
  const total = uso.chaves.reduce((a, c) => a + c.usd, 0);
  const m = new Map<SistemaIa, ChaveUso[]>();
  for (const c of uso.chaves) {
    const s = sistemaDaChave(c.nome);
    m.set(s, [...(m.get(s) || []), c]);
  }
  return [...m.entries()]
    .map(([sistema, chaves]) => {
      const usd = chaves.reduce((a, c) => a + c.usd, 0);
      return { sistema, usd, pct: total > 0 ? usd / total : 0, chaves };
    })
    .sort((a, b) => b.usd - a.usd);
}
