import { describe, expect, it } from 'vitest';
import { ItemLista, montarLista, resumoTarifas, tipoDaTarifa } from '../listaDoDia';
import { FinancialRecord, TransactionStatus, TransactionType } from '../../types';

const lanc = (id: string, amount: number, over: Partial<FinancialRecord> = {}): FinancialRecord => ({
  id, tenant_id: 't', description: id, amount,
  type: amount >= 0 ? TransactionType.INCOME : TransactionType.EXPENSE,
  status: TransactionStatus.PAID, dueDate: '2026-12-01', category: '', ...over,
});
const taxa = (id: string, desc: string, amount: number, dueDate = '2026-12-01') =>
  lanc(id, amount, { description: desc, rubricId: 'coa_tarifas_asaas', dueDate });

const opcoes = { porDia: true, agruparReceitas: false, nomeProduto: (id: string) => `Produto ${id}` };
const resumo = (itens: ItemLista[]) => itens.map(it =>
  it.kind === 'dia' ? `dia ${it.dia}` : it.kind === 'row' ? it.r.id : `grupo ${it.nome} (${it.rows.length})`);

// O 01/12/2026 da tela: taxas de vários tipos entre receitas e despesas.
const dia1 = [
  taxa('t1', 'Taxa de mensageria da cobrança 1', -0.99),
  taxa('t2', 'Taxa do Pix da cobrança 2', -1.99),
  lanc('hg1', 89.9, { product_id: 'hg' }),
  taxa('t3', 'Taxa de notificação por WhatsApp', -0.55),
  lanc('reembolso', -4686.51),
  lanc('hg2', 89.9, { product_id: 'hg' }),
  taxa('t4', 'Taxa de boleto da cobrança 3', -1.99),
  lanc('kaivaa', 749.9, { product_id: 'kv' }),
];
const dia2 = [lanc('starter', 399, { dueDate: '2026-12-02', product_id: 'kv' }), taxa('t5', 'Taxa do Pix', -1.99, '2026-12-02')];

describe('montarLista por dia', () => {
  it('cabeçalho do dia; entradas, saídas e uma linha só de taxas', () => {
    expect(resumo(montarLista([...dia1, ...dia2], opcoes))).toEqual([
      'dia 2026-12-01', 'hg1', 'hg2', 'kaivaa', 'reembolso', 'grupo Taxas do Asaas (4)',
      'dia 2026-12-02', 'starter', 't5',
    ]);
  });

  it('com receitas agrupadas, as do mesmo produto viram uma linha', () => {
    expect(resumo(montarLista(dia1, { ...opcoes, agruparReceitas: true }))).toEqual([
      'dia 2026-12-01', 'grupo Produto hg (2)', 'kaivaa', 'reembolso', 'grupo Taxas do Asaas (4)',
    ]);
  });

  it('respeita a ordem dos dias pedida pela tela', () => {
    const itens = montarLista([...dia2, ...dia1], opcoes);
    expect(itens.filter(i => i.kind === 'dia').map(i => (i as any).dia)).toEqual(['2026-12-02', '2026-12-01']);
  });

  it('o cabeçalho leva todos os lançamentos do dia', () => {
    const [cab] = montarLista(dia1, opcoes);
    expect(cab.kind === 'dia' && cab.rows.length).toBe(8);
  });
});

describe('montarLista sem dia (ordenada por outra coluna)', () => {
  it('não há cabeçalho nem reordenação; taxas do mesmo dia ainda juntas', () => {
    expect(resumo(montarLista([...dia1, ...dia2], { ...opcoes, porDia: false }))).toEqual([
      'grupo Taxas do Asaas (4)', 'hg1', 'reembolso', 'hg2', 'kaivaa', 'starter', 't5',
    ]);
  });
});

describe('taxas', () => {
  it('o tipo da taxa ignora o número da cobrança', () => {
    expect(tipoDaTarifa(taxa('x', 'Taxa do Pix da cobrança 123', -1))).toBe('Taxa do Pix');
  });

  it('resumo por tipo, com rótulo curto, maior gasto primeiro', () => {
    const r = resumoTarifas([
      taxa('a', 'Taxa do Pix da cobrança 1', -1.99), taxa('b', 'Taxa do Pix da cobrança 2', -1.99),
      taxa('c', 'Taxa de notificação por WhatsApp', -0.55),
    ]);
    expect(r).toEqual([
      { tipo: 'Pix', n: 2, total: -3.98 },
      { tipo: 'Notificação por WhatsApp', n: 1, total: -0.55 },
    ]);
  });
});
