// Leitura do banco e data de hoje, para todas as Edge Functions.
// Só funções puras (sem Deno), para terem teste em src/lib/__tests__/banco.test.ts.

/**
 * Hoje no fuso de São Paulo, como AAAA-MM-DD.
 * `new Date().toISOString()` dá o dia em UTC: depois das 21h de Brasília já é
 * amanhã, e uma baixa do dia 31 caía no mês seguinte.
 */
export const hojeSP = (agora: Date = new Date()): string =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(agora);

/**
 * Lê TODAS as linhas de uma consulta, em páginas.
 *
 * A API do banco devolve no máximo 1.000 linhas por consulta e não avisa
 * quando corta. Sem isto os alertas diários contavam só 1.000 dos 3.646
 * lançamentos em aberto, e o sync deixaria de reconhecer as linhas do extrato
 * já importadas quando elas passassem de 1.000.
 *
 * `montar` devolve a consulta pronta (filtros e colunas) a cada página; a ordem
 * é obrigatória, senão o banco pode repetir ou pular linhas entre as páginas.
 * Erro de leitura vira exceção: seguir com a lista pela metade é pior que parar.
 */
export async function lerTudo<T = any>(
  montar: () => any,
  ordem = 'id',
  pagina = 1000,
): Promise<T[]> {
  const tudo: T[] = [];
  for (let de = 0; ; de += pagina) {
    const { data, error } = await montar().order(ordem).range(de, de + pagina - 1);
    if (error) throw new Error(`Erro ao ler o banco: ${error.message}`);
    tudo.push(...((data as T[]) || []));
    if (!data || data.length < pagina) break;
  }
  return tudo;
}
