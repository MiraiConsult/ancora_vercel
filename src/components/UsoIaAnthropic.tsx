/**
 * Gasto de IA da Anthropic por sistema, pelo uso de cada chave da API.
 * Mostra a divisão do mês; é ela que reparte a linha "API" da fatura do cartão.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Bot, RefreshCw } from 'lucide-react';
import { buscarUsoAnthropic } from '../services/kaivaaService';
import { UsoAnthropic, porSistema } from '../lib/usoIa';

const usd = (v: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(v || 0);
const pct = (v: number) => `${(v * 100).toFixed(1).replace('.', ',')}%`;
const mesDe = (d: Date) => d.toISOString().slice(0, 7);

export const UsoIaAnthropic: React.FC = () => {
  const [mes, setMes] = useState(mesDe(new Date()));
  const [dados, setDados] = useState<UsoAnthropic | null>(null);
  const [erro, setErro] = useState('');
  const [carregando, setCarregando] = useState(false);

  const carregar = async () => {
    setCarregando(true);
    setErro('');
    try { setDados(await buscarUsoAnthropic(mes)); }
    catch (e) { setDados(null); setErro((e as Error).message); }
    finally { setCarregando(false); }
  };
  useEffect(() => { carregar(); }, [mes]);

  const fatias = useMemo(() => (dados ? porSistema(dados) : []), [dados]);
  const semSistema = fatias.find(f => f.sistema === 'Sem sistema');

  return (
    <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
      <div className="px-5 py-4 border-b border-gray-100 flex items-center gap-3 font-bold text-gray-800">
        <Bot size={16} className="text-mcsystem-500" /> Gasto de IA por sistema
        <span className="text-xs font-normal text-gray-400">API da Anthropic, por chave</span>
        <input type="month" value={mes} max={mesDe(new Date())} onChange={e => e.target.value && setMes(e.target.value)}
          className="ml-auto text-sm font-normal border border-gray-200 rounded-lg px-2 py-1" />
        <button onClick={carregar} disabled={carregando} className="text-gray-400 hover:text-gray-700 disabled:opacity-50" title="Atualizar">
          <RefreshCw size={15} className={carregando ? 'animate-spin' : ''} />
        </button>
      </div>

      {erro && (
        <p className="px-5 py-6 text-sm text-red-600 flex items-start gap-2">
          <AlertTriangle size={16} className="mt-0.5 flex-shrink-0" /> {erro}
        </p>
      )}
      {!erro && !dados && <p className="px-5 py-10 text-center text-sm text-gray-400">Buscando na Anthropic…</p>}

      {dados && (
        <>
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-gray-500 uppercase text-[11px] tracking-wider">
              <tr>
                <th className="px-5 py-2.5 text-left font-semibold">Sistema / chave</th>
                <th className="px-5 py-2.5 text-right font-semibold">Uso no mês</th>
                <th className="px-5 py-2.5 text-right font-semibold">% do total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {fatias.length === 0 && (
                <tr><td colSpan={3} className="px-5 py-8 text-center text-gray-400">Nenhum uso de chave neste mês.</td></tr>
              )}
              {fatias.map(f => (
                <React.Fragment key={f.sistema}>
                  <tr className="bg-gray-50/50">
                    <td className={`px-5 py-2.5 font-semibold ${f.sistema === 'Sem sistema' ? 'text-amber-700' : 'text-gray-800'}`}>{f.sistema}</td>
                    <td className="px-5 py-2.5 text-right tabular-nums font-semibold">{usd(f.usd)}</td>
                    <td className="px-5 py-2.5 text-right tabular-nums font-semibold">{pct(f.pct)}</td>
                  </tr>
                  {f.chaves.map(c => (
                    <tr key={c.api_key_id}>
                      <td className="px-5 py-1.5 pl-9 text-gray-600">{c.nome}{c.status && c.status !== 'active' && <span className="ml-2 text-[11px] text-gray-400">{c.status}</span>}</td>
                      <td className="px-5 py-1.5 text-right tabular-nums text-gray-500">{usd(c.usd)}</td>
                      <td className="px-5 py-1.5 text-right tabular-nums text-gray-400">{pct(dados.total_usd > 0 ? c.usd / dados.total_usd : 0)}</td>
                    </tr>
                  ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>
          <p className="px-5 py-3 border-t border-gray-100 text-xs text-gray-500">
            Total cobrado no mês: {usd(dados.total_usd)}. O sistema é reconhecido pelo nome da chave
            {semSistema ? `; ${semSistema.chaves.length} chave(s) sem sistema — renomeie no console da Anthropic para o nome do sistema.` : '.'}
          </p>
        </>
      )}
    </div>
  );
};
