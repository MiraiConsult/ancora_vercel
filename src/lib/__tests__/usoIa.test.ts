import { describe, expect, it } from 'vitest';
import { custoPorChave, somarUso, UsoChaveModelo } from '../../../supabase/functions/_shared/usoIa';
import { porSistema, sistemaDaChave } from '../usoIa';

const u = (over: Partial<UsoChaveModelo>): UsoChaveModelo =>
  ({ api_key_id: 'k1', model: 'm1', entrada: 0, saida: 0, cache_leitura: 0, cache_escrita: 0, ...over });

describe('custo por chave', () => {
  it('reparte o custo do modelo pelos tokens com peso de preço e fecha com o cobrado', () => {
    // k1 gastou 1000 de entrada; k2 gastou 100 de saída (= 500 de peso). Total de peso 1500.
    const r = custoPorChave([u({ api_key_id: 'k1', entrada: 1000 }), u({ api_key_id: 'k2', saida: 100 })], [{ model: 'm1', usd: 30 }]);
    expect(r.find(x => x.api_key_id === 'k1')!.usd).toBe(20);
    expect(r.find(x => x.api_key_id === 'k2')!.usd).toBe(10);
    expect(r.reduce((a, x) => a + x.usd, 0)).toBe(30);
  });

  it('cada modelo usa o seu custo: o modelo caro pesa mais na chave que o usa', () => {
    const r = custoPorChave(
      [u({ api_key_id: 'k1', model: 'caro', entrada: 100 }), u({ api_key_id: 'k2', model: 'barato', entrada: 100 })],
      [{ model: 'caro', usd: 9 }, { model: 'barato', usd: 1 }]);
    expect(r.map(x => [x.api_key_id, x.usd])).toEqual([['k1', 9], ['k2', 1]]);
  });

  it('cobrança sem modelo é repartida entre as chaves e o total fecha', () => {
    const r = custoPorChave([u({ api_key_id: 'k1', entrada: 300 }), u({ api_key_id: 'k2', entrada: 100 })], [{ model: '', usd: 8 }], 8);
    expect(r.find(x => x.api_key_id === 'k1')!.usd).toBe(6);
    expect(r.find(x => x.api_key_id === 'k2')!.usd).toBe(2);
  });

  it('soma os dias da mesma chave e modelo', () => {
    const s = somarUso([u({ entrada: 10, saida: 1 }), u({ entrada: 5, saida: 2 }), u({ api_key_id: 'k2', entrada: 1 })]);
    expect(s).toHaveLength(2);
    expect(s.find(x => x.api_key_id === 'k1')).toMatchObject({ entrada: 15, saida: 3 });
  });
});

describe('sistema da chave', () => {
  it('reconhece pelo nome', () => {
    expect(sistemaDaChave('kaivaa-prod')).toBe('Kaivaa');
    expect(sistemaDaChave('Hello Growth chat')).toBe('Hello Growth');
    expect(sistemaDaChave('hg-api')).toBe('Hello Growth');
    expect(sistemaDaChave('MDT cobranças')).toBe('MDT Cobranças');
    expect(sistemaDaChave('Clínica Huk')).toBe('Outros');
    expect(sistemaDaChave('teste do thales')).toBe('Sem sistema');
  });

  it('"hg" só vale como palavra inteira', () => {
    expect(sistemaDaChave('sandbox')).toBe('Sem sistema');
  });

  it('percentual por sistema fecha em 100%', () => {
    const f = porSistema({ mes: '2026-11', total_usd: 100, chaves: [
      { api_key_id: 'a', nome: 'kaivaa-1', usd: 60, tokens: 1, status: 'active' },
      { api_key_id: 'b', nome: 'kaivaa-2', usd: 10, tokens: 1, status: 'active' },
      { api_key_id: 'c', nome: 'hello growth', usd: 30, tokens: 1, status: 'active' },
    ] });
    expect(f.map(x => [x.sistema, x.usd, Math.round(x.pct * 100)])).toEqual([['Kaivaa', 70, 70], ['Hello Growth', 30, 30]]);
  });
});
