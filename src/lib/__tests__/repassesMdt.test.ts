import { describe, expect, it } from 'vitest';
import { LinhaRepasse, porCredor, previstoPorMes, semNoExtrato, totaisPorTipo } from '../repassesMdt';

const l = (over: Partial<LinhaRepasse>): LinhaRepasse =>
  ({ credor_id: 1, credor: 'Clínica A', mes: '2026-12', tipo: 'previsto', valor_cents: 10000, qtd: 1, ...over });

describe('repasses do MDT', () => {
  it('soma por tipo em reais', () => {
    const t = totaisPorTipo([l({ valor_cents: 12345, qtd: 2 }), l({ valor_cents: 5000 }), l({ tipo: 'repassado', valor_cents: 999 })]);
    expect(t.previsto).toEqual({ valor: 173.45, qtd: 3 });
    expect(t.repassado.valor).toBe(9.99);
    expect(t.falhou).toEqual({ valor: 0, qtd: 0 });
  });

  it('a receber do credor é o pago e não repassado mais o que falhou; em trânsito e previsto não contam', () => {
    const [a, b] = porCredor([
      l({ credor: 'A', tipo: 'a_repassar', valor_cents: 20000 }),
      l({ credor: 'A', tipo: 'falhou', valor_cents: 5000 }),
      l({ credor: 'A', tipo: 'em_transito', valor_cents: 99900 }),
      l({ credor: 'B', tipo: 'previsto', valor_cents: 70000 }),
    ]);
    expect(a.credor).toBe('A');
    expect(a.aReceber).toBe(250);
    expect(b.aReceber).toBe(0);
  });

  it('quem tem mais a repassar vem primeiro; empate vai pelo previsto', () => {
    const r = porCredor([
      l({ credor: 'A', tipo: 'previsto', valor_cents: 1000 }),
      l({ credor: 'B', tipo: 'previsto', valor_cents: 9000 }),
      l({ credor: 'C', tipo: 'a_repassar', valor_cents: 100 }),
    ]);
    expect(r.map(x => x.credor)).toEqual(['C', 'B', 'A']);
  });

  it('previsto por mês junta credores, ordena e ignora os outros tipos', () => {
    const m = previstoPorMes([
      l({ mes: '2027-01', valor_cents: 3000 }),
      l({ mes: '2026-12', valor_cents: 1000, credor: 'A' }),
      l({ mes: '2026-12', valor_cents: 2000, credor: 'B', qtd: 2 }),
      l({ mes: '2026-12', tipo: 'atrasado', valor_cents: 50000 }),
    ]);
    expect(m).toEqual([{ mes: '2026-12', valor: 30, qtd: 3 }, { mes: '2027-01', valor: 30, qtd: 1 }]);
  });

  it('PIX do Kaivaa que não está no extrato do Asaas vira pendência', () => {
    const t = (id: string) => ({ transfer_id: id, valor_cents: 100, status: 'enviado', credor: 'A', em: '2026-12-01' });
    expect(semNoExtrato([t('tr_1'), t('tr_2'), t('')], new Set(['tr_1'])).map(x => x.transfer_id)).toEqual(['tr_2']);
  });
});
