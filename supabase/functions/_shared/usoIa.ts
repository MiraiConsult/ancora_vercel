// Consumo de IA por chave da Anthropic. Só funções puras, com teste em
// src/lib/__tests__/usoIa.test.ts. Usado pela função uso-anthropic.
//
// A API de uso diz quantos tokens cada chave gastou, por modelo; a de custo diz
// quanto a Anthropic cobrou, por modelo. O custo de cada chave sai de repartir o
// custo cobrado de cada modelo pelos tokens dela, com os pesos fixos de preço da
// Anthropic (saída = 5x a entrada, leitura de cache = 0,1x, escrita de cache = 1,25x).
// Assim o total fecha com a cobrança real, sem tabela de preços para manter.

export interface UsoChaveModelo {
  api_key_id: string;
  model: string;
  entrada: number;       // tokens de entrada sem cache
  saida: number;
  cache_leitura: number;
  cache_escrita: number;
}

export interface CustoModelo { model: string; usd: number }

export interface CustoChave { api_key_id: string; usd: number; tokens: number }

const PESO = { entrada: 1, saida: 5, cache_leitura: 0.1, cache_escrita: 1.25 };
const equivalentes = (u: UsoChaveModelo) =>
  u.entrada * PESO.entrada + u.saida * PESO.saida + u.cache_leitura * PESO.cache_leitura + u.cache_escrita * PESO.cache_escrita;
const brutos = (u: UsoChaveModelo) => u.entrada + u.saida + u.cache_leitura + u.cache_escrita;
const centavos = (v: number) => Math.round(v * 100) / 100;

/**
 * Custo em dólar de cada chave no período. `custos` traz o cobrado por modelo;
 * o que a cobrança tem de modelo que o uso não mostra (ou sem modelo) é repartido
 * entre todas as chaves pelo peso total, para o total fechar.
 */
export function custoPorChave(uso: UsoChaveModelo[], custos: CustoModelo[], totalUsd?: number): CustoChave[] {
  const porChave = new Map<string, CustoChave>();
  const add = (id: string, usd: number, tokens: number) => {
    const c = porChave.get(id) || { api_key_id: id, usd: 0, tokens: 0 };
    c.usd += usd;
    c.tokens += tokens;
    porChave.set(id, c);
  };

  const pesoModelo = new Map<string, number>();
  for (const u of uso) pesoModelo.set(u.model, (pesoModelo.get(u.model) || 0) + equivalentes(u));
  const custoModelo = new Map<string, number>();
  for (const c of custos) if (c.model) custoModelo.set(c.model, (custoModelo.get(c.model) || 0) + c.usd);

  let repartido = 0;
  for (const u of uso) {
    const total = pesoModelo.get(u.model) || 0;
    const usd = custoModelo.has(u.model) && total > 0 ? custoModelo.get(u.model)! * equivalentes(u) / total : 0;
    repartido += usd;
    add(u.api_key_id, usd, brutos(u));
  }

  // Sobra: custo de modelo sem uso correspondente, ou cobrança sem modelo.
  const cobrado = totalUsd ?? custos.reduce((a, c) => a + c.usd, 0);
  const sobra = cobrado - [...custoModelo.entries()]
    .filter(([m]) => pesoModelo.has(m)).reduce((a, [, v]) => a + v, 0);
  const pesoTotal = [...pesoModelo.values()].reduce((a, v) => a + v, 0);
  if (sobra > 0.005 && pesoTotal > 0) {
    for (const u of uso) add(u.api_key_id, sobra * equivalentes(u) / pesoTotal, 0);
  }

  return [...porChave.values()].map(c => ({ ...c, usd: centavos(c.usd) })).sort((a, b) => b.usd - a.usd);
}

/** Soma o uso de vários dias (a API devolve um registro por dia, chave e modelo). */
export function somarUso(linhas: UsoChaveModelo[]): UsoChaveModelo[] {
  const m = new Map<string, UsoChaveModelo>();
  for (const l of linhas) {
    const k = `${l.api_key_id}|${l.model}`;
    const x = m.get(k) || { api_key_id: l.api_key_id, model: l.model, entrada: 0, saida: 0, cache_leitura: 0, cache_escrita: 0 };
    x.entrada += l.entrada; x.saida += l.saida; x.cache_leitura += l.cache_leitura; x.cache_escrita += l.cache_escrita;
    m.set(k, x);
  }
  return [...m.values()];
}
