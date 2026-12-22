/**
 * Repasses do MDT aos credores: o que a Mirai ainda precisa repassar e o que
 * vem pela frente. Os dados vêm do Kaivaa (função kaivaa-repasses); o extrato
 * do Asaas, que o Ancóra já tem, confere se cada PIX disparado saiu mesmo.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, Handshake, RefreshCw, Send } from 'lucide-react';
import { FinancialRecord } from '../types';
import { buscarRepassesMdt } from '../services/kaivaaService';
import {
  RepassesKaivaa, porCredor, previstoPorMes, semNoExtrato, totaisPorTipo,
} from '../lib/repassesMdt';
import { mesAtualISO } from '../lib/hoje';

const MESES = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
const brl = (v: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v || 0);
const rotuloMes = (m: string) => `${MESES[Number(m.slice(5)) - 1]}/${m.slice(2, 4)}`;

interface Props { records: FinancialRecord[] }

export const RepassesMdt: React.FC<Props> = ({ records }) => {
  const [dados, setDados] = useState<RepassesKaivaa | null>(null);
  const [erro, setErro] = useState('');
  const [carregando, setCarregando] = useState(false);

  const carregar = async () => {
    setCarregando(true);
    setErro('');
    try { setDados(await buscarRepassesMdt()); }
    catch (e) { setErro((e as Error).message); }
    finally { setCarregando(false); }
  };
  useEffect(() => { carregar(); }, []);

  const mesAtual = mesAtualISO();
  const idsNoExtrato = useMemo(
    () => new Set(records.map(r => r.asaas_transfer_id).filter(Boolean) as string[]), [records]);

  const resumo = useMemo(() => {
    if (!dados) return null;
    const totais = totaisPorTipo(dados.linhas);
    return {
      totais,
      credores: porCredor(dados.linhas),
      meses: previstoPorMes(dados.linhas),
      sumidos: semNoExtrato(dados.transferencias, idsNoExtrato),
    };
  }, [dados, idsNoExtrato]);

  return (
    <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
      <div className="px-5 py-4 border-b border-gray-100 flex items-center gap-2 font-bold text-gray-800">
        <Handshake size={16} className="text-mcsystem-500" /> Repasses aos credores
        <span className="text-xs font-normal text-gray-400">direto do Kaivaa</span>
        <button onClick={carregar} disabled={carregando}
          className="ml-auto text-gray-400 hover:text-gray-700 disabled:opacity-50" title="Atualizar">
          <RefreshCw size={15} className={carregando ? 'animate-spin' : ''} />
        </button>
      </div>

      {erro && (
        <p className="px-5 py-6 text-sm text-red-600 flex items-start gap-2">
          <AlertTriangle size={16} className="mt-0.5 flex-shrink-0" /> {erro}
        </p>
      )}
      {!erro && !resumo && <p className="px-5 py-10 text-center text-sm text-gray-400">Buscando no Kaivaa…</p>}

      {resumo && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 p-5">
            <Card titulo="A repassar já" valor={resumo.totais.a_repassar.valor + resumo.totais.falhou.valor}
              nota={`${resumo.totais.a_repassar.qtd + resumo.totais.falhou.qtd} PIX · devedor já pagou`}
              tom={resumo.totais.a_repassar.valor + resumo.totais.falhou.valor > 0 ? 'amarelo' : 'neutro'} icon={<Send size={14} />} />
            <Card titulo="Em trânsito" valor={resumo.totais.em_transito.valor}
              nota={`${resumo.totais.em_transito.qtd} PIX enviados`} icon={<Clock size={14} />} />
            <Card titulo="Falharam" valor={resumo.totais.falhou.valor}
              nota={`${resumo.totais.falhou.qtd} PIX`} tom={resumo.totais.falhou.qtd ? 'vermelho' : 'neutro'}
              icon={<AlertTriangle size={14} />} />
            <Card titulo="Previsto" valor={resumo.totais.previsto.valor}
              nota={`${resumo.totais.previsto.qtd} parcelas a vencer`} tom="azul" icon={<Clock size={14} />} />
            <Card titulo="Já repassado" valor={resumo.totais.repassado.valor}
              nota={`${resumo.totais.repassado.qtd} PIX concluídos`} tom="verde" icon={<CheckCircle2 size={14} />} />
          </div>

          {resumo.sumidos.length > 0 && (
            <p className="mx-5 mb-4 px-3 py-2 rounded-lg bg-amber-50 text-amber-800 text-xs flex items-start gap-2">
              <AlertTriangle size={14} className="mt-0.5 flex-shrink-0" />
              {resumo.sumidos.length} PIX ({brl(resumo.sumidos.reduce((a, t) => a + t.valor_cents / 100, 0))}) que o Kaivaa
              diz ter enviado ainda não aparecem no extrato do Asaas aqui: {resumo.sumidos.slice(0, 3)
                .map(t => `${t.credor} ${brl(t.valor_cents / 100)}`).join(', ')}
              {resumo.sumidos.length > 3 ? '…' : ''}. Se o extrato já sincronizou, o PIX não saiu.
            </p>
          )}

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 px-5 pb-5">
            <div className="border border-gray-100 rounded-lg overflow-hidden">
              <div className="px-4 py-2.5 bg-gray-50 text-[11px] uppercase tracking-wider text-gray-500 font-semibold">Por credor</div>
              <div className="max-h-[360px] overflow-auto">
                <table className="w-full text-sm">
                  <thead className="text-gray-400 text-[11px] uppercase">
                    <tr>
                      <th className="px-4 py-2 text-left font-semibold">Credor</th>
                      <th className="px-3 py-2 text-right font-semibold">A repassar</th>
                      <th className="px-3 py-2 text-right font-semibold">Previsto</th>
                      <th className="px-3 py-2 text-right font-semibold">Repassado</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {resumo.credores.map(c => (
                      <tr key={c.credor} className="hover:bg-gray-50/70">
                        <td className="px-4 py-2 text-gray-800">
                          {c.credor}
                          {c.totais.atrasado.qtd > 0 && (
                            <span className="ml-2 text-[11px] text-red-500">{c.totais.atrasado.qtd} atrasada(s)</span>
                          )}
                        </td>
                        <td className={`px-3 py-2 text-right tabular-nums font-semibold ${c.aReceber > 0 ? 'text-amber-700' : 'text-gray-300'}`}>
                          {c.aReceber > 0 ? brl(c.aReceber) : '—'}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-blue-600">{brl(c.totais.previsto.valor)}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-green-700">{brl(c.totais.repassado.valor + c.totais.em_transito.valor)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="border border-gray-100 rounded-lg overflow-hidden">
              <div className="px-4 py-2.5 bg-gray-50 text-[11px] uppercase tracking-wider text-gray-500 font-semibold">
                Previsto por mês de vencimento
              </div>
              <div className="max-h-[360px] overflow-auto">
                <table className="w-full text-sm">
                  <tbody className="divide-y divide-gray-100">
                    {resumo.meses.map(m => (
                      <tr key={m.mes} className="hover:bg-gray-50/70">
                        <td className={`px-4 py-2 ${m.mes < mesAtual ? 'text-red-500' : 'text-gray-700'}`}>
                          {rotuloMes(m.mes)}{m.mes < mesAtual && ' · vencidas'}
                        </td>
                        <td className="px-3 py-2 text-right text-xs text-gray-400">{m.qtd} parcela(s)</td>
                        <td className="px-4 py-2 text-right tabular-nums font-semibold text-blue-600">{brl(m.valor)}</td>
                      </tr>
                    ))}
                    {resumo.meses.length === 0 && (
                      <tr><td className="px-4 py-8 text-center text-gray-400">Nenhuma parcela a vencer.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <p className="px-5 py-3 border-t border-gray-100 text-xs text-gray-500">
            Previsto = 80% de cada parcela a vencer; só vira repasse quando o devedor paga.
            Parcelas vencidas e não pagas ({resumo.totais.atrasado.qtd}, {brl(resumo.totais.atrasado.valor)} de repasse) não entram no previsto.
            Atualizado em {new Date(dados!.gerado_em).toLocaleString('pt-BR')}.
          </p>
        </>
      )}
    </div>
  );
};

const TONS: Record<string, string> = {
  neutro: 'text-gray-800', amarelo: 'text-amber-700', vermelho: 'text-red-600', azul: 'text-blue-600', verde: 'text-green-700',
};

const Card: React.FC<{ titulo: string; valor: number; nota: string; tom?: string; icon: React.ReactNode }> =
  ({ titulo, valor, nota, tom = 'neutro', icon }) => (
    <div className="rounded-lg border border-gray-100 p-3">
      <div className="text-[11px] uppercase tracking-wider text-gray-400 font-semibold flex items-center gap-1.5">{icon}{titulo}</div>
      <div className={`mt-1 text-lg font-bold tabular-nums ${TONS[tom]}`}>{brl(valor)}</div>
      <div className="text-[11px] text-gray-400">{nota}</div>
    </div>
  );
