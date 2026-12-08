// Regras que rodam no servidor (sync e webhook do Asaas), testadas daqui.
import { describe, expect, it } from 'vitest';
import {
  applySplit, clienteIgnorado, descricaoIgnorada, mapStatus, normalize,
} from '../../../supabase/functions/_shared/cobrancaAsaas';

const soma = (ps: { amount: number }[]) => Math.round(ps.reduce((t, p) => t + p.amount, 0) * 100) / 100;

describe('applySplit — o rateio fecha com o valor da cobrança', () => {
  it('divide pelo percentual', () => {
    expect(applySplit([{ product_id: 'a', pct: 75 }, { product_id: 'b', pct: 25 }], 200))
      .toEqual([{ product_id: 'a', amount: 150 }, { product_id: 'b', amount: 50 }]);
  });

  it('a sobra de centavos vai para a maior fatia', () => {
    const partes = applySplit([{ product_id: 'a', pct: 33.33 }, { product_id: 'b', pct: 33.33 }, { product_id: 'c', pct: 33.34 }], 100);
    expect(soma(partes)).toBe(100);
  });

  it('fecha mesmo quando os percentuais não somam 100', () => {
    const partes = applySplit([{ product_id: 'a', pct: 60 }, { product_id: 'b', pct: 30 }], 99.99);
    expect(soma(partes)).toBe(99.99);
    expect(partes[0].amount).toBeGreaterThan(partes[1].amount);
  });

  it('ignora fatia sem produto ou com percentual zero', () => {
    expect(applySplit([{ product_id: '', pct: 50 }, { product_id: 'a', pct: 0 }], 100)).toEqual([]);
    expect(applySplit([{ product_id: 'a', pct: 100 }, { product_id: 'b', pct: 0 }], 80)).toEqual([{ product_id: 'a', amount: 80 }]);
  });
});

describe('status e filtros da importação', () => {
  it('recebido de qualquer forma vira Pago', () => {
    for (const s of ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH', 'DUNNING_RECEIVED']) expect(mapStatus(s)).toBe('Pago');
  });

  it('vencido vira Atrasado e o resto fica Pendente', () => {
    expect(mapStatus('OVERDUE')).toBe('Atrasado');
    expect(mapStatus('PENDING')).toBe('Pendente');
    expect(mapStatus('REFUNDED')).toBe('Pendente');
  });

  it('cobranças de outro negócio na mesma conta ficam de fora', () => {
    expect(descricaoIgnorada('Honorários Farias Advogados')).toBe(true);
    expect(descricaoIgnorada('Mensalidade Kaivaa')).toBe(false);
    expect(clienteIgnorado('NEXLEX LTDA')).toBe(true);
    expect(clienteIgnorado('Clínica Sorriso')).toBe(false);
  });

  it('normalize casa "Hello Growth" com "HelloGrowth"', () => {
    expect(normalize('Hello Growth')).toBe(normalize('HelloGrowth'));
  });
});
