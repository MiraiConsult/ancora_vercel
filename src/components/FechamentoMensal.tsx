/**
 * Fechamento do mês, para analisar e mandar aos sócios.
 *
 * Junta o resultado (a mesma conta do DRE Gerencial, de lib/dre), o caixa de
 * cada conta, o movimento de clientes por sistema e o que ficou em atraso,
 * com os comentários de quem fecha. "Gerar PDF" imprime só o relatório: no
 * diálogo do navegador, escolher "Salvar como PDF".
 *
 * Os números são os do sistema na hora em que a tela abre. "Fechar o mês"
 * trava o que o DRE mostra daquele mês (valor, data, rubrica, rateio): quem
 * tentar mudar recebe o aviso do banco, e para corrigir é preciso reabrir.
 * Baixa e conciliação continuam valendo. O comentário e o fechamento ficam no
 * banco (tabela fechamentos), para todo mundo da empresa.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CalendarRange, FileDown, Info, Landmark, Lock, LockOpen, TrendingUp, Users } from 'lucide-react';
import { Bank, ChartOfAccount, Company, FinancialRecord, Product, RevenueType, Subscription } from '../types';
import { supabase } from '../lib/supabaseClient';
import { gravar } from '../lib/gravar';
import { dataDoLancamento } from '../lib/dataLancamento';
import { montarDRE, NoDRE } from '../lib/dre';
import { itensMensageriaDRE } from '../lib/mensageria';
import { projectSubscriptions } from '../lib/subscriptionProjection';
import { SystemOverride, shiftMes } from '../lib/clientMovement';
import {
  MESES_PT, atrasadosNoFim, caixaDoMes, clientesDoMes, mesParaFechar, nomeDoMes, ultimoDia,
} from '../lib/fechamento';
import { mesAtualISO } from '../lib/hoje';

interface Props {
  records: FinancialRecord[];
  banks: Bank[];
  chartOfAccounts: ChartOfAccount[];
  products: Product[];
  revenueTypes: RevenueType[];
  subscriptions: Subscription[];
  companies: Company[];
  tenantId?: string;
  /** Nome da empresa, se a lista de empresas do usuário não responder. */
  empresa?: string;
}

