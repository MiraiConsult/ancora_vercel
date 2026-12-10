import React, { useMemo, useState } from 'react';
import { Handshake, Loader2, Plus, Search, Trash2, X } from 'lucide-react';
import { Bank, ChartOfAccount, Company, FinancialRecord, Product } from '../types';
import { supabase } from '../lib/supabaseClient';
import { gravar } from '../lib/gravar';
import { dataDoLancamento } from '../lib/dataLancamento';
import {
  contaSugerida, contasDeCompensacao, contrapartidasPossiveis, rubricaDoProduto, saldoDepois,
} from '../lib/compensacao';

/**
 * Compensação (encontro de contas) de um lançamento.
 *
 * Parte do valor não passa pelo Asaas porque foi acertada com outra coisa:
 * a fatura do Diego custou R$ 8.360,79, a Mirai mandou R$ 4.768,79 por PIX e
 * o resto foi abatido de mensalidades de Kaivaa que ele recebeu. Aqui se diz
 * quanto foi compensado, por quem e com o quê; o banco (registrar_compensacao)
 * divide o lançamento e dá baixa em tudo numa conta com o nome da pessoa.
 */

interface Props {
  lancamento: FinancialRecord;
  /** Valor já sabido (ex.: a diferença para o PIX, vindo da conciliação). */
  valorSugerido?: number;
  dataSugerida?: string;
  records: FinancialRecord[];
  setRecords: React.Dispatch<React.SetStateAction<FinancialRecord[]>>;
  banks: Bank[];
  setBanks: React.Dispatch<React.SetStateAction<Bank[]>>;
  companies: Company[];
  products: Product[];
  chartOfAccounts: ChartOfAccount[];
  onFechar: () => void;
  /** Depois de gravar (a conciliação usa para ligar o PIX ao resto). */
  onConcluido?: (lancamentoAtualizado: FinancialRecord) => Promise<void> | void;
}

type Novo = { chave: number; descricao: string; cliente: string; produto: string; valor: string };

const brl = (v: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(v) || 0);
const fmtData = (iso?: string | null) => {
  if (!iso) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
};
const hojeBR = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
const numero = (s: string) => {
  const limpo = (s || '').replace(/[^\d,.-]/g, '');
  // "3.592,00" e "3592.00" valem o mesmo.
  const n = limpo.includes(',') ? Number(limpo.replace(/\./g, '').replace(',', '.')) : Number(limpo);
  return Number.isFinite(n) ? n : 0;
};
const comoLancamento = (row: any): FinancialRecord => ({ ...row, amount: Number(row.amount) || 0 });

