import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle, ArrowRightLeft, CheckCircle2, Link2, Loader2, RefreshCw, Search, Tag, Undo2, X,
} from 'lucide-react';
import { Bank, ChartOfAccount, Company, FinancialRecord, Supplier } from '../types';
import { supabase } from '../lib/supabaseClient';
import { gravar } from '../lib/gravar';
import { dataDoLancamento } from '../lib/dataLancamento';
import {
  Sugestao, conferenciaSaldo, contaAsaas, haQuanto, movimentosAConciliar, outrosAValidar,
  podeReceberMovimento, sugestoesPara, temRateio,
} from '../lib/conciliacao';

/**
 * Conciliação do Asaas.
 *
 * O extrato entra sozinho (agendamento a cada 5 minutos e ao abrir a tela de
 * lançamentos), e o que bate com um lançamento é ligado automaticamente. Aqui
 * fica o resto: para cada movimento, escolher o lançamento que ele paga
 * (conciliar) ou dizer o que ele é (classificar). As conciliações, automáticas
 * ou não, podem ser desfeitas na aba Conciliados.
 */

interface Props {
  onFechar: () => void;
  records: FinancialRecord[];
  setRecords: React.Dispatch<React.SetStateAction<FinancialRecord[]>>;
  chartOfAccounts: ChartOfAccount[];
  banks: Bank[];
  suppliers?: Supplier[];
  companies: Company[];
  /** Busca o extrato no Asaas agora e recarrega os lançamentos. */
  onBuscar: () => Promise<void>;
  buscando: boolean;
  erroBusca?: string | null;
  /** Abre a compensação de um lançamento; `depois` roda quando ela é gravada. */
  abrirCompensacao?: (args: AbrirCompensacao) => void;
}

export interface AbrirCompensacao {
  lancamento: FinancialRecord;
  valor: number;
  data?: string;
  depois: (atualizado: FinancialRecord) => Promise<void>;
}

interface Conciliacao {
  id: string;
  transaction_id: string;
  record_id: string;
  origem: 'AUTO' | 'MANUAL';
  linha: Partial<FinancialRecord>;
  antes: { amount?: number };
  diferenca_id: string | null;
  criado_em: string;
}

const brl = (v: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(v) || 0);
const fmtData = (iso?: string | null) => {
  if (!iso) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
};
const hojeBR = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });

/** Erro do banco em português; a função ausente vira aviso de configuração. */
const mensagemDeErro = (e: any) => {
  const m = String(e?.message || e || '');
  if (/conciliar_movimento|desfazer_conciliacao/.test(m) && /(does not exist|Could not find|schema cache)/i.test(m)) {
    return 'A conciliação ainda não foi ativada no banco: falta aplicar o SQL de supabase/migrations/20261210160000_conciliacao_do_extrato.sql.';
  }
  return m || 'Erro ao gravar.';
};

/** Linha do banco (to_jsonb) como lançamento da tela. */
const comoLancamento = (row: any): FinancialRecord => ({ ...row, amount: Number(row.amount) || 0 });