const brl = (v: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v || 0);
const num = (v: number) => (Math.abs(v) < 0.005 ? '–' : new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v));
const pct = (v: number) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1).replace('.', ',')}%`;
const variacao = (atual: number, antes: number) => (Math.abs(antes) < 0.005 ? null : (atual - antes) / Math.abs(antes));
const dataBR = (iso: string) => iso.slice(0, 10).split('-').reverse().join('/');
const tomValor = (v: number) => (v < -0.005 ? 'text-red-600' : '');

const CSS_IMPRESSAO = `
.fechamento-impressao { display: none; }
@media print {
  @page { size: A4; margin: 12mm; }
  html, body { height: auto !important; overflow: visible !important; background: #fff !important; }
  body > *:not(.fechamento-impressao) { display: none !important; }
  .fechamento-impressao { display: block !important; }
  .fechamento-impressao * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .fechamento-bloco { break-inside: avoid; }
}`;

export const FechamentoMensal: React.FC<Props> = ({
  records, banks, chartOfAccounts, products, revenueTypes, subscriptions, companies, tenantId, empresa,
}) => {
  const [mes, setMes] = useState(mesParaFechar());
  const [nomeEmpresa, setNomeEmpresa] = useState(empresa || '');
  const [overrides, setOverrides] = useState<SystemOverride[]>([]);
  const chaveComentario = `fechamento:${tenantId || 'default'}:${mes}`;
  const [comentario, setComentario] = useState('');
  /** Quando o mês foi fechado (nulo: aberto). */
  const [fechadoEm, setFechadoEm] = useState<string | null>(null);
  const [carregado, setCarregado] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  /** O comentário como está no banco: só grava quando o texto difere dele. */
  const gravado = useRef('');

  // Comentário e situação do mês vêm do banco. Antes o comentário ficava só
  // no navegador de quem escreveu; o que estiver lá entra como ponto de
  // partida quando o banco ainda não tem nada para o mês.
  useEffect(() => {
    if (!tenantId) return;
    let vivo = true;
    setCarregado(false);
    supabase.from('fechamentos').select('comentario, fechado_em')
      .eq('tenant_id', tenantId).eq('mes', mes).maybeSingle()
      .then(({ data, error }) => {
        if (!vivo) return;
        if (error) console.warn('fechamentos:', error.message);
        let doNavegador = '';
        try { doNavegador = localStorage.getItem(chaveComentario) || ''; } catch { /* sem armazenamento */ }
        gravado.current = data?.comentario || '';
        setComentario(data?.comentario || doNavegador);
        setFechadoEm(data?.fechado_em || null);
        setCarregado(true);
      });
    return () => { vivo = false; };
  }, [tenantId, mes, chaveComentario]);

  // Grava o comentário um segundo depois de a pessoa parar de digitar.
  useEffect(() => {
    if (!tenantId || !carregado || fechadoEm || comentario === gravado.current) return;
    const espera = setTimeout(async () => {
      const texto = comentario;
      const { error } = await supabase.from('fechamentos')
        .upsert({ tenant_id: tenantId, mes, comentario: texto }, { onConflict: 'tenant_id,mes' });
      if (error) { console.warn('comentário do fechamento:', error.message); return; }
      gravado.current = texto;
      try { localStorage.removeItem(chaveComentario); } catch { /* sem armazenamento */ }
    }, 1000);
    return () => clearTimeout(espera);
  }, [comentario, tenantId, mes, carregado, fechadoEm, chaveComentario]);

  const aClassificar = useMemo(
    () => records.filter(r => r.needsValidation && dataDoLancamento(r).startsWith(mes)).length,
    [records, mes],
  );

  const fecharMes = async () => {
    if (!tenantId || ocupado) return;
    const aviso = aClassificar > 0
      ? `\n\nAtenção: há ${aClassificar} lançamento(s) deste mês ainda a classificar. Depois de fechado, só dá para classificar reabrindo.`
      : '';
    if (!window.confirm(
      `Fechar ${nomeDoMes(mes).toLowerCase()}?\n\nNinguém poderá criar, apagar nem mudar valor, data, rubrica ou rateio dos lançamentos deste mês. ` +
      `Dar baixa e conciliar continuam funcionando. Você pode reabrir depois.${aviso}`,
    )) return;
    setOcupado(true);
    const ok = await gravar(
      supabase.from('fechamentos').upsert(
        { tenant_id: tenantId, mes, comentario, fechado_em: new Date().toISOString() },
        { onConflict: 'tenant_id,mes' },
      ),
      'fechar o mês',
    );
    if (ok) { gravado.current = comentario; setFechadoEm(new Date().toISOString()); }
    setOcupado(false);
  };

  const reabrirMes = async () => {
    if (!tenantId || ocupado) return;
    if (!window.confirm(`Reabrir ${nomeDoMes(mes).toLowerCase()}? Os lançamentos do mês voltam a poder ser alterados.`)) return;
    setOcupado(true);
    const ok = await gravar(
      supabase.from('fechamentos').update({ fechado_em: null }).eq('tenant_id', tenantId).eq('mes', mes),
      'reabrir o mês',
    );
    if (ok) setFechadoEm(null);
    setOcupado(false);
  };

  useEffect(() => {
    if (!tenantId) return;
    let vivo = true;
    supabase.rpc('my_tenants').then(({ data }) => {
      const t = (data || []).find((x: any) => x.id === tenantId);
      if (vivo && t?.name) setNomeEmpresa(t.name);
    });
    // Ajustes manuais da lista de clientes: os mesmos da tela de Clientes.
    supabase.from('client_system_overrides').select('client_id, system, entry_date, exit_date, monthly_value, status')
      .eq('tenant_id', tenantId)
      .then(({ data, error }) => {
        if (error) { console.warn('client_system_overrides:', error.message); return; }
        if (vivo) setOverrides((data || []) as SystemOverride[]);
      });
    return () => { vivo = false; };
  }, [tenantId]);

  const anterior = shiftMes(mes, -1);
  const ano = mes.slice(0, 4);
  const mesesDoAno = useMemo(() => {
    const n = Number(mes.slice(5));
    return Array.from({ length: n }, (_, i) => `${ano}-${String(i + 1).padStart(2, '0')}`);
  }, [mes, ano]);

  // ---- Resultado: a mesma conta do DRE Gerencial ----
  const dre = useMemo(() => {
    const validos = records.filter(r => !r.needsValidation);
    const atual = mesAtualISO();
    const previstos = mes >= atual
      ? projectSubscriptions(subscriptions, records, { fromMonth: atual, toMonth: mes })
      : [];
    return montarDRE({
      records: [...validos, ...previstos],
      chartOfAccounts, products, revenueTypes,
      itensMensageria: itensMensageriaDRE(validos),
      primaryKeys: [...new Set([...mesesDoAno, anterior])],
    });
  }, [records, subscriptions, chartOfAccounts, products, revenueTypes, mesesDoAno, anterior, mes]);

  const soma = (no: NoDRE | { values: Record<string, number> }, chaves: string[]) =>
    chaves.reduce((a, k) => a + (no.values[k] || 0), 0);
  const receitaNo = (k: string) => dre.hierarchy.filter(c => c.code === '1').reduce((a, c) => a + (c.values[k] || 0), 0);
  const resumo = {
    receita: receitaNo(mes), receitaAntes: receitaNo(anterior),
    resultado: dre.netResult[mes] || 0, resultadoAntes: dre.netResult[anterior] || 0,
    resultadoAno: mesesDoAno.reduce((a, k) => a + (dre.netResult[k] || 0), 0),
    receitaAno: mesesDoAno.reduce((a, k) => a + receitaNo(k), 0),
  };
  const margem = resumo.receita > 0 ? resumo.resultado / resumo.receita : null;

  /** Linhas do DRE no relatório: classificação e o nível abaixo, sem linhas zeradas. */
  const linhasDRE = useMemo(() => {
    const temValor = (no: NoDRE) => [mes, anterior, ...mesesDoAno].some(k => Math.abs(no.values[k] || 0) > 0.005);
    return dre.hierarchy.filter(temValor).map(cls => ({
      cls, filhos: (cls.children || []).filter(temValor),
    }));
  }, [dre, mes, anterior, mesesDoAno]);

  // ---- Caixa, clientes, atrasos ----
  const caixa = useMemo(() => caixaDoMes(records, banks, mes), [records, banks, mes]);
  const clientes = useMemo(
    () => clientesDoMes(records, subscriptions, products, chartOfAccounts, overrides, mes),
    [records, subscriptions, products, chartOfAccounts, overrides, mes],
  );
  const atrasos = useMemo(() => atrasadosNoFim(records, products, mes), [records, products, mes]);
  const totalAtraso = atrasos.reduce((a, x) => a + (Number(x.record.amount) || 0), 0);
  const geral = clientes.find(c => c.key === 'GERAL');
  const nomeCliente = (id: string) => companies.find(c => c.id === id)?.name || 'Cliente sem cadastro';

  const gerarPDF = () => {
    const titulo = document.title;
    document.title = `Fechamento ${nomeEmpresa || ''} ${MESES_PT[Number(mes.slice(5)) - 1]} ${ano}`.replace(/\s+/g, ' ').trim();
    window.print();
    document.title = titulo;
  };

  const relatorio = (impressao: boolean) => (
    <div className={impressao ? 'text-[11px] text-gray-800 space-y-5' : 'space-y-6'}>
      {/* Cabeçalho */}
      <div className={`flex items-end justify-between border-b-2 border-mcsystem-500 pb-3 ${impressao ? '' : 'hidden'}`}>
        <div>
          <p className="text-[10px] uppercase tracking-widest text-gray-500">Fechamento mensal</p>
          <h1 className="text-2xl font-bold text-gray-900">{nomeDoMes(mes)}</h1>
          <p className="text-sm text-gray-600">{nomeEmpresa}</p>
        </div>
        <div className="text-right">
          <img src="/logo-color.png" alt="MirAI" className="h-8 ml-auto mb-1" />
          <p className="text-[10px] text-gray-500">
            Gerado em {new Date().toLocaleDateString('pt-BR')}<br />
            {fechadoEm ? `Mês fechado em ${new Date(fechadoEm).toLocaleDateString('pt-BR')}` : 'Números do sistema nesta data (mês aberto)'}
          </p>
        </div>
      </div>

      {/* Resumo */}
      <div className={`grid gap-3 fechamento-bloco ${impressao ? 'grid-cols-5' : 'grid-cols-2 lg:grid-cols-5'}`}>
        <Kpi titulo="Receita" valor={brl(resumo.receita)} v={variacao(resumo.receita, resumo.receitaAntes)} impressao={impressao} />
        <Kpi titulo="Resultado" valor={brl(resumo.resultado)} v={variacao(resumo.resultado, resumo.resultadoAntes)}
          tom={resumo.resultado < 0 ? 'text-red-600' : 'text-green-700'} impressao={impressao}
          extra={margem !== null ? `margem ${(margem * 100).toFixed(1).replace('.', ',')}%` : undefined} />
        <Kpi titulo={`Resultado ${ano}`} valor={brl(resumo.resultadoAno)} impressao={impressao}
          tom={resumo.resultadoAno < 0 ? 'text-red-600' : 'text-green-700'}
          extra={`receita no ano ${brl(resumo.receitaAno)}`} />
        <Kpi titulo="Caixa no fim do mês" valor={brl(caixa.total.final)} v={variacao(caixa.total.final, caixa.total.inicial)} impressao={impressao}
          extra={`início do mês ${brl(caixa.total.inicial)}`} />
        <Kpi titulo="Clientes ativos" valor={String(geral?.ativos ?? 0)} impressao={impressao}
          extra={geral ? `${geral.novos.length + geral.voltaram.length} entraram · ${geral.sairam.length} saíram` : undefined} />
      </div>

      {/* Resultado */}
      <Secao titulo="Resultado do mês" icone={<TrendingUp size={16} />} impressao={impressao}
        nota="Mesma conta do DRE Gerencial: acordos pela parte da Mirai, mensageria no mês de consumo, sem aportes nem transferências.">
        <table className="w-full">
          <thead>
            <tr className="text-[10px] uppercase tracking-wider text-gray-500 border-b border-gray-200">
              <th className="text-left py-2 px-3 font-semibold">Linha</th>
              <th className="text-right py-2 px-3 font-semibold">{MESES_PT[Number(mes.slice(5)) - 1]}</th>
              <th className="text-right py-2 px-3 font-semibold">{MESES_PT[Number(anterior.slice(5)) - 1]}</th>
              <th className="text-right py-2 px-3 font-semibold">Variação</th>
              <th className="text-right py-2 px-3 font-semibold">Acumulado {ano}</th>
            </tr>
          </thead>
          <tbody>
            {linhasDRE.map(({ cls, filhos }) => (
              <React.Fragment key={cls.key || cls.code}>
                <LinhaDRE nome={cls.name} atual={cls.values[mes] || 0} antes={cls.values[anterior] || 0}
                  ano={soma(cls, mesesDoAno)} forte />
                {filhos.map(f => (
                  <LinhaDRE key={`${cls.key}-${f.code}`} nome={f.name} atual={f.values[mes] || 0}
                    antes={f.values[anterior] || 0} ano={soma(f, mesesDoAno)} />
                ))}
              </React.Fragment>
            ))}
            <LinhaDRE nome="RESULTADO" atual={resumo.resultado} antes={resumo.resultadoAntes} ano={resumo.resultadoAno} forte total />
          </tbody>
        </table>
      </Secao>

      {/* Caixa */}
      <Secao titulo="Caixa" icone={<Landmark size={16} />} impressao={impressao}
        nota="Pela data de pagamento, como a Evolução do Caixa. Transferência entre contas aparece como saída numa e entrada na outra.">
        <table className="w-full">
          <thead>
            <tr className="text-[10px] uppercase tracking-wider text-gray-500 border-b border-gray-200">
              <th className="text-left py-2 px-3 font-semibold">Conta</th>
              <th className="text-right py-2 px-3 font-semibold">Saldo em {dataBR(`${mes}-01`)}</th>
              <th className="text-right py-2 px-3 font-semibold">Entradas</th>
              <th className="text-right py-2 px-3 font-semibold">Saídas</th>
              <th className="text-right py-2 px-3 font-semibold">Saldo em {dataBR(ultimoDia(mes))}</th>
            </tr>
          </thead>
          <tbody>
            {[...caixa.contas, caixa.total].map(c => (
              <tr key={c.bankId} className={`border-b border-gray-100 ${c.bankId === 'TOTAL' ? 'font-bold bg-gray-50' : ''}`}>
                <td className="py-1.5 px-3">{c.nome}</td>
                <td className={`py-1.5 px-3 text-right tabular-nums ${tomValor(c.inicial)}`}>{num(c.inicial)}</td>
                <td className="py-1.5 px-3 text-right tabular-nums text-green-700">{num(c.entradas)}</td>
                <td className="py-1.5 px-3 text-right tabular-nums text-red-600">{num(c.saidas)}</td>
                <td className={`py-1.5 px-3 text-right tabular-nums ${tomValor(c.final)}`}>{num(c.final)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Secao>

      {/* Clientes */}
      <Secao titulo="Clientes e receita por sistema" icone={<Users size={16} />} impressao={impressao}
        nota="Cliente ativo é quem teve receita no mês (mensageria e ads não contam). Acordo não é cliente. Receita sem acordo, pelo mês do DRE.">
        <table className="w-full">
          <thead>
            <tr className="text-[10px] uppercase tracking-wider text-gray-500 border-b border-gray-200">
              <th className="text-left py-2 px-3 font-semibold">Sistema</th>
              <th className="text-right py-2 px-3 font-semibold">Ativos</th>
              <th className="text-right py-2 px-3 font-semibold">Entraram</th>
              <th className="text-right py-2 px-3 font-semibold">Saíram</th>
              <th className="text-right py-2 px-3 font-semibold">Receita {MESES_PT[Number(anterior.slice(5)) - 1].slice(0, 3).toLowerCase()}</th>
              <th className="text-right py-2 px-3 font-semibold">Receita {MESES_PT[Number(mes.slice(5)) - 1].slice(0, 3).toLowerCase()}</th>
            </tr>
          </thead>
          <tbody>
            {clientes.map(c => (
              <tr key={c.key} className={`border-b border-gray-100 ${c.key === 'GERAL' ? 'font-bold bg-gray-50' : ''}`}>
                <td className="py-1.5 px-3">{c.key === 'GERAL' ? 'Empresa toda' : c.nome}</td>
                <td className="py-1.5 px-3 text-right tabular-nums">{c.ativos} <span className="text-gray-400 font-normal">(eram {c.ativosAntes})</span></td>
                <td className="py-1.5 px-3 text-right tabular-nums text-green-700">{c.novos.length + c.voltaram.length || '–'}</td>
                <td className="py-1.5 px-3 text-right tabular-nums text-red-600">{c.sairam.length || '–'}</td>
                <td className="py-1.5 px-3 text-right tabular-nums">{num(c.receitaAntes)}</td>
                <td className="py-1.5 px-3 text-right tabular-nums">{num(c.receita)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {geral && (geral.novos.length + geral.voltaram.length + geral.sairam.length > 0) && (
          <div className={`grid gap-4 px-3 pt-3 ${impressao ? 'grid-cols-2' : 'md:grid-cols-2'}`}>
            <ListaNomes titulo="Entraram" tom="text-green-700"
              nomes={[...geral.novos.map(nomeCliente), ...geral.voltaram.map(id => `${nomeCliente(id)} (voltou)`)]} />
            <ListaNomes titulo="Saíram" tom="text-red-600" nomes={geral.sairam.map(nomeCliente)} />
          </div>
        )}
      </Secao>

      {/* Atrasos */}
      <Secao titulo={`Em atraso em ${dataBR(ultimoDia(mes))}`} icone={<AlertTriangle size={16} />} impressao={impressao}
        nota="Receitas vencidas e não recebidas até o último dia do mês (o que foi pago depois conta como atraso deste mês). Sem acordos.">
        {atrasos.length === 0 ? (
          <p className="px-3 py-2 text-gray-500">Nada em atraso no fim do mês.</p>
        ) : (
          <>
            <p className="px-3 pb-2 text-gray-700">
              <b>{brl(totalAtraso)}</b> em {atrasos.length} cobrança(s) de {new Set(atrasos.map(a => a.record.companyId || a.record.id)).size} cliente(s).
            </p>
            <table className="w-full">
              <thead>
                <tr className="text-[10px] uppercase tracking-wider text-gray-500 border-b border-gray-200">
                  <th className="text-left py-2 px-3 font-semibold">Cliente</th>
                  <th className="text-left py-2 px-3 font-semibold">Cobrança</th>
                  <th className="text-right py-2 px-3 font-semibold">Vencimento</th>
                  <th className="text-right py-2 px-3 font-semibold">Dias</th>
                  <th className="text-right py-2 px-3 font-semibold">Valor</th>
                </tr>
              </thead>
              <tbody>
                {atrasos.slice(0, 15).map(a => (
                  <tr key={a.record.id} className="border-b border-gray-100">
                    <td className="py-1.5 px-3">{a.record.companyId ? nomeCliente(a.record.companyId) : '—'}</td>
                    <td className="py-1.5 px-3 text-gray-600 truncate max-w-[260px]">{a.record.description}</td>
                    <td className="py-1.5 px-3 text-right tabular-nums">{dataBR(a.vencimento)}</td>
                    <td className="py-1.5 px-3 text-right tabular-nums">{a.dias}</td>
                    <td className="py-1.5 px-3 text-right tabular-nums">{num(Number(a.record.amount) || 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {atrasos.length > 15 && <p className="px-3 pt-2 text-gray-500">E mais {atrasos.length - 15} cobrança(s) menores.</p>}
          </>
        )}
      </Secao>

      {/* Comentários */}
      {impressao ? (
        comentario.trim() && (
          <Secao titulo="Comentários" icone={<Info size={16} />} impressao>
            <p className="px-3 whitespace-pre-wrap leading-relaxed">{comentario}</p>
          </Secao>
        )
      ) : (
        <Secao titulo="Comentários para os sócios" icone={<Info size={16} />} impressao={false}
          nota={fechadoEm ? 'Entra no PDF. Mês fechado: reabra para mudar o comentário.' : 'Entra no PDF. Fica gravado no sistema, para todos da empresa.'}>
          <div className="px-3">
            <textarea value={comentario} onChange={e => setComentario(e.target.value)} rows={6}
              readOnly={!!fechadoEm} disabled={!carregado}
              placeholder="O que explica o resultado do mês, o que preocupa, o que vem pela frente…"
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-mcsystem-300 read-only:bg-gray-50 read-only:text-gray-600" />
          </div>
        </Secao>
      )}
    </div>
  );

  return (
    <div className="space-y-6">
      <style>{CSS_IMPRESSAO}</style>

      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-gray-800">Fechamento de {nomeDoMes(mes).toLowerCase()}</h2>
          <p className="text-sm text-gray-500">Resultado, caixa e clientes do mês, para analisar e enviar aos sócios.</p>
        </div>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2 px-3 py-2 text-sm border border-gray-200 rounded-lg bg-white">
            <CalendarRange size={16} className="text-mcsystem-500" />
            <input type="month" value={mes} onChange={e => e.target.value && setMes(e.target.value)} className="outline-none bg-transparent" />
          </label>
          {tenantId && carregado && (fechadoEm ? (
            <button onClick={reabrirMes} disabled={ocupado}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold border border-gray-300 text-gray-700 bg-white rounded-lg hover:bg-gray-50 disabled:opacity-50">
              <LockOpen size={16} /> Reabrir mês
            </button>
          ) : (
            <button onClick={fecharMes} disabled={ocupado}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold border border-mcsystem-500 text-mcsystem-700 bg-white rounded-lg hover:bg-mcsystem-50 disabled:opacity-50">
              <Lock size={16} /> Fechar mês
            </button>
          ))}
          <button onClick={gerarPDF}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold bg-mcsystem-500 text-white rounded-lg shadow-sm hover:bg-mcsystem-400">
            <FileDown size={16} /> Gerar PDF
          </button>
        </div>
      </div>

      {fechadoEm ? (
        <div className="flex items-start gap-2 px-4 py-3 rounded-lg border border-mcsystem-200 bg-mcsystem-50 text-sm text-mcsystem-700">
          <Lock size={16} className="mt-0.5 flex-shrink-0" />
          <p>
            <b>Mês fechado em {new Date(fechadoEm).toLocaleDateString('pt-BR')}.</b> Valor, data, rubrica e rateio dos lançamentos
            deste mês estão travados. Baixa e conciliação continuam valendo; para corrigir, reabra o mês.
          </p>
        </div>
      ) : aClassificar > 0 && (
        <div className="flex items-start gap-2 px-4 py-3 rounded-lg border border-amber-200 bg-amber-50 text-sm text-amber-800">
          <AlertTriangle size={16} className="mt-0.5 flex-shrink-0" />
          <p>Há <b>{aClassificar}</b> lançamento(s) deste mês a classificar. Eles ficam fora do resultado até serem classificados.</p>
        </div>
      )}

      {relatorio(false)}

      {createPortal(<div className="fechamento-impressao">{relatorio(true)}</div>, document.body)}
    </div>
  );
};

const Kpi: React.FC<{ titulo: string; valor: string; v?: number | null; extra?: string; tom?: string; impressao: boolean }> = ({
  titulo, valor, v, extra, tom = 'text-gray-900', impressao,
}) => (
  <div className={`bg-white border border-gray-200 rounded-xl ${impressao ? 'p-2.5' : 'p-4 shadow-sm'}`}>
    <p className="text-[10px] uppercase tracking-wider text-gray-500 font-semibold">{titulo}</p>
    <p className={`${impressao ? 'text-base' : 'text-xl'} font-bold tabular-nums ${tom}`}>{valor}</p>
    {v !== undefined && v !== null && (
      <p className={`text-[10px] font-semibold ${v >= 0 ? 'text-green-700' : 'text-red-600'}`}>{pct(v)} sobre o mês anterior</p>
    )}
    {extra && <p className="text-[10px] text-gray-500">{extra}</p>}
  </div>
);

const Secao: React.FC<{ titulo: string; icone: React.ReactNode; nota?: string; impressao: boolean; children: React.ReactNode }> = ({
  titulo, icone, nota, impressao, children,
}) => (
  <section className={`fechamento-bloco bg-white border border-gray-200 rounded-xl ${impressao ? 'py-2' : 'py-3 shadow-sm'}`}>
    <h3 className="flex items-center gap-2 px-3 pb-2 font-bold text-gray-800 text-sm">
      <span className="text-mcsystem-500">{icone}</span>{titulo}
    </h3>
    <div className={impressao ? '' : 'overflow-x-auto text-sm'}>{children}</div>
    {nota && <p className="px-3 pt-2 text-[10px] text-gray-500">{nota}</p>}
  </section>
);

const LinhaDRE: React.FC<{ nome: string; atual: number; antes: number; ano: number; forte?: boolean; total?: boolean }> = ({
  nome, atual, antes, ano, forte, total,
}) => {
  const v = variacao(atual, antes);
  return (
    <tr className={`border-b border-gray-100 ${forte ? 'font-semibold text-gray-900' : 'text-gray-600'} ${total ? 'bg-gray-50 font-bold' : ''}`}>
      <td className={`py-1.5 px-3 ${forte ? '' : 'pl-7'}`}>{nome}</td>
      <td className={`py-1.5 px-3 text-right tabular-nums ${tomValor(atual)}`}>{num(atual)}</td>
      <td className={`py-1.5 px-3 text-right tabular-nums ${tomValor(antes)}`}>{num(antes)}</td>
      <td className="py-1.5 px-3 text-right tabular-nums text-gray-500">{v === null ? '–' : pct(v)}</td>
      <td className={`py-1.5 px-3 text-right tabular-nums ${tomValor(ano)}`}>{num(ano)}</td>
    </tr>
  );
};

const ListaNomes: React.FC<{ titulo: string; nomes: string[]; tom: string }> = ({ titulo, nomes, tom }) => (
  <div>
    <p className={`text-[11px] font-bold uppercase tracking-wider ${tom}`}>{titulo} ({nomes.length})</p>
    <p className="text-gray-700 leading-relaxed">{nomes.length ? nomes.join(' · ') : '—'}</p>
  </div>
);
