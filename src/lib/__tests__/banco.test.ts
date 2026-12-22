import { describe, expect, it } from 'vitest';
import { hojeSP, lerTudo } from '../../../supabase/functions/_shared/banco';

/** Consulta de mentira: devolve as linhas pedidas em .range(), como a API do banco. */
const consulta = (linhas: number[], erroNaPagina?: number) => {
  const pedidos: Array<[number, number]> = [];
  const montar = () => ({
    order: (coluna: string) => ({
      range: async (de: number, ate: number) => {
        pedidos.push([de, ate]);
        if (erroNaPagina !== undefined && pedidos.length === erroNaPagina) {
          return { data: null, error: { message: 'caiu' } };
        }
        return { data: linhas.slice(de, ate + 1).map(id => ({ id, coluna })), error: null };
      },
    }),
  });
  return { montar, pedidos };
};

describe('lerTudo — o banco corta em 1.000 linhas sem avisar', () => {
  it('lê além da primeira página', async () => {
    const { montar, pedidos } = consulta(Array.from({ length: 3646 }, (_, i) => i));
    const tudo = await lerTudo(montar);
    expect(tudo).toHaveLength(3646);
    expect(pedidos).toEqual([[0, 999], [1000, 1999], [2000, 2999], [3000, 3999]]);
  });

  it('para na página que veio incompleta, e pede mais uma quando ela veio cheia', async () => {
    expect((await lerTudo(consulta([1, 2, 3]).montar))).toHaveLength(3);
    const cheia = consulta(Array.from({ length: 1000 }, (_, i) => i));
    expect(await lerTudo(cheia.montar)).toHaveLength(1000);
    expect(cheia.pedidos).toHaveLength(2);
  });

  it('ordena pela coluna pedida (tabela sem id)', async () => {
    const linhas = await lerTudo<{ coluna: string }>(consulta([1]).montar, 'asaas_id');
    expect(linhas[0].coluna).toBe('asaas_id');
  });

  it('erro no meio vira exceção: lista pela metade não serve', async () => {
    const { montar } = consulta(Array.from({ length: 2500 }, (_, i) => i), 2);
    await expect(lerTudo(montar)).rejects.toThrow('caiu');
  });
});

describe('hojeSP — o dia em São Paulo, não em UTC', () => {
  it('às 21h30 de Brasília ainda é hoje (em UTC já é amanhã)', () => {
    expect(hojeSP(new Date('2027-01-01T00:30:00Z'))).toBe('2026-12-31');
  });
  it('de manhã os dois coincidem', () => {
    expect(hojeSP(new Date('2026-12-22T14:00:00Z'))).toBe('2026-12-22');
  });
});