export const ConciliacaoAsaas: React.FC<Props> = ({
  onFechar, records, setRecords, chartOfAccounts, banks, suppliers = [], companies, onBuscar, buscando, erroBusca,
  abrirCompensacao,
}) => {
  const [aba, setAba] = useState<'PENDENTES' | 'CONCILIADOS'>('PENDENTES');
  const [aberto, setAberto] = useState<{ id: string; modo: 'CONCILIAR' | 'CLASSIFICAR' } | null>(null);
  const [conciliados, setConciliados] = useState<Conciliacao[] | null>(null);
  const [erroLista, setErroLista] = useState<string | null>(null);
  const [, setRelogio] = useState(0);

  // "atualizado há N min" anda sozinho com a tela aberta.
  useEffect(() => {
    const t = setInterval(() => setRelogio(n => n + 1), 30000);
    return () => clearInterval(t);
  }, []);

  const pendentes = useMemo(() => movimentosAConciliar(records), [records]);
  const outros = useMemo(() => outrosAValidar(records), [records]);
  const banco = contaAsaas(banks);
  const saldo = conferenciaSaldo(records, banco, hojeBR());

  const carregarConciliados = async () => {
    setErroLista(null);
    const { data, error } = await supabase.from('conciliacoes')
      .select('id, transaction_id, record_id, origem, linha, antes, diferenca_id, criado_em')
      .is('desfeita_em', null).order('criado_em', { ascending: false }).limit(100);
    if (error) { setErroLista(error.message); setConciliados([]); return; }
    setConciliados((data || []) as Conciliacao[]);
  };
  useEffect(() => { if (aba === 'CONCILIADOS') carregarConciliados(); }, [aba]);

  const desfazer = async (c: Conciliacao) => {
    if (!window.confirm('Desfazer esta conciliação? O lançamento volta ao que era e o movimento do Asaas volta para a lista a conciliar.')) return;
    const { data, error } = await supabase.rpc('desfazer_conciliacao', { p_id: c.id });
    if (error) { alert(mensagemDeErro(error)); return; }
    const linha = data?.linha ? comoLancamento(data.linha) : null;
    const lanc = data?.lancamento ? comoLancamento(data.lancamento) : null;
    setRecords(prev => {
      let lista = prev.filter(r => r.id !== data?.diferenca_removida);
      if (lanc) lista = lista.map(r => (r.id === lanc.id ? lanc : r));
      if (linha && !lista.some(r => r.id === linha.id)) lista = [linha, ...lista];
      return lista;
    });
    setConciliados(prev => (prev || []).filter(x => x.id !== c.id));
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-[120] flex items-center justify-center p-4" onClick={onFechar}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden" onClick={e => e.stopPropagation()}>
        {/* Cabeçalho */}
        <div className="px-6 py-4 border-b border-gray-100 flex items-start justify-between gap-4">
          <div>
            <h3 className="font-bold text-lg text-gray-900 flex items-center gap-2"><ArrowRightLeft size={20} className="text-mcsystem-500" /> Conciliação do Asaas</h3>
            <p className="text-sm text-gray-500 mt-0.5">O extrato entra sozinho a cada 5 minutos. Aqui ficam os movimentos que o sistema não conseguiu ligar a um lançamento.</p>
          </div>
          <button onClick={onFechar} className="p-1 rounded-full text-gray-400 hover:text-gray-600 hover:bg-gray-100"><X size={22} /></button>
        </div>

        {/* Saldo e busca */}
        <div className="px-6 py-3 bg-gray-50 border-b border-gray-100 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
          {saldo && saldo.real !== null ? (
            <>
              <span className="text-gray-600">Saldo no Asaas <b className="text-gray-900 tabular-nums">{brl(Number(saldo.real))}</b></span>
              <span className="text-gray-600">No sistema <b className="text-gray-900 tabular-nums">{brl(saldo.sistema)}</b></span>
              {saldo.diferenca === 0 ? (
                <span className="inline-flex items-center gap-1 text-green-700 font-medium"><CheckCircle2 size={15} /> Batendo</span>
              ) : (
                <span className="inline-flex items-center gap-1 text-amber-700 font-medium" title="Costuma ser movimento ainda não conciliado ou classificado">
                  <AlertCircle size={15} /> Diferença de {brl(Math.abs(saldo.diferenca || 0))}
                </span>
              )}
            </>
          ) : <span className="text-gray-500">Saldo do Asaas ainda não lido.</span>}
          <span className="ml-auto text-gray-500">Atualizado {haQuanto(saldo?.lidoEm)}</span>
          <button onClick={onBuscar} disabled={buscando}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-gray-200 bg-white text-gray-700 hover:bg-gray-100 disabled:opacity-60">
            <RefreshCw size={14} className={buscando ? 'animate-spin' : ''} /> {buscando ? 'Buscando…' : 'Buscar agora'}
          </button>
          {erroBusca && <p className="w-full text-red-600 text-xs">{erroBusca}</p>}
        </div>

        {/* Abas */}
        <div className="px-6 pt-3 flex gap-1 border-b border-gray-100">
          {([['PENDENTES', `A conciliar (${pendentes.length + outros.length})`], ['CONCILIADOS', 'Conciliados']] as const).map(([k, rotulo]) => (
            <button key={k} onClick={() => setAba(k)}
              className={`px-4 py-2 text-sm font-semibold border-b-2 -mb-px ${aba === k ? 'border-mcsystem-500 text-mcsystem-700' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
              {rotulo}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-4">
          {aba === 'PENDENTES' && (
            pendentes.length + outros.length === 0 ? (
              <div className="py-16 text-center text-gray-500">
                <CheckCircle2 size={40} className="mx-auto text-green-500 mb-3" />
                Tudo conciliado. Todo movimento do Asaas tem lançamento.
              </div>
            ) : (
              <div className="space-y-3">
                {pendentes.map(m => (
                  <ItemMovimento key={m.id} movimento={m} records={records} setRecords={setRecords}
                    chartOfAccounts={chartOfAccounts} suppliers={suppliers} companies={companies}
                    abrirCompensacao={abrirCompensacao}
                    aberto={aberto?.id === m.id ? aberto.modo : null}
                    abrir={modo => setAberto(aberto?.id === m.id && aberto.modo === modo ? null : { id: m.id, modo })}
                    fechar={() => setAberto(null)} />
                ))}
                {outros.length > 0 && (
                  <>
                    <p className="pt-4 text-xs font-bold uppercase tracking-wider text-gray-400">Outros lançamentos a validar</p>
                    {outros.map(m => (
                      <ItemMovimento key={m.id} movimento={m} records={records} setRecords={setRecords}
                        chartOfAccounts={chartOfAccounts} suppliers={suppliers} companies={companies} soClassificar
                        aberto={aberto?.id === m.id ? aberto.modo : null}
                        abrir={modo => setAberto(aberto?.id === m.id && aberto.modo === modo ? null : { id: m.id, modo })}
                        fechar={() => setAberto(null)} />
                    ))}
                  </>
                )}
              </div>
            )
          )}

          {aba === 'CONCILIADOS' && (
            conciliados === null ? (
              <div className="py-16 text-center text-gray-400"><Loader2 className="animate-spin mx-auto" /></div>
            ) : erroLista ? (
              <p className="text-red-600 text-sm">{erroLista}</p>
            ) : conciliados.length === 0 ? (
              <p className="py-16 text-center text-gray-500">Nenhuma conciliação registrada ainda. As novas, automáticas e manuais, aparecem aqui.</p>
            ) : (
              <table className="w-full text-sm">
                <thead className="text-xs text-gray-500 uppercase tracking-wider">
                  <tr className="[&>th]:py-2 [&>th]:text-left border-b border-gray-200">
                    <th>Movimento do Asaas</th><th>Lançamento</th><th className="!text-right">Valor</th><th>Como</th><th></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {conciliados.map(c => {
                    const lanc = records.find(r => r.id === c.record_id);
                    return (
                      <tr key={c.id} className="[&>td]:py-2.5 align-top">
                        <td className="pr-3">
                          <p className="text-gray-900">{c.linha.description}</p>
                          <p className="text-xs text-gray-500">{fmtData(c.linha.paymentDate || c.linha.dueDate)}</p>
                        </td>
                        <td className="pr-3">
                          <p className="text-gray-900">{lanc?.description || <span className="text-gray-400">lançamento removido</span>}</p>
                          {c.diferenca_id && <p className="text-xs text-amber-700">diferença separada para classificar</p>}
                        </td>
                        <td className={`text-right tabular-nums pr-3 ${Number(c.linha.amount) < 0 ? 'text-red-600' : 'text-green-700'}`}>{brl(Number(c.linha.amount))}</td>
                        <td className="pr-3 text-gray-500 whitespace-nowrap">{c.origem === 'AUTO' ? 'Automática' : 'Manual'} · {haQuanto(c.criado_em)}</td>
                        <td className="text-right">
                          <button onClick={() => desfazer(c)} className="inline-flex items-center gap-1 text-xs text-gray-500 hover:text-red-600 px-2 py-1 rounded hover:bg-red-50">
                            <Undo2 size={13} /> Desfazer
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )
          )}
        </div>
      </div>
    </div>
  );
};

/** Um movimento a conciliar, com as duas saídas: conciliar ou classificar. */
const ItemMovimento: React.FC<{
  movimento: FinancialRecord;
  records: FinancialRecord[];
  setRecords: React.Dispatch<React.SetStateAction<FinancialRecord[]>>;
  chartOfAccounts: ChartOfAccount[];
  suppliers: Supplier[];
  companies: Company[];
  aberto: 'CONCILIAR' | 'CLASSIFICAR' | null;
  abrir: (modo: 'CONCILIAR' | 'CLASSIFICAR') => void;
  fechar: () => void;
  soClassificar?: boolean;
  abrirCompensacao?: (args: AbrirCompensacao) => void;
}> = ({ movimento: m, records, setRecords, chartOfAccounts, suppliers, companies, aberto, abrir, fechar, soClassificar, abrirCompensacao }) => {
  const sugestoes = useMemo(() => (soClassificar ? [] : sugestoesPara(m, records)), [m, records, soClassificar]);
  // A dica na linha só aparece quando a semelhança é forte: valor igual ou até 5%
  // de diferença. O resto continua na lista ao abrir Conciliar.
  const melhor = sugestoes.find(s => s.motivo === 'VALOR_IGUAL' || Math.abs(s.diferenca) <= Math.abs(m.amount) * 0.05);
  const conta = m.asaas_bill_id && !m.asaas_transaction_id ? 'Conta paga no Asaas' : m.id.startsWith('fx') ? 'Extrato' : 'Lançamento';

  return (
    <div className={`border rounded-xl ${aberto ? 'border-mcsystem-300 shadow-sm' : 'border-gray-200'}`}>
      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <div className="w-20 text-sm tabular-nums text-gray-500">{fmtData(m.paymentDate || dataDoLancamento(m))}</div>
        <div className="flex-1 min-w-[220px]">
          <p className="text-gray-900 font-medium truncate" title={m.description}>{m.description}</p>
          <p className="text-xs text-gray-500">
            {conta}
            {melhor && !aberto && (
              <> · <span className="text-mcsystem-700">parece ser <b>{melhor.record.description}</b>{melhor.diferenca !== 0 && ` (diferença de ${brl(Math.abs(melhor.diferenca))})`}</span></>
            )}
          </p>
        </div>
        <div className={`w-32 text-right font-semibold tabular-nums ${m.amount < 0 ? 'text-red-600' : 'text-green-700'}`}>{brl(m.amount)}</div>
        <div className="flex gap-2">
          {!soClassificar && (
            <button onClick={() => abrir('CONCILIAR')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-semibold ${aberto === 'CONCILIAR' ? 'bg-mcsystem-500 text-white' : 'bg-mcsystem-50 text-mcsystem-700 hover:bg-mcsystem-100'}`}>
              <Link2 size={14} /> Conciliar
            </button>
          )}
          <button onClick={() => abrir('CLASSIFICAR')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-semibold ${aberto === 'CLASSIFICAR' ? 'bg-gray-800 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}>
            <Tag size={14} /> Classificar
          </button>
        </div>
      </div>
      {aberto === 'CONCILIAR' && (
        <PainelConciliar movimento={m} sugestoes={sugestoes} records={records} setRecords={setRecords}
          suppliers={suppliers} companies={companies} fechar={fechar} abrirCompensacao={abrirCompensacao} />
      )}
      {aberto === 'CLASSIFICAR' && (
        <PainelClassificar movimento={m} setRecords={setRecords} chartOfAccounts={chartOfAccounts}
          suppliers={suppliers} companies={companies} fechar={fechar} />
      )}
    </div>
  );
};

const PainelConciliar: React.FC<{
  movimento: FinancialRecord;
  sugestoes: Sugestao[];
  records: FinancialRecord[];
  setRecords: React.Dispatch<React.SetStateAction<FinancialRecord[]>>;
  suppliers: Supplier[];
  companies: Company[];
  fechar: () => void;
  abrirCompensacao?: (args: AbrirCompensacao) => void;
}> = ({ movimento: m, sugestoes, records, setRecords, suppliers, companies, fechar, abrirCompensacao }) => {
  const [busca, setBusca] = useState('');
  const [escolhido, setEscolhido] = useState<string | null>(sugestoes[0]?.record.id || null);
  /** O que fazer quando o valor do banco e o do lançamento não batem. */
  const [modo, setModo] = useState<'AJUSTAR' | 'MANTER' | 'COMPENSAR' | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const parteDe = (r: FinancialRecord) =>
    suppliers.find(s => s.id === r.supplier_id)?.name || companies.find(c => c.id === r.companyId)?.name || '';

  // Com busca, procura em todos os lançamentos soltos do mesmo sentido.
  const opcoes: FinancialRecord[] = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    if (!termo) return sugestoes.map(s => s.record);
    const dia = (m.paymentDate || m.dueDate || '').slice(0, 10);
    return records
      .filter(r => podeReceberMovimento(r) && Math.sign(r.amount) === Math.sign(m.amount))
      .filter(r => `${r.description} ${parteDe(r)} ${Math.abs(r.amount).toFixed(2)}`.toLowerCase().includes(termo))
      .sort((a, b) => Math.abs(Date.parse(dataDoLancamento(a)) - Date.parse(dia)) - Math.abs(Date.parse(dataDoLancamento(b)) - Date.parse(dia)))
      .slice(0, 10);
  }, [busca, sugestoes, records, m]);

  const alvo = records.find(r => r.id === escolhido) || null;
  const diferenca = alvo ? Math.round((m.amount - alvo.amount) * 100) / 100 : 0;
  const rateio = alvo ? temRateio(alvo) : false;
  // O banco pagou menos que o lançamento: o resto pode ter sido compensado.
  const podeCompensar = !!alvo && !!abrirCompensacao && Math.abs(m.amount) < Math.abs(alvo.amount);
  const modoEfetivo = modo ?? (rateio ? 'MANTER' : 'AJUSTAR');

  /** Liga a linha ao lançamento (já com o valor certo, se veio da compensação). */
  const ligar = async (lancamentoId: string, manter: boolean) => {
    const { data, error } = await supabase.rpc('conciliar_movimento', {
      p_linha: m.id, p_lancamento: lancamentoId, p_manter_valor: manter,
    });
    if (error) { setErro(mensagemDeErro(error)); return false; }
    const lanc = data?.lancamento ? comoLancamento(data.lancamento) : null;
    const dif = data?.diferenca ? comoLancamento(data.diferenca) : null;
    setRecords(prev => {
      let lista = prev.filter(r => r.id !== data?.removida);
      if (lanc) lista = lista.map(r => (r.id === lanc.id ? lanc : r));
      if (dif) lista = [dif, ...lista];
      return lista;
    });
    return true;
  };

  const conciliar = async () => {
    if (!alvo) return;
    setErro(null);
    if (diferenca !== 0 && modoEfetivo === 'COMPENSAR' && abrirCompensacao) {
      // Primeiro a compensação divide o lançamento; o resto fica igual ao PIX
      // e a linha é ligada a ele.
      abrirCompensacao({
        lancamento: alvo,
        valor: Math.abs(diferenca),
        data: m.paymentDate || m.dueDate,
        depois: async (atualizado) => { if (await ligar(atualizado.id, false)) fechar(); },
      });
      return;
    }
    setSalvando(true);
    const ok = await ligar(alvo.id, diferenca !== 0 && modoEfetivo === 'MANTER');
    setSalvando(false);
    if (ok) fechar();
  };

  return (
    <div className="border-t border-gray-100 bg-gray-50/60 px-4 py-4 space-y-3 rounded-b-xl">
      <div className="relative">
        <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
        <input value={busca} onChange={e => setBusca(e.target.value)} placeholder="Procurar outro lançamento pelo nome, fornecedor ou valor…"
          className="w-full pl-9 pr-3 py-2 border border-gray-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-1 focus:ring-mcsystem-500" />
      </div>

      {opcoes.length === 0 ? (
        <p className="text-sm text-gray-500">
          {busca ? 'Nenhum lançamento em aberto com esse nome.' : 'Nenhum lançamento parecido. Procure pelo nome ou use Classificar para registrar o movimento como novo.'}
        </p>
      ) : (
        <ul className="space-y-1.5">
          {opcoes.map(r => {
            const s = sugestoes.find(x => x.record.id === r.id);
            const dif = Math.round((m.amount - r.amount) * 100) / 100;
            return (
              <li key={r.id}>
                <label className={`flex items-center gap-3 px-3 py-2 rounded-lg border cursor-pointer ${escolhido === r.id ? 'border-mcsystem-500 bg-white' : 'border-transparent hover:bg-white'}`}>
                  <input type="radio" name={`alvo-${m.id}`} checked={escolhido === r.id} onChange={() => { setEscolhido(r.id); setModo(null); }} className="accent-mcsystem-500" />
                  <span className="w-20 text-sm tabular-nums text-gray-500">{fmtData(dataDoLancamento(r))}</span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm text-gray-900 truncate">{r.description}</span>
                    <span className="block text-xs text-gray-500 truncate">
                      {parteDe(r) || 'sem cliente/fornecedor'} · {r.status}
                      {s?.motivo === 'VALOR_IGUAL' && <span className="text-green-700"> · mesmo valor</span>}
                      {dif !== 0 && <span className="text-amber-700"> · diferença de {brl(Math.abs(dif))}</span>}
                    </span>
                  </span>
                  <span className={`w-28 text-right text-sm tabular-nums ${r.amount < 0 ? 'text-red-600' : 'text-green-700'}`}>{brl(r.amount)}</span>
                </label>
              </li>
            );
          })}
        </ul>
      )}

      {alvo && diferenca !== 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2.5 text-sm space-y-1.5">
          <p className="text-amber-900">O banco mostra <b>{brl(m.amount)}</b> e o lançamento tem <b>{brl(alvo.amount)}</b>.</p>
          {podeCompensar && (
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="radio" checked={modoEfetivo === 'COMPENSAR'} onChange={() => setModo('COMPENSAR')} className="accent-mcsystem-500" />
              <span>O resto ({brl(Math.abs(diferenca))}) foi <b>compensado</b> com recebimentos que alguém recebeu por fora (encontro de contas)</span>
            </label>
          )}
          <label className={`flex items-center gap-2 ${rateio ? 'opacity-50' : 'cursor-pointer'}`}>
            <input type="radio" disabled={rateio} checked={modoEfetivo === 'AJUSTAR'} onChange={() => setModo('AJUSTAR')} className="accent-mcsystem-500" />
            O lançamento passa a valer {brl(m.amount)}, o valor do banco
            {rateio && <span className="text-xs text-gray-500">(não dá: o lançamento tem rateio)</span>}
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="radio" checked={modoEfetivo === 'MANTER'} onChange={() => setModo('MANTER')} className="accent-mcsystem-500" />
            Manter {brl(alvo.amount)} e deixar a diferença de {brl(Math.abs(diferenca))} para classificar (juros, taxa)
          </label>
        </div>
      )}

      {erro && <p className="text-sm text-red-600">{erro}</p>}
      <div className="flex justify-end gap-2">
        <button onClick={fechar} className="px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-100 rounded-lg">Cancelar</button>
        <button onClick={conciliar} disabled={!alvo || salvando}
          className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-sm font-semibold bg-mcsystem-500 text-white hover:bg-mcsystem-400 disabled:opacity-50">
          {salvando ? <Loader2 size={14} className="animate-spin" /> : <Link2 size={14} />} {diferenca !== 0 && modoEfetivo === 'COMPENSAR' ? 'Compensar e conciliar' : 'Conciliar'}
        </button>
      </div>
    </div>
  );
};