export const CompensacaoModal: React.FC<Props> = ({
  lancamento: l, valorSugerido, dataSugerida, records, setRecords, banks, setBanks, companies, products,
  chartOfAccounts, onFechar, onConcluido,
}) => {
  const contas = contasDeCompensacao(banks);
  const [valor, setValor] = useState(valorSugerido ? Math.abs(valorSugerido).toFixed(2).replace('.', ',') : '');
  const [contaId, setContaId] = useState(contaSugerida(banks, l.description)?.id || contas[0]?.id || '');
  const [novaConta, setNovaConta] = useState('');
  const [data, setData] = useState((dataSugerida || hojeBR()).slice(0, 10));
  const [escolhidos, setEscolhidos] = useState<Set<string>>(new Set());
  const [busca, setBusca] = useState('');
  const [novos, setNovos] = useState<Novo[]>([]);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const ehDespesa = l.amount < 0;
  const oQueCompensa = ehDespesa ? 'recebimentos' : 'pagamentos';
  const valorNum = Math.abs(numero(valor));
  const restante = Math.round((Math.abs(l.amount) - valorNum) * 100) / 100;

  const possiveis = useMemo(() => contrapartidasPossiveis(l, records), [l, records]);
  const nomeCliente = (id?: string) => companies.find(c => c.id === id)?.name || '';
  const listados = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    return possiveis
      .filter(r => escolhidos.has(r.id) || !termo
        || `${r.description} ${nomeCliente(r.companyId)} ${Math.abs(r.amount).toFixed(2)}`.toLowerCase().includes(termo))
      .sort((a, b) => dataDoLancamento(b).localeCompare(dataDoLancamento(a)))
      .slice(0, termo ? 30 : 12);
  }, [possiveis, busca, escolhidos]);

  const somaEscolhidos = possiveis.filter(r => escolhidos.has(r.id)).reduce((a, r) => a + Math.abs(r.amount), 0);
  const somaNovos = novos.reduce((a, n) => a + Math.abs(numero(n.valor)), 0);
  const somaContrapartidas = Math.round((somaEscolhidos + somaNovos) * 100) / 100;

  const conta = banks.find(b => b.id === contaId);
  const saldoAtual = records
    .filter(r => r.bankId === contaId && r.status === 'Pago')
    .reduce((a, r) => a + (Number(r.amount) || 0), 0) + (Number(conta?.initialBalance) || 0);
  const saldoFinal = saldoDepois(saldoAtual, l, valorNum, somaContrapartidas);

  const produtoKaivaa = products.find(p => /kaivaa/i.test(p.name));
  const adicionarNovo = () => setNovos(lista => [...lista, {
    chave: Date.now(), descricao: '', cliente: '', produto: produtoKaivaa?.id || '', valor: '',
  }]);
  const mudarNovo = (chave: number, campo: keyof Novo, v: string) =>
    setNovos(lista => lista.map(n => (n.chave === chave ? { ...n, [campo]: v } : n)));

  const salvar = async () => {
    setErro(null);
    if (!(valorNum > 0) || restante <= 0) {
      setErro(`O valor compensado tem de ser maior que zero e menor que ${brl(Math.abs(l.amount))}.`);
      return;
    }
    setSalvando(true);

    // Conta nova para a pessoa, se pedida.
    let contaFinal = contaId;
    if (contaId === '__nova') {
      const nome = novaConta.trim();
      if (!nome) { setErro('Informe o nome da nova conta de compensação.'); setSalvando(false); return; }
      const nova = { id: `b_comp_${Date.now()}`, name: nome, agency: '', account: '', initialBalance: 0 };
      if (!await gravar(supabase.from('banks').insert(nova), 'criar a conta de compensação', m => setErro(m))) { setSalvando(false); return; }
      setBanks(lista => [...lista, { ...nova, tenant_id: l.tenant_id }]);
      contaFinal = nova.id;
    }

    const receitas = [
      ...[...escolhidos].map(id => ({ id })),
      ...novos.filter(n => numero(n.valor) > 0).map(n => {
        const produto = products.find(p => p.id === n.produto);
        const rubrica = rubricaDoProduto(produto, chartOfAccounts);
        const cliente = companies.find(c => c.name === n.cliente.trim());
        return {
          novo: {
            description: n.descricao.trim() || `${produto?.name || 'Compensação'} - pago por ${banks.find(b => b.id === contaFinal)?.name || novaConta} (compensação)`,
            amount: Math.abs(numero(n.valor)),
            product_id: produto?.id || null,
            rubricId: rubrica?.id || null,
            category: rubrica?.rubricName || produto?.name || '',
            companyId: cliente?.id || null,
          },
        };
      }),
    ];

    const { data: res, error } = await supabase.rpc('registrar_compensacao', {
      p_lancamento: l.id, p_valor: valorNum, p_conta: contaFinal, p_data: data, p_receitas: receitas,
    });
    if (error) { setErro(error.message); setSalvando(false); return; }

    const atualizado = comoLancamento(res.lancamento);
    const compensado = comoLancamento(res.compensado);
    const contrapartidas: FinancialRecord[] = (res.contrapartidas || []).map(comoLancamento);
    setRecords(prev => {
      const trocar = new Map<string, FinancialRecord>([[atualizado.id, atualizado], ...contrapartidas.map(c => [c.id, c] as [string, FinancialRecord])]);
      const lista = prev.map(r => trocar.get(r.id) || r);
      const novosIds = contrapartidas.filter(c => !prev.some(r => r.id === c.id));
      return [compensado, ...novosIds, ...lista];
    });
    try { await onConcluido?.(atualizado); } finally { setSalvando(false); }
    onFechar();
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-[140] flex items-center justify-center p-4" onClick={onFechar}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden" onClick={e => e.stopPropagation()}>
        <div className="px-6 py-4 border-b border-gray-100 flex items-start justify-between gap-4">
          <div>
            <h3 className="font-bold text-lg text-gray-900 flex items-center gap-2"><Handshake size={20} className="text-mcsystem-500" /> Compensar</h3>
            <p className="text-sm text-gray-500 mt-0.5">
              <b className="text-gray-700">{l.description}</b> · {brl(l.amount)} · {fmtData(dataDoLancamento(l))}
            </p>
          </div>
          <button onClick={onFechar} className="p-1 rounded-full text-gray-400 hover:text-gray-600 hover:bg-gray-100"><X size={22} /></button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-5 text-sm">
          <p className="text-gray-600">
            Parte deste valor não passou pelo Asaas: foi acertada com {oQueCompensa} que alguém recebeu por fora.
            O lançamento fica com o resto, e a parte compensada e os {oQueCompensa} vão para a conta da pessoa, que fecha em zero.
          </p>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <label>
              <span className="block text-xs font-semibold text-gray-500 mb-1">Valor compensado</span>
              <input value={valor} onChange={e => setValor(e.target.value)} placeholder="0,00" inputMode="decimal"
                className="w-full border border-gray-200 rounded-lg px-3 py-2 tabular-nums" />
              <span className={`block text-xs mt-1 ${restante > 0 ? 'text-gray-500' : 'text-red-600'}`}>
                Fica no lançamento: {brl(restante > 0 ? restante : 0)}
              </span>
            </label>
            <label>
              <span className="block text-xs font-semibold text-gray-500 mb-1">Conta de quem acertou</span>
              <select value={contaId} onChange={e => setContaId(e.target.value)} className="w-full border border-gray-200 rounded-lg px-3 py-2 bg-white">
                {contas.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                <option value="__nova">+ Nova conta…</option>
              </select>
              {contaId === '__nova' && (
                <input value={novaConta} onChange={e => setNovaConta(e.target.value)} placeholder="Nome da pessoa"
                  className="mt-1.5 w-full border border-gray-200 rounded-lg px-3 py-2" />
              )}
            </label>
            <label>
              <span className="block text-xs font-semibold text-gray-500 mb-1">Data do acerto</span>
              <input type="date" value={data} onChange={e => setData(e.target.value)} className="w-full border border-gray-200 rounded-lg px-3 py-2" />
            </label>
          </div>

          <div className="space-y-2">
            <p className="text-xs font-bold uppercase tracking-wider text-gray-400">Compensado com {oQueCompensa} já lançados</p>
            <div className="relative">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input value={busca} onChange={e => setBusca(e.target.value)} placeholder="Procurar pelo nome, cliente ou valor…"
                className="w-full pl-9 pr-3 py-2 border border-gray-200 rounded-lg" />
            </div>
            {listados.length === 0 ? (
              <p className="text-gray-500">Nenhum {ehDespesa ? 'recebimento' : 'pagamento'} em aberto{busca ? ' com esse nome' : ''}. Adicione abaixo.</p>
            ) : (
              <ul className="max-h-48 overflow-y-auto divide-y divide-gray-100 border border-gray-100 rounded-lg">
                {listados.map(r => (
                  <li key={r.id}>
                    <label className="flex items-center gap-3 px-3 py-2 cursor-pointer hover:bg-gray-50">
                      <input type="checkbox" checked={escolhidos.has(r.id)} className="accent-mcsystem-500"
                        onChange={() => setEscolhidos(s => { const n = new Set(s); n.has(r.id) ? n.delete(r.id) : n.add(r.id); return n; })} />
                      <span className="w-20 tabular-nums text-gray-500">{fmtData(dataDoLancamento(r))}</span>
                      <span className="flex-1 min-w-0 truncate text-gray-900">{r.description}
                        {r.companyId && <span className="text-gray-500"> · {nomeCliente(r.companyId)}</span>}</span>
                      <span className="w-24 text-right tabular-nums text-gray-700">{brl(Math.abs(r.amount))}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-bold uppercase tracking-wider text-gray-400">{ehDespesa ? 'Recebimentos' : 'Pagamentos'} que ainda não estão no sistema</p>
              <button onClick={adicionarNovo} className="inline-flex items-center gap-1 text-mcsystem-700 hover:bg-mcsystem-50 px-2 py-1 rounded-lg font-semibold">
                <Plus size={14} /> Adicionar
              </button>
            </div>
            {novos.map(n => (
              <div key={n.chave} className="grid grid-cols-12 gap-2 items-center">
                <input value={n.cliente} onChange={e => mudarNovo(n.chave, 'cliente', e.target.value)} list="compensacao-clientes"
                  placeholder="Cliente" className="col-span-4 border border-gray-200 rounded-lg px-2.5 py-1.5" />
                <select value={n.produto} onChange={e => mudarNovo(n.chave, 'produto', e.target.value)}
                  className="col-span-3 border border-gray-200 rounded-lg px-2 py-1.5 bg-white">
                  <option value="">Sem produto</option>
                  {products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                <input value={n.descricao} onChange={e => mudarNovo(n.chave, 'descricao', e.target.value)}
                  placeholder="Descrição (ex.: Kaivaa - dez/2026)" className="col-span-3 border border-gray-200 rounded-lg px-2.5 py-1.5" />
                <input value={n.valor} onChange={e => mudarNovo(n.chave, 'valor', e.target.value)} placeholder="Valor" inputMode="decimal"
                  className="col-span-1 border border-gray-200 rounded-lg px-2 py-1.5 tabular-nums" />
                <button onClick={() => setNovos(lista => lista.filter(x => x.chave !== n.chave))} title="Remover"
                  className="col-span-1 justify-self-center p-1 text-gray-400 hover:text-red-500"><Trash2 size={15} /></button>
              </div>
            ))}
            <datalist id="compensacao-clientes">{companies.map(c => <option key={c.id} value={c.name} />)}</datalist>
          </div>

          <div className="bg-gray-50 border border-gray-200 rounded-lg px-4 py-3 grid grid-cols-1 md:grid-cols-3 gap-2">
            <span className="text-gray-600">A compensar <b className="block text-gray-900 tabular-nums">{brl(valorNum)}</b></span>
            <span className="text-gray-600">{ehDespesa ? 'Recebimentos' : 'Pagamentos'} <b className={`block tabular-nums ${Math.abs(somaContrapartidas - valorNum) < 0.005 ? 'text-green-700' : 'text-amber-700'}`}>{brl(somaContrapartidas)}</b></span>
            <span className="text-gray-600">Conta {conta?.name || novaConta || 'nova'} depois
              <b className={`block tabular-nums ${Math.abs(saldoFinal) < 0.005 ? 'text-green-700' : 'text-amber-700'}`}>{brl(saldoFinal)}</b>
            </span>
            {Math.abs(saldoFinal) >= 0.005 && (
              <p className="md:col-span-3 text-xs text-amber-800">
                A conta não fecha em zero: {saldoFinal < 0 ? `a Mirai fica devendo ${brl(-saldoFinal)} para` : `fica ${brl(saldoFinal)} a acertar com`} {conta?.name || novaConta || 'a pessoa'}.
                Pode salvar assim e completar depois.
              </p>
            )}
          </div>

          {erro && <p className="text-red-600">{erro}</p>}
        </div>

        <div className="px-6 py-3 border-t border-gray-100 flex justify-end gap-2">
          <button onClick={onFechar} className="px-3 py-1.5 text-gray-600 hover:bg-gray-100 rounded-lg">Cancelar</button>
          <button onClick={salvar} disabled={salvando}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg font-semibold bg-mcsystem-500 text-white hover:bg-mcsystem-400 disabled:opacity-50">
            {salvando ? <Loader2 size={14} className="animate-spin" /> : <Handshake size={14} />} Compensar
          </button>
        </div>
      </div>
    </div>
  );
};