const PainelClassificar: React.FC<{
  movimento: FinancialRecord;
  setRecords: React.Dispatch<React.SetStateAction<FinancialRecord[]>>;
  chartOfAccounts: ChartOfAccount[];
  suppliers: Supplier[];
  companies: Company[];
  fechar: () => void;
}> = ({ movimento: m, setRecords, chartOfAccounts, suppliers, companies, fechar }) => {
  const [rubrica, setRubrica] = useState(m.rubricId || '');
  const [parte, setParte] = useState(
    suppliers.find(s => s.id === m.supplier_id)?.name || companies.find(c => c.id === m.companyId)?.name || '',
  );
  const [naoOperacional, setNaoOperacional] = useState(!!m.non_operating);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  // Saída mostra primeiro as rubricas de custo e despesa; entrada, as de receita.
  const grupos = useMemo(() => {
    const porClasse = new Map<string, ChartOfAccount[]>();
    for (const c of chartOfAccounts) {
      const k = `${c.classificationCode}|${c.classificationName}`;
      if (!porClasse.has(k)) porClasse.set(k, []);
      porClasse.get(k)!.push(c);
    }
    const ehReceita = (k: string) => k.startsWith('1|');
    return [...porClasse.entries()]
      .sort(([a], [b]) => {
        const pa = (m.amount >= 0) === ehReceita(a) ? 0 : 1;
        const pb = (m.amount >= 0) === ehReceita(b) ? 0 : 1;
        return pa - pb || a.localeCompare(b, 'pt-BR', { numeric: true });
      })
      .map(([k, contas]) => ({
        nome: k.split('|')[1] || k,
        contas: contas.sort((a, b) => a.rubricName.localeCompare(b.rubricName, 'pt-BR')),
      }));
  }, [chartOfAccounts, m.amount]);

  const salvar = async () => {
    const conta = chartOfAccounts.find(c => c.id === rubrica);
    if (!conta && !naoOperacional) { setErro('Escolha a rubrica, ou marque que não é receita nem despesa.'); return; }
    const fornecedor = suppliers.find(s => s.name === parte.trim());
    const cliente = !fornecedor ? companies.find(c => c.name === parte.trim()) : undefined;
    const patch: Partial<FinancialRecord> = {
      rubricId: conta?.id,
      category: conta?.rubricName || (naoOperacional ? 'NÃO OPERACIONAL' : m.category),
      needsValidation: false,
      non_operating: naoOperacional,
      supplier_id: fornecedor?.id ?? m.supplier_id,
      companyId: cliente?.id ?? m.companyId,
    };
    setSalvando(true); setErro(null);
    const ok = await gravar(supabase.from('financial_records').update(patch).eq('id', m.id), 'classificar o movimento', msg => setErro(msg));
    setSalvando(false);
    if (!ok) return;
    setRecords(prev => prev.map(r => (r.id === m.id ? { ...r, ...patch } : r)));
    fechar();
  };

  return (
    <div className="border-t border-gray-100 bg-gray-50/60 px-4 py-4 space-y-3 rounded-b-xl">
      <p className="text-sm text-gray-600">Registra o movimento como ele está, sem ligar a outro lançamento.</p>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <label className="text-sm">
          <span className="block text-xs font-semibold text-gray-500 mb-1">Rubrica</span>
          <select value={rubrica} onChange={e => setRubrica(e.target.value)} disabled={naoOperacional}
            className="w-full border border-gray-200 rounded-lg px-3 py-2 bg-white disabled:bg-gray-100">
            <option value="">Escolha a rubrica…</option>
            {grupos.map(g => (
              <optgroup key={g.nome} label={g.nome}>
                {g.contas.map(c => <option key={c.id} value={c.id}>{c.rubricName}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <label className="text-sm">
          <span className="block text-xs font-semibold text-gray-500 mb-1">{m.amount < 0 ? 'Fornecedor' : 'Cliente'} (opcional)</span>
          <input value={parte} onChange={e => setParte(e.target.value)} list={`partes-${m.id}`} placeholder="Comece a digitar o nome…"
            className="w-full border border-gray-200 rounded-lg px-3 py-2 bg-white" />
          <datalist id={`partes-${m.id}`}>
            {(m.amount < 0 ? suppliers.map(s => s.name) : companies.map(c => c.name)).map(n => <option key={n} value={n} />)}
          </datalist>
        </label>
      </div>
      <label className="flex items-center gap-2 text-sm cursor-pointer">
        <input type="checkbox" checked={naoOperacional} onChange={e => setNaoOperacional(e.target.checked)} className="accent-mcsystem-500" />
        Não é receita nem despesa (transferência entre contas, aporte ou retirada de sócio): conta no saldo e fica fora do DRE
      </label>
      {erro && <p className="text-sm text-red-600">{erro}</p>}
      <div className="flex justify-end gap-2">
        <button onClick={fechar} className="px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-100 rounded-lg">Cancelar</button>
        <button onClick={salvar} disabled={salvando}
          className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-sm font-semibold bg-gray-800 text-white hover:bg-gray-700 disabled:opacity-50">
          {salvando ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />} Salvar
        </button>
      </div>
    </div>
  );
};
