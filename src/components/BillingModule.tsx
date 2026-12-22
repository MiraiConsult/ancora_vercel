import React, { useState, useMemo, useRef, useEffect } from 'react';
import { Company, Product, FinancialRecord, Subscription, RevenueType, User } from '../types';
import {
  asaasCreateCharge, asaasCreateSubscription, asaasSyncAll, asaasCreateClient,
  asaasUpdateCharge, asaasUpdateSubscription, asaasCancelSubscription,
} from '../services/asaasService';
import { supabase } from '../lib/supabaseClient';
import {
  FileText, Repeat, Plus, X, Save, Search, ExternalLink, Loader2,
  CheckCircle2, Clock, AlertCircle, DollarSign, Zap, RefreshCw, ArrowUpDown, ArrowUp, ArrowDown,
  Pencil, Trash2, CalendarClock, ChevronDown, ChevronRight, Wallet, UserPlus, QrCode, Receipt,
} from 'lucide-react';
import { ReceivablesAgenda } from './ReceivablesAgenda';
import { useExcluirCobrancas } from './useExcluirCobrancas';
import { BillingProjection } from './BillingProjection';
import { ChargeShareModal } from './ChargeShareModal';
import { InvoiceModal } from './InvoiceModal';
import { CYCLE_OPTIONS, cycleLabel, cycleStep } from '../lib/cycles';
import { hojeISO } from '../lib/hoje';

interface BillingModuleProps {
  companies: Company[];
  setCompanies: React.Dispatch<React.SetStateAction<Company[]>>;
  products: Product[];
  financeRecords: FinancialRecord[];
  setFinanceRecords: React.Dispatch<React.SetStateAction<FinancialRecord[]>>;
  subscriptions: Subscription[];
  setSubscriptions: React.Dispatch<React.SetStateAction<Subscription[]>>;
  revenueTypes: RevenueType[];
  currentUser: User;
  onRefresh: () => void | Promise<void>;
}

const BILLING_TYPES = [
  { value: 'UNDEFINED', label: 'Cliente escolhe (boleto/PIX/cartão)' },
  { value: 'PIX', label: 'PIX' },
  { value: 'BOLETO', label: 'Boleto' },
  { value: 'CREDIT_CARD', label: 'Cartão de crédito' },
];

/** 2026-11-15 → 15/11/2026 */
const fmtDate = (iso?: string) => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '—');

const formatBRL = (v: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v || 0);

const todayISO = () => hojeISO();

const addDaysISO = (iso: string, days: number) => {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
/** Anda meses preservando o dia — 31/jan + 1 mês vira 28/fev, como no Asaas. */
const addMonthsISO = (iso: string, months: number) => {
  const d = new Date(iso + 'T00:00:00Z');
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d.toISOString().slice(0, 10);
};

/**
 * O Asaas só emite a cobrança perto do vencimento, então a assinatura mostra
 * duas ou três e parece que acaba ali. Aqui as que faltam são projetadas a
 * partir do próximo vencimento: até a última quando há prazo definido, senão
 * um ano à frente.
 */
const projectSchedule = (
  sub: Subscription,
  issued: FinancialRecord[],
): { dueDate: string; amount: number }[] => {
  if ((sub.status || 'ACTIVE').toUpperCase() !== 'ACTIVE' || !sub.next_due_date) return [];
  const step = cycleStep(sub.cycle);
  const stop = sub.end_date?.slice(0, 10) || addMonthsISO(todayISO(), 12);
  const taken = new Set(issued.map(c => (c.dueDate || '').slice(0, 7)));
  const out: { dueDate: string; amount: number }[] = [];
  let d = sub.next_due_date.slice(0, 10);
  for (let i = 0; i < 240 && d <= stop; i++) {
    if (!taken.has(d.slice(0, 7))) out.push({ dueDate: d, amount: sub.value || 0 });
    d = step.days ? addDaysISO(d, step.days) : addMonthsISO(d, step.months!);
  }
  return out;
};

/**
 * Cobrança avulsa é exceção: quase tudo aqui nasce de uma assinatura. Por isso a
 * lista é uma só — a assinatura é a linha, e as cobranças que ela gerou ficam
 * dentro dela; vira linha própria só a cobrança sem assinatura.
 */

interface BillingRow {
  id: string;
  kind: 'sub' | 'charge';
  sub?: Subscription;
  charge?: FinancialRecord;
  charges: FinancialRecord[];
  /** Cobranças que a assinatura ainda vai gerar (o Asaas só emite perto do vencimento). */
  projected: { dueDate: string; amount: number }[];
  client: string;
  description: string;
  productLabel: string;
  /** Produtos da linha (com rateio, mais de um) — base do filtro de produto. */
  productIds: string[];
  value: number;
  cycle: string;
  date: string;
  status: string;
  paid: number;
  overdue: number;
  active: boolean;
}

export const BillingModule: React.FC<BillingModuleProps> = ({
  companies, setCompanies, products, financeRecords, setFinanceRecords,
  subscriptions, setSubscriptions, revenueTypes, currentUser, onRefresh,
}) => {
  const [search, setSearch] = useState('');
  /** Recebimentos (agenda de cobranças) ou Assinaturas: cada uma na sua aba. */
  const [aba, setAba] = useState<'recebimentos' | 'assinaturas'>('recebimentos');
  const [mostrarInativas, setMostrarInativas] = useState(false);
  const [verProjecao, setVerProjecao] = useState(false);
  const [modal, setModal] = useState<null | 'charge' | 'subscription'>(null);
  const [submitting, setSubmitting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [sortField, setSortField] = useState('date');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  /** Filtro de produto das duas abas: '' = todos, SEM_PRODUTO = sem produto. */
  const [productFilter, setProductFilter] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const toggleExpand = (id: string) => setExpanded(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const requestSort = (field: string) => {
    if (sortField === field) {
      setSortDir(d => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir('asc');
    }
  };
  const sortProps = { sortField, sortDir, onSort: requestSort };

  const [editCharge, setEditCharge] = useState<FinancialRecord | null>(null);
  const [editSub, setEditSub] = useState<Subscription | null>(null);
  const [shareCharge, setShareCharge] = useState<FinancialRecord | null>(null);
  const [invoiceFor, setInvoiceFor] = useState<
    | { kind: 'subscription'; sub: Subscription }
    | { kind: 'charge'; charge: FinancialRecord }
    | null
  >(null);

  const handleSync = async () => {
    setSyncing(true);
    try {
      const r = await asaasSyncAll();
      await onRefresh();
      alert(
        `Sincronização concluída!\n\n` +
        `Clientes novos: ${r.customers_new}\n` +
        `Clientes vinculados: ${r.customers_linked}\n` +
        `Cobranças: ${r.payments}\n` +
        `Assinaturas: ${r.subscriptions}`,
      );
    } catch (e: any) {
      alert(`Erro ao sincronizar com o Asaas: ${e.message}`);
    } finally {
      setSyncing(false);
    }
  };

  // Cliente cadastrado de dentro do modal de cobrança/assinatura já entra na lista.
  const handleClientCreated = (c: Company) =>
    setCompanies(prev => (prev.some(x => x.id === c.id) ? prev : [...prev, c]));

  /**
   * Produto trocado numa cobrança: pergunta se vale também para as outras
   * cobranças do cliente. A cobrança editada já está salva; "Só esta" não
   * mexe em mais nada.
   */
  const [propagar, setPropagar] = useState<{ productId: string | null; nome: string; ids: string[]; cliente: string } | null>(null);
  const applyProductToClient = (companyId: string | undefined, productId: string | null) => {
    if (!companyId) return;
    const targets = financeRecords.filter(r =>
      r.companyId === companyId && r.asaas_payment_id && (r.product_id || null) !== (productId || null));
    if (targets.length === 0) return;
    setPropagar({
      productId,
      nome: products.find(p => p.id === productId)?.name || 'Sem produto',
      ids: targets.map(t => t.id),
      cliente: companies.find(c => c.id === companyId)?.name || 'este cliente',
    });
  };

  const aplicarAsOutras = async () => {
    if (!propagar) return;
    const { productId } = propagar;
    setPropagar(null);
    const ids = new Set(propagar.ids);
    setFinanceRecords(prev => prev.map(r => ids.has(r.id)
      ? { ...r, product_id: (productId || undefined) as any, split_revenue: undefined, product_manual: true }
      : r));
    // product_manual trava o sync horário, senão a classificação volta ao
    // casamento pela descrição na próxima rodada.
    const { error } = await supabase
      .from('financial_records')
      .update({ product_id: productId, split_revenue: null, product_manual: true })
      .in('id', [...ids]);
    if (error) alert('Erro ao aplicar aos demais lançamentos: ' + error.message);
  };

  // A pergunta (só esta / esta e as futuras) e a exclusão moram no hook.
  const { pedirExclusao, dialogoExclusao } = useExcluirCobrancas({
    records: financeRecords, subscriptions, setRecords: setFinanceRecords, setSubscriptions,
    // Não usar clientName aqui: ele é declarado mais abaixo, e a janela roda
    // durante o render — ler antes da declaração derrubava a tela inteira.
    nomeCliente: id => companies.find(c => c.id === id)?.name || '—',
  });
  const handleDeleteCharge = (r: FinancialRecord) => { pedirExclusao([r]); };
  const handleDeleteCharges = (rs: FinancialRecord[], onProgress?: (feitos: number, total: number) => void) =>
    pedirExclusao(rs, onProgress);

  /**
   * Cancelar assinatura: no Asaas ela é removida (para de gerar cobranças);
   * aqui fica como "Inativa", visível em "mostrar encerradas". As cobranças
   * já pagas continuam no histórico.
   */
  const handleCancelSub = async (s: Subscription) => {
    const quem = `${clientName(s.client_id)} (${formatBRL(s.value)})`;
    const aviso = `Cancelar a assinatura de ${quem}?\n\n`
      + (s.asaas_id ? 'O Asaas para de gerar novas cobranças. ' : '')
      + 'Ela fica como encerrada e sai da projeção. As cobranças já pagas continuam no histórico.';
    if (!window.confirm(aviso)) return;
    try {
      let hoje = todayISO();
      if (s.asaas_id) {
        hoje = (await asaasCancelSubscription({ rowId: s.id, subscriptionId: s.asaas_id })).end_date || hoje;
      } else {
        const { error } = await supabase.from('subscriptions')
          .update({ status: 'INACTIVE', end_date: hoje }).eq('id', s.id);
        if (error) throw new Error(error.message);
      }
      setSubscriptions(prev => prev.map(x => x.id === s.id ? { ...x, status: 'INACTIVE', end_date: hoje } : x));
    } catch (e: any) {
      alert(`Erro ao cancelar assinatura: ${e.message}`);
    }
  };

  /** Excluir de vez a assinatura já encerrada (no Asaas ela já não existe). */
  const handleDeleteSub = async (s: Subscription) => {
    if (!window.confirm(`Excluir de vez a assinatura encerrada de ${clientName(s.client_id)} (${formatBRL(s.value)})?`)) return;
    try {
      const { error } = await supabase.from('subscriptions').delete().eq('id', s.id);
      if (error) throw new Error(error.message);
      setSubscriptions(prev => prev.filter(x => x.id !== s.id));
    } catch (e: any) {
      alert(`Erro ao excluir assinatura: ${e.message}`);
    }
  };

  const activeProducts = useMemo(() => products.filter(p => p.active), [products]);
  const clientName = (id?: string) => companies.find(c => c.id === id)?.name || '—';
  const productName = (id?: string) => products.find(p => p.id === id)?.name || null;

  /** A linha (ou o lançamento) entra no filtro de produto escolhido? */
  const casaProduto = (ids: (string | undefined | null)[]) => {
    if (!productFilter) return true;
    const limpos = ids.filter(Boolean) as string[];
    return productFilter === 'SEM_PRODUTO' ? limpos.length === 0 : limpos.includes(productFilter);
  };
  const idsDoLancamento = (r: FinancialRecord) =>
    r.split_revenue?.length ? r.split_revenue.map(sp => sp.product_id) : [r.product_id];
  const idsDaAssinatura = (s: Subscription) =>
    s.split_products?.length ? s.split_products.map(sp => sp.product_id) : [s.product_id];

  const charges = useMemo(
    () => financeRecords
      .filter(r => r.asaas_payment_id)
      .sort((a, b) => (b.dueDate || '').localeCompare(a.dueDate || '')),
    [financeRecords],
  );

  /**
   * Lista única: cada assinatura vira uma linha com as cobranças que ela gerou
   * dentro; vira linha própria só a cobrança que não pertence a assinatura
   * nenhuma (a de fato avulsa).
   */
  const rows = useMemo<BillingRow[]>(() => {
    const today = todayISO();
    const chargesBySub = new Map<string, FinancialRecord[]>();
    for (const r of charges) {
      const k = r.asaas_subscription_id;
      if (!k) continue;
      if (!chargesBySub.has(k)) chargesBySub.set(k, []);
      chargesBySub.get(k)!.push(r);
    }
    const isOverdue = (r: FinancialRecord) => (r.status as string) !== 'Pago' && !!r.dueDate && r.dueDate < today;
    const productLabelOf = (ids: (string | undefined)[]) =>
      ids.map(id => productName(id) || '').filter(Boolean).join(' ');

    const subRows: BillingRow[] = subscriptions.map(s => {
      const list = (chargesBySub.get(s.asaas_id || '') || [])
        .sort((a, b) => (b.dueDate || '').localeCompare(a.dueDate || ''));
      const active = (s.status || 'ACTIVE').toUpperCase() === 'ACTIVE';
      return {
        id: `s:${s.id}`,
        kind: 'sub',
        sub: s,
        charges: list,
        projected: projectSchedule(s, list),
        client: clientName(s.client_id),
        description: s.description || '',
        productLabel: productLabelOf(s.split_products?.length
          ? s.split_products.map(p => p.product_id)
          : [s.product_id]),
        productIds: (s.split_products?.length ? s.split_products.map(p => p.product_id) : [s.product_id]).filter(Boolean) as string[],
        value: s.value || 0,
        cycle: cycleLabel(s.cycle),
        date: s.next_due_date || '',
        status: active ? 'Ativa' : 'Inativa',
        paid: list.filter(r => (r.status as string) === 'Pago').reduce((sum, r) => sum + (r.amount || 0), 0),
        overdue: list.filter(isOverdue).length,
        active,
      };
    });

    const knownSubs = new Set(subscriptions.map(s => s.asaas_id).filter(Boolean) as string[]);
    const looseRows: BillingRow[] = charges
      .filter(r => !r.asaas_subscription_id || !knownSubs.has(r.asaas_subscription_id))
      .map(r => ({
        id: `c:${r.id}`,
        kind: 'charge',
        charge: r,
        charges: [],
        projected: [],
        client: clientName(r.companyId),
        description: r.description || '',
        productLabel: productLabelOf(r.split_revenue?.length
          ? r.split_revenue.map(s => s.product_id)
          : [r.product_id]),
        productIds: (r.split_revenue?.length ? r.split_revenue.map(s => s.product_id) : [r.product_id]).filter(Boolean) as string[],
        value: r.amount || 0,
        cycle: 'Avulsa',
        date: r.dueDate || '',
        status: (r.status as string) || 'Pendente',
        paid: (r.status as string) === 'Pago' ? (r.amount || 0) : 0,
        overdue: isOverdue(r) ? 1 : 0,
        active: (r.status as string) !== 'Pago',
      }));

    return [...subRows, ...looseRows];
  }, [charges, subscriptions, companies, products]);

  /**
   * Seção de assinaturas da tela única. As cobranças avulsas já estão na
   * agenda logo acima, então aqui só entram assinaturas. Com busca, aparecem
   * todas as do cliente (ativas e encerradas); sem busca, só as ativas.
   */
  const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const filteredRows = useMemo(() => {
    const q = semAcento(search.trim());
    const list = rows.filter(row => {
      if (row.kind !== 'sub') return false;
      if (!casaProduto(row.productIds)) return false;
      if (q.length < 2 && !mostrarInativas && !row.active) return false;
      if (!q) return true;
      return semAcento(row.client).includes(q)
        || semAcento(row.description).includes(q)
        || semAcento(row.productLabel).includes(q);
    });
    const dir = sortDir === 'asc' ? 1 : -1;
    const key = (row: BillingRow): string | number => {
      switch (sortField) {
        case 'value': return row.value;
        case 'client': return row.client.toLowerCase();
        case 'product': return row.productLabel.toLowerCase();
        case 'status': return row.status;
        case 'cycle': return row.cycle;
        default: return row.date || '9999-99-99';
      }
    };
    return [...list].sort((a, b) => { const ka = key(a), kb = key(b); return ka < kb ? -dir : ka > kb ? dir : 0; });
  }, [rows, search, mostrarInativas, sortField, sortDir, productFilter]);

  const listTotals = useMemo(() => filteredRows.reduce(
    (acc, row) => ({
      paid: acc.paid + row.paid,
      overdue: acc.overdue + row.overdue,
      subs: acc.subs + (row.kind === 'sub' && row.active ? 1 : 0),
    }),
    { paid: 0, overdue: 0, subs: 0 },
  ), [filteredRows]);

  const statusBadge = (status?: string) => {
    const map: Record<string, { cls: string; icon: React.ReactNode; label: string }> = {
      Pago: { cls: 'text-green-700 bg-green-50', icon: <CheckCircle2 size={13} />, label: 'Pago' },
      Pendente: { cls: 'text-yellow-700 bg-yellow-50', icon: <Clock size={13} />, label: 'Pendente' },
      Atrasado: { cls: 'text-red-700 bg-red-50', icon: <AlertCircle size={13} />, label: 'Atrasado' },
    };
    const s = map[status || 'Pendente'] || map.Pendente;
    return (
      <span className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full ${s.cls}`}>
        {s.icon}{s.label}
      </span>
    );
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      {/* Header */}
      <div className="bg-white p-6 rounded-2xl shadow-sm border border-gray-100 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start gap-4">
          <div className="bg-mcsystem-100 p-3 rounded-xl text-mcsystem-500"><Zap size={28} /></div>
          <div>
            <h2 className="text-2xl font-bold text-mcsystem-900">Cobranças (Asaas)</h2>
            <p className="text-gray-500 mt-1 text-sm max-w-xl">
              Busque o cliente para ver tudo dele numa tela só: o que já pagou, o que está
              atrasado, o que vai vencer e as assinaturas. O status atualiza sozinho quando o cliente paga.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          <button
            onClick={handleSync}
            disabled={syncing}
            className="px-4 py-3 bg-white text-mcsystem-700 border border-mcsystem-200 rounded-xl font-semibold hover:bg-mcsystem-50 transition-all flex items-center justify-center gap-2 disabled:opacity-60"
            title="Importar clientes, cobranças e assinaturas existentes do Asaas"
          >
            <RefreshCw size={18} className={syncing ? 'animate-spin' : ''} /> {syncing ? 'Sincronizando...' : 'Sincronizar'}
          </button>
          <button
            onClick={() => setModal('charge')}
            className="px-4 py-3 bg-white text-mcsystem-700 border border-mcsystem-200 rounded-xl font-semibold hover:bg-mcsystem-50 transition-all flex items-center justify-center gap-2"
            title="Cobrança única, fora de qualquer assinatura"
          >
            <FileText size={18} /> Cobrança avulsa
          </button>
          <button
            onClick={() => setModal('subscription')}
            className="px-5 py-3 bg-mcsystem-900 text-white rounded-xl font-semibold hover:bg-mcsystem-800 transition-all shadow-md flex items-center justify-center gap-2"
          >
            <Plus size={18} /> Nova assinatura
          </button>
        </div>
      </div>

      {/* Abas + filtro de produto (vale para a tela inteira) */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex bg-white border border-gray-200 rounded-xl p-1 shadow-sm">
          {([
            { id: 'recebimentos', label: 'Recebimentos', icon: <CalendarClock size={16} /> },
            { id: 'assinaturas', label: `Assinaturas (${subscriptions.filter(x => (x.status || 'ACTIVE').toUpperCase() === 'ACTIVE').length})`, icon: <Repeat size={16} /> },
          ] as const).map(t => (
            <button key={t.id} onClick={() => setAba(t.id)}
              className={`px-4 py-2 rounded-lg text-sm font-semibold flex items-center gap-2 transition-colors ${aba === t.id ? 'bg-mcsystem-900 text-white' : 'text-gray-600 hover:bg-gray-50'}`}>
              {t.icon}{t.label}
            </button>
          ))}
        </div>
        <label className="ml-auto flex items-center gap-2 text-sm text-gray-600">
          <span className="hidden sm:inline">Produto</span>
          <select value={productFilter} onChange={e => { setProductFilter(e.target.value); setExpanded(new Set()); }}
            className={`px-3 py-2 rounded-lg border text-sm bg-white focus:border-mcsystem-500 outline-none ${productFilter ? 'border-mcsystem-500 text-mcsystem-700 font-semibold' : 'border-gray-200 text-gray-700'}`}
            title="Filtra a agenda, a lista e a projeção">
            <option value="">Todos os produtos</option>
            {activeProducts.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            <option value="SEM_PRODUTO">Sem produto</option>
          </select>
        </label>
      </div>

      {/* Recebimentos: agenda de cobranças */}
      {aba === 'recebimentos' && (
      <ReceivablesAgenda records={financeRecords.filter(r => casaProduto(idsDoLancamento(r)))} companies={companies} products={products}
        onEditCharge={setEditCharge} onDeleteCharge={handleDeleteCharge} onDeleteCharges={handleDeleteCharges}
        search={search} onSearchChange={setSearch} />
      )}

      {/* Assinaturas: mesma busca da agenda */}
      {aba === 'assinaturas' && (
      <div className="space-y-3">
        <div className="relative">
          <Search size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400" />
          <input value={search} onChange={e => setSearch(e.target.value)}
            placeholder="Buscar assinatura por cliente, descrição ou produto…"
            className="w-full pl-11 pr-10 py-3 bg-white border border-gray-200 rounded-xl text-sm focus:border-mcsystem-500 outline-none" />
          {search && (
            <button onClick={() => setSearch('')} title="Limpar busca"
              className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-gray-400 hover:text-gray-600">
              <X size={16} />
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="font-semibold text-gray-900 flex items-center gap-2">
            <Repeat size={16} className="text-mcsystem-500" />
            {search.trim().length >= 2 ? 'Assinaturas deste cliente' : mostrarInativas ? 'Assinaturas' : 'Assinaturas ativas'}
          </h3>
          {search.trim().length < 2 && (
            <label className="flex items-center gap-2 text-sm text-gray-500 cursor-pointer">
              <input type="checkbox" checked={mostrarInativas} onChange={e => setMostrarInativas(e.target.checked)} />
              mostrar encerradas
            </label>
          )}
          <button onClick={() => setModal('subscription')}
            className="ml-auto px-4 py-2 bg-mcsystem-900 text-white rounded-lg text-sm font-semibold hover:bg-mcsystem-800 flex items-center gap-2">
            <Plus size={16} /> Nova assinatura
          </button>
        </div>

          <BillingList
            rows={filteredRows}
            totals={listTotals}
            expanded={expanded}
            onToggle={toggleExpand}
            productName={productName}
            statusBadge={statusBadge}
            onEditSub={setEditSub}
            onDeleteSub={handleDeleteSub}
            onCancelSub={handleCancelSub}
            onEditCharge={setEditCharge}
            onDeleteCharge={handleDeleteCharge}
            onShareCharge={setShareCharge}
            onInvoiceSub={s => setInvoiceFor({ kind: 'subscription', sub: s })}
            onInvoiceCharge={c => setInvoiceFor({ kind: 'charge', charge: c })}
            {...sortProps}
          />
      </div>
      )}

      {/* Projeção: o que vai entrar nos próximos meses (fechada por padrão) */}
      <div className="space-y-3">
        <button onClick={() => setVerProjecao(v => !v)}
          className="font-semibold text-gray-900 flex items-center gap-2 hover:text-mcsystem-700">
          {verProjecao ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          <CalendarClock size={16} className="text-mcsystem-500" /> Projeção dos próximos meses
        </button>
        {verProjecao && (
          <BillingProjection
            charges={charges.filter(r => casaProduto(idsDoLancamento(r)))}
            subscriptions={subscriptions.filter(s => casaProduto(idsDaAssinatura(s)))}
            products={products} companies={companies} />
        )}
      </div>

      {shareCharge && (
        <ChargeShareModal
          charge={shareCharge}
          clientName={clientName(shareCharge.companyId)}
          onClose={() => setShareCharge(null)}
        />
      )}

      {invoiceFor && (
        <InvoiceModal
          target={invoiceFor.kind === 'subscription'
            ? {
                kind: 'subscription',
                subscriptionId: invoiceFor.sub.asaas_id || '',
                value: invoiceFor.sub.value || 0,
                description: invoiceFor.sub.description || '',
              }
            : {
                kind: 'charge',
                paymentId: invoiceFor.charge.asaas_payment_id || '',
                value: invoiceFor.charge.amount || 0,
                description: invoiceFor.charge.description || '',
              }}
          clientName={clientName(invoiceFor.kind === 'subscription' ? invoiceFor.sub.client_id : invoiceFor.charge.companyId)}
          onClose={() => setInvoiceFor(null)}
        />
      )}

      {dialogoExclusao}

      {propagar && (
        <div className="fixed inset-0 z-[300] bg-black/50 flex items-center justify-center p-4" onClick={() => setPropagar(null)}>
          <div role="dialog" aria-modal="true" aria-label="Aplicar o produto às outras cobranças"
            className="bg-white rounded-2xl w-full max-w-md overflow-hidden shadow-2xl" onClick={e => e.stopPropagation()}>
            <div className="px-6 py-4 border-b border-gray-100">
              <h3 className="font-semibold text-mirai-ink">Cobrança salva</h3>
            </div>
            <div className="px-6 py-4 text-sm text-mirai-ink2 space-y-2">
              <p>
                <b className="text-mirai-ink">{propagar.cliente}</b> tem mais {propagar.ids.length} cobrança(s) com outro produto.
                Usar <b className="text-mirai-ink">{propagar.nome}</b> nelas também?
              </p>
            </div>
            <div className="px-6 py-4 bg-gray-50 flex flex-wrap justify-end gap-2">
              <button onClick={() => setPropagar(null)} autoFocus
                className="px-4 py-2 rounded-xl text-sm font-semibold bg-white border border-gray-300 text-gray-800 hover:bg-gray-100">
                Não, só esta cobrança
              </button>
              <button onClick={aplicarAsOutras}
                className="px-4 py-2 rounded-xl text-sm font-semibold bg-mcsystem-500 text-white hover:bg-mcsystem-400">
                Sim, aplicar às outras {propagar.ids.length}
              </button>
            </div>
          </div>
        </div>
      )}

      {editCharge && (
        <ChargeEditModal
          charge={editCharge}
          products={products}
          onClose={() => setEditCharge(null)}
          onSaved={async (updated) => {
            const original = editCharge;
            setFinanceRecords(prev => prev.map(x => x.id === updated.id ? { ...x, ...updated } : x));
            setEditCharge(null);
            const newProduct = (updated.product_id ?? null) as string | null;
            // Rateio é específico da cobrança (depende do valor) — não replica.
            const hasSplit = (updated.split_revenue?.length || 0) > 0;
            if (original && !hasSplit && (original.product_id || null) !== newProduct) {
              applyProductToClient(original.companyId, newProduct);
            }
          }}
        />
      )}

      {editSub && (
        <SubscriptionEditModal
          sub={editSub}
          products={products}
          onClose={() => setEditSub(null)}
          onSaved={(updated) => {
            setSubscriptions(prev => prev.map(x => x.id === updated.id ? { ...x, ...updated } : x));
            setEditSub(null);
          }}
        />
      )}

      {modal === 'charge' && (
        <ChargeModal
          companies={companies}
          products={activeProducts}
          revenueTypes={revenueTypes}
          submitting={submitting}
          onClose={() => setModal(null)}
          onClientCreated={handleClientCreated}
          onSubmit={async (form) => {
            setSubmitting(true);
            try {
              const res = await asaasCreateCharge(form);
              // Parcelado volta com todas as parcelas — entram todas no financeiro.
              const created = (res?.records as FinancialRecord[]) || (res?.record ? [res.record as FinancialRecord] : []);
              if (created.length) setFinanceRecords(prev => [...created, ...prev]);
              setModal(null);
              if (res?.payment?.invoiceUrl) {
                window.open(res.payment.invoiceUrl, '_blank');
              }
            } catch (e: any) {
              alert(`Erro ao gerar cobrança: ${e.message}`);
            } finally {
              setSubmitting(false);
            }
          }}
        />
      )}

      {modal === 'subscription' && (
        <SubscriptionModal
          companies={companies}
          products={activeProducts}
          submitting={submitting}
          onClose={() => setModal(null)}
          onClientCreated={handleClientCreated}
          onSubmit={async (form) => {
            setSubmitting(true);
            try {
              if (form.semAsaas) {
                // Pagamento por fora (PIX direto): a assinatura existe só aqui,
                // nada é criado nem cobrado no Asaas.
                const { data, error } = await supabase.from('subscriptions').insert({
                  id: `sm${Date.now()}`,
                  client_id: form.clientId,
                  product_id: form.productId || null,
                  split_products: form.splitProducts?.length ? form.splitProducts : null,
                  product_manual: !!form.productId || !!form.splitProducts?.length,
                  description: form.description || '',
                  value: Number(form.value),
                  cycle: form.cycle || 'MONTHLY',
                  billing_type: 'PIX',
                  next_due_date: form.nextDueDate,
                  end_date: form.endDate || null,
                  max_payments: form.maxPayments || null,
                  status: 'ACTIVE',
                }).select().single();
                if (error) throw new Error(error.message);
                setSubscriptions(prev => [data as Subscription, ...prev]);
                setModal(null);
                return;
              }
              const res = await asaasCreateSubscription(form);
              if (res?.row) setSubscriptions(prev => [res.row as Subscription, ...prev]);
              setModal(null);
            } catch (e: any) {
              alert(`Erro ao criar assinatura: ${e.message}`);
            } finally {
              setSubmitting(false);
            }
          }}
        />
      )}
    </div>
  );
};

// ---------- Lista ----------

interface SortProps { sortField: string; sortDir: 'asc' | 'desc'; onSort: (f: string) => void }

const SortTh: React.FC<{ label: string; field: string; align?: 'left' | 'right' | 'center' } & SortProps> = ({ label, field, align = 'left', sortField, sortDir, onSort }) => {
  const justify = align === 'right' ? 'justify-end' : align === 'center' ? 'justify-center' : '';
  return (
    <th className={`px-6 py-4 font-semibold cursor-pointer group hover:bg-gray-100 select-none ${align === 'right' ? 'text-right' : align === 'center' ? 'text-center' : ''}`} onClick={() => onSort(field)}>
      <div className={`flex items-center gap-1.5 ${justify}`}>
        {label}
        {sortField === field
          ? (sortDir === 'asc' ? <ArrowUp size={12} className="text-mcsystem-500" /> : <ArrowDown size={12} className="text-mcsystem-500" />)
          : <ArrowUpDown size={12} className="text-gray-400 opacity-0 group-hover:opacity-100 transition-opacity" />}
      </div>
    </th>
  );
};

interface BillingListProps extends SortProps {
  rows: BillingRow[];
  totals: { paid: number; overdue: number; subs: number };
  expanded: Set<string>;
  onToggle: (id: string) => void;
  productName: (id?: string) => string | null;
  statusBadge: (s?: string) => React.ReactNode;
  onEditSub: (s: Subscription) => void;
  onDeleteSub: (s: Subscription) => void;
  onCancelSub: (s: Subscription) => void;
  onEditCharge: (r: FinancialRecord) => void;
  onShareCharge: (r: FinancialRecord) => void;
  onInvoiceSub: (s: Subscription) => void;
  onInvoiceCharge: (r: FinancialRecord) => void;
  onDeleteCharge: (r: FinancialRecord) => void;
}

const BillingList: React.FC<BillingListProps> = ({
  rows, totals, expanded, onToggle, productName, statusBadge,
  onEditSub, onDeleteSub, onCancelSub, onEditCharge, onDeleteCharge, onShareCharge, onInvoiceSub, onInvoiceCharge,
  sortField, sortDir, onSort,
}) => {
  const sp = { sortField, sortDir, onSort };
  const today = todayISO();

  const chips = (items: { id?: string; value: number }[]) => {
    const named = items.filter(i => i.id);
    if (named.length === 0) return <span className="text-gray-300 text-xs">—</span>;
    if (named.length === 1) {
      return <span className="inline-block text-xs bg-mcsystem-50 text-mcsystem-700 px-2 py-1 rounded-md">{productName(named[0].id) || 'Sem produto'}</span>;
    }
    return <ProductChips items={named.map(i => ({ name: productName(i.id) || undefined, value: i.value }))} />;
  };

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
      {/* Totais da lista */}
      <div className="px-6 py-4 border-b border-gray-100 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
        <span className="font-bold text-gray-800 flex items-center gap-2">
          <Wallet size={16} className="text-mcsystem-500" /> {rows.length} linha(s)
        </span>
        <span className="text-gray-500">Assinaturas ativas: <b className="text-gray-800">{totals.subs}</b></span>
        <span className="text-gray-500">Recebido: <b className="text-green-600">{formatBRL(totals.paid)}</b></span>
        <span className="text-gray-500">Em atraso: <b className={totals.overdue ? 'text-red-600' : 'text-gray-800'}>{totals.overdue} cobrança(s)</b></span>
      </div>

      {rows.length === 0 ? (
        <div className="p-16 text-center text-gray-400">
          <Repeat size={48} className="mx-auto mb-4 opacity-30" />
          <p className="font-medium">Nada por aqui ainda.</p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-gray-50 text-gray-500 text-left uppercase text-xs tracking-wider">
                <SortTh label="Cliente / Descrição" field="client" {...sp} />
                <SortTh label="Produto" field="product" {...sp} />
                <SortTh label="Valor" field="value" {...sp} />
                <SortTh label="Recorrência" field="cycle" {...sp} />
                <SortTh label="Vencimento" field="date" {...sp} />
                <SortTh label="Status" field="status" align="center" {...sp} />
                <th className="px-6 py-4 font-semibold text-center">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.map(row => {
                const isSub = row.kind === 'sub';
                const isOpen = expanded.has(row.id);
                const s = row.sub;
                const r = row.charge;
                return (
                  <React.Fragment key={row.id}>
                    <tr className="hover:bg-gray-50 transition-colors">
                      <td className="px-6 py-4">
                        <div className="flex items-start gap-2">
                          {isSub && (row.charges.length > 0 || row.projected.length > 0) ? (
                            <button
                              onClick={() => onToggle(row.id)}
                              className="mt-0.5 text-gray-400 hover:text-mcsystem-600"
                              title={isOpen ? 'Ocultar cobranças' : 'Ver cobranças'}
                            >
                              {isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                            </button>
                          ) : <span className="w-4 flex-shrink-0" />}
                          <div className="min-w-0">
                            <div className="font-semibold text-gray-800">{row.client}</div>
                            <div className="text-gray-400 text-xs mt-0.5 max-w-md truncate">{row.description}</div>
                            {isSub && (row.charges.length > 0 || row.projected.length > 0) && (
                              (() => {
                                const pagas = row.charges.filter(c => (c.status as string) === 'Pago').length;
                                const abertas = row.charges.length - pagas;
                                const total = s!.max_payments || 0;
                                return (
                                  <div className="text-[11px] text-gray-400 mt-1">
                                    <b className={pagas > 0 ? 'text-green-600' : 'text-gray-500'}>
                                      {total ? `${pagas} de ${total} paga(s)` : `${pagas} paga(s)`}
                                    </b>
                                    {abertas > 0 && ` · ${abertas} em aberto`}
                                    {row.projected.length > 0 && ` · ${row.projected.length} a emitir`}
                                    {row.paid > 0 && ` · ${formatBRL(row.paid)} recebidos`}
                                  </div>
                                );
                              })()
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-6 py-4">
                        {isSub
                          ? chips(s!.split_products?.length
                            ? s!.split_products.map(p => ({ id: p.product_id, value: (s!.value || 0) * p.pct / 100 }))
                            : [{ id: s!.product_id, value: s!.value || 0 }])
                          : chips(r!.split_revenue?.length
                            ? r!.split_revenue.map(x => ({ id: x.product_id, value: x.amount }))
                            : [{ id: r!.product_id, value: r!.amount || 0 }])}
                      </td>
                      <td className="px-6 py-4 font-medium text-gray-700 whitespace-nowrap">{formatBRL(row.value)}</td>
                      <td className="px-6 py-4">
                        <span className={`inline-block text-xs px-2 py-1 rounded-md whitespace-nowrap ${isSub ? 'bg-mcsystem-50 text-mcsystem-700 font-medium' : 'bg-gray-100 text-gray-500'}`}>
                          {row.cycle}
                        </span>
                        {isSub && s!.max_payments && (
                          <span className="block text-[11px] text-gray-400 mt-0.5">{s!.max_payments}x</span>
                        )}
                      </td>
                      <td className="px-6 py-4 text-gray-600 whitespace-nowrap">{fmtDate(row.date)}</td>
                      <td className="px-6 py-4 text-center">
                        <div className="flex flex-col items-center gap-1">
                          {isSub ? (
                            <span className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full ${row.active ? 'text-green-700 bg-green-50' : 'text-gray-500 bg-gray-100'}`}>
                              {row.active ? <Repeat size={13} /> : <X size={13} />}{row.status}
                            </span>
                          ) : statusBadge(row.status)}
                          {row.overdue > 0 && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-red-700 bg-red-50 px-2 py-0.5 rounded-full whitespace-nowrap">
                              <AlertCircle size={11} /> {row.overdue} em atraso
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-6 py-4">
                        <div className="flex items-center justify-center gap-1">
                          {!isSub && r!.asaas_invoice_url && (
                            <a href={r!.asaas_invoice_url} target="_blank" rel="noreferrer" title="Abrir fatura"
                               className="p-2 text-gray-400 hover:text-mcsystem-600 hover:bg-mcsystem-50 rounded-lg transition-colors">
                              <ExternalLink size={16} />
                            </a>
                          )}
                          {!isSub && r!.asaas_payment_id && row.status !== 'Pago' && (
                            <button onClick={() => onShareCharge(r!)} title="Boleto, PIX e link para mandar ao cliente"
                                    className="p-2 text-gray-400 hover:text-mcsystem-600 hover:bg-mcsystem-50 rounded-lg transition-colors">
                              <QrCode size={16} />
                            </button>
                          )}
                          {isSub
                            ? s!.asaas_id && (
                              <button onClick={() => onInvoiceSub(s!)} title="Nota fiscal automática desta assinatura"
                                      className="p-2 text-gray-400 hover:text-mcsystem-600 hover:bg-mcsystem-50 rounded-lg transition-colors">
                                <Receipt size={16} />
                              </button>
                            )
                            : r!.asaas_payment_id && (
                              <button onClick={() => onInvoiceCharge(r!)} title="Emitir nota fiscal desta cobrança"
                                      className="p-2 text-gray-400 hover:text-mcsystem-600 hover:bg-mcsystem-50 rounded-lg transition-colors">
                                <Receipt size={16} />
                              </button>
                            )}
                          <button
                            onClick={() => (isSub ? onEditSub(s!) : onEditCharge(r!))}
                            className="p-2 text-gray-400 hover:text-mcsystem-600 hover:bg-mcsystem-50 rounded-lg transition-colors"
                            title="Editar"
                          >
                            <Pencil size={16} />
                          </button>
                          {isSub && row.active && (
                            <button onClick={() => onCancelSub(s!)}
                              className="p-2 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                              title="Cancelar assinatura">
                              <X size={16} />
                            </button>
                          )}
                          {(!isSub || !row.active) && (
                            <button
                              onClick={() => (isSub ? onDeleteSub(s!) : onDeleteCharge(r!))}
                              className="p-2 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                              title="Excluir"
                            >
                              <Trash2 size={16} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>

                    {isSub && isOpen && (
                      <tr>
                        <td colSpan={7} className="bg-gray-50/70 px-6 py-4">
                          <table className="w-full text-xs">
                            <thead>
                              <tr className="text-gray-400 uppercase tracking-wider text-left">
                                <th className="py-2 font-semibold">Vencimento</th>
                                <th className="py-2 font-semibold">Descrição</th>
                                <th className="py-2 font-semibold">Produto</th>
                                <th className="py-2 font-semibold text-right">Valor</th>
                                <th className="py-2 font-semibold text-center">Status</th>
                                <th className="py-2 font-semibold text-center">Ações</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-200/70">
                              {/* Do mais antigo para o mais novo, e as renovações a emitir no fim:
                                  antes as emitidas vinham da mais nova para a mais antiga e as a
                                  emitir depois, e a sequência dos meses ficava embaralhada. */}
                              {[...row.charges].sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || '')).map(c => (
                                <tr key={c.id}>
                                  <td className={`py-2 whitespace-nowrap ${(c.status as string) !== 'Pago' && (c.dueDate || '') < today ? 'text-red-600 font-medium' : 'text-gray-600'}`}>{fmtDate(c.dueDate)}</td>
                                  <td className="py-2 text-gray-500 max-w-xs truncate">{c.description}</td>
                                  <td className="py-2">
                                    {chips(c.split_revenue?.length
                                      ? c.split_revenue.map(x => ({ id: x.product_id, value: x.amount }))
                                      : [{ id: c.product_id, value: c.amount || 0 }])}
                                  </td>
                                  <td className="py-2 text-right font-medium text-gray-700 whitespace-nowrap">{formatBRL(c.amount)}</td>
                                  <td className="py-2 text-center">
                                    {statusBadge(c.status as string)}
                                    {/* O vencimento sozinho não diz quando o cliente pagou: a de 30/11
                                        paga em 08/12 parecia ter sido paga em novembro. */}
                                    {(c.status as string) === 'Pago' && c.paymentDate && (
                                      <span className={`block mt-0.5 text-[11px] ${c.paymentDate.slice(0, 10) > (c.dueDate || '') ? 'text-amber-700' : 'text-gray-400'}`}>
                                        em {fmtDate(c.paymentDate)}
                                      </span>
                                    )}
                                  </td>
                                  <td className="py-2">
                                    <div className="flex items-center justify-center gap-1">
                                      {c.asaas_invoice_url && (
                                        <a href={c.asaas_invoice_url} target="_blank" rel="noreferrer" title="Abrir fatura"
                                           className="p-1.5 text-gray-400 hover:text-mcsystem-600 rounded-md">
                                          <ExternalLink size={14} />
                                        </a>
                                      )}
                                      {c.asaas_payment_id && (c.status as string) !== 'Pago' && (
                                        <button onClick={() => onShareCharge(c)} title="Boleto, PIX e link para mandar ao cliente"
                                                className="p-1.5 text-gray-400 hover:text-mcsystem-600 rounded-md">
                                          <QrCode size={14} />
                                        </button>
                                      )}
                                      <button onClick={() => onEditCharge(c)} className="p-1.5 text-gray-400 hover:text-mcsystem-600 rounded-md" title="Editar cobrança"><Pencil size={14} /></button>
                                      <button onClick={() => onDeleteCharge(c)} className="p-1.5 text-gray-400 hover:text-red-600 rounded-md" title="Excluir cobrança"><Trash2 size={14} /></button>
                                    </div>
                                  </td>
                                </tr>
                              ))}
                              {row.projected.map(p => (
                                <tr key={`p:${p.dueDate}`} className="text-gray-400">
                                  <td className="py-2 whitespace-nowrap">{fmtDate(p.dueDate)}</td>
                                  <td className="py-2 max-w-xs truncate italic">{row.description || 'Renovação'}</td>
                                  <td className="py-2">{chips(s!.split_products?.length
                                    ? s!.split_products.map(x => ({ id: x.product_id, value: p.amount * x.pct / 100 }))
                                    : [{ id: s!.product_id, value: p.amount }])}</td>
                                  <td className="py-2 text-right whitespace-nowrap">{formatBRL(p.amount)}</td>
                                  <td className="py-2 text-center">
                                    <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-blue-50 text-blue-600">
                                      <CalendarClock size={11} /> A emitir
                                    </span>
                                  </td>
                                  <td className="py-2 text-center text-[11px] text-gray-300">—</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                          {row.projected.length > 0 && (
                            <p className="mt-2 text-[11px] text-gray-400">
                              {s!.end_date
                                ? `Assinatura com prazo: última cobrança em ${s!.end_date}.`
                                : 'Projeção de 12 meses — a assinatura não tem prazo definido.'}
                              {' '}O Asaas emite cada cobrança poucos dias antes do vencimento.
                            </p>
                          )}
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

// ---------- Modals ----------

const ModalShell: React.FC<{ title: string; icon: React.ReactNode; onClose: () => void; children: React.ReactNode }> = ({ title, icon, onClose, children }) => (
  <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[200] p-4 backdrop-blur-sm">
    <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg animate-in zoom-in-95 duration-300 overflow-hidden">
      <div className="bg-gray-50 px-6 py-4 border-b border-gray-100 flex justify-between items-center">
        <h3 className="font-bold text-lg text-gray-800 flex items-center gap-2">{icon}{title}</h3>
        <button onClick={onClose} className="text-gray-400 hover:text-gray-600 p-1 rounded-full hover:bg-gray-200 transition-colors"><X size={22} /></button>
      </div>
      {children}
    </div>
  </div>
);

const inputCls = 'w-full px-3 py-2.5 rounded-lg border border-gray-200 focus:border-mcsystem-500 focus:ring-2 focus:ring-mcsystem-100 outline-none';
const labelCls = 'block text-sm font-medium text-gray-600 mb-1';

/** Máscara de CPF/CNPJ conforme vai digitando. */
const maskDoc = (v: string) => {
  const d = v.replace(/\D/g, '').slice(0, 14);
  if (d.length <= 11) {
    return d.replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2');
  }
  return d
    .replace(/(\d{2})(\d)/, '$1.$2')
    .replace(/(\d{3})(\d)/, '$1.$2')
    .replace(/(\d{3})(\d)/, '$1/$2')
    .replace(/(\d{4})(\d{1,2})$/, '$1-$2');
};

/**
 * Cadastro rápido de cliente sem sair da cobrança. Nenhum campo é
 * obrigatório: com CNPJ/CPF grava aqui e no Asaas na mesma ação; sem ele,
 * grava só aqui.
 */
const NewClientModal: React.FC<{
  initialName?: string; onClose: () => void; onCreated: (c: Company) => void;
}> = ({ initialName = '', onClose, onCreated }) => {
  const [name, setName] = useState(initialName);
  const [cnpj, setCnpj] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [saving, setSaving] = useState(false);

  // Nenhum campo é obrigatório. Sem CPF/CNPJ completo (ou se o Asaas recusar o
  // documento) o cliente é gravado só aqui; o vínculo com o Asaas acontece
  // depois, quando o documento for completado e a cobrança for emitida.
  const saveLocal = async (finalName: string, doc: string) => {
    const { data, error } = await supabase.from('clients').insert({
      id: `c${Date.now()}`,
      name: finalName,
      cnpj: doc ? maskDoc(doc) : '',
      segment: '',
      status: 'Active',
      location: '',
      notes: [],
    }).select().single();
    if (error) throw error;
    return data as Company;
  };

  const save = async () => {
    const doc = cnpj.replace(/\D/g, '');
    const finalName = name.trim() || 'Cliente sem nome';
    setSaving(true);
    try {
      if (doc.length === 11 || doc.length === 14) {
        try {
          const res = await asaasCreateClient({
            name: finalName, cnpj: doc,
            email: email.trim() || undefined,
            phone: phone.trim() || undefined,
          });
          if (res.linked) {
            alert('Este CNPJ/CPF já existia no Asaas — o cadastro foi vinculado ao cliente de lá.');
          }
          onCreated(res.client as Company);
          onClose();
          return;
        } catch (e: any) {
          // Cliente repetido continua bloqueado — os demais erros (ex.: documento
          // recusado pelo Asaas) não impedem o cadastro aqui.
          if (/já existe um cliente/i.test(e.message || '')) throw e;
          const client = await saveLocal(finalName, doc);
          alert(`Cliente cadastrado só no sistema — o Asaas recusou: ${e.message}`);
          onCreated(client);
          onClose();
          return;
        }
      }
      onCreated(await saveLocal(finalName, doc));
      onClose();
    } catch (e: any) {
      alert(`Erro ao cadastrar cliente: ${e.message}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[210] p-4 backdrop-blur-sm">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md animate-in zoom-in-95 duration-300 overflow-hidden">
        <div className="bg-gray-50 px-6 py-4 border-b border-gray-100 flex justify-between items-center">
          <h3 className="font-bold text-lg text-gray-800 flex items-center gap-2">
            <UserPlus size={20} className="text-mcsystem-500" />Novo Cliente
          </h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 p-1 rounded-full hover:bg-gray-200 transition-colors"><X size={22} /></button>
        </div>
        <div className="p-6 space-y-4">
          <div className="bg-mcsystem-50 border border-mcsystem-100 text-mcsystem-800 text-xs rounded-lg px-3 py-2">
            Nenhum campo é obrigatório. Com CNPJ/CPF, o cliente também é criado no Asaas (ou vinculado, se já existir lá). Sem ele, fica só aqui.
          </div>
          <div>
            <label className={labelCls}>Nome</label>
            <input type="text" value={name} onChange={e => setName(e.target.value)} className={inputCls} placeholder="Ex: Ancóra Consultoria" autoFocus />
          </div>
          <div>
            <label className={labelCls}>CNPJ/CPF</label>
            <input type="text" value={cnpj} onChange={e => setCnpj(maskDoc(e.target.value))} className={inputCls} placeholder="00.000.000/0000-00" inputMode="numeric" />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>E-mail</label>
              <input type="email" value={email} onChange={e => setEmail(e.target.value)} className={inputCls} placeholder="financeiro@empresa.com" />
            </div>
            <div>
              <label className={labelCls}>Celular</label>
              <input type="text" value={phone} onChange={e => setPhone(e.target.value)} className={inputCls} placeholder="(11) 90000-0000" />
            </div>
          </div>
          <p className="text-xs text-gray-400">
            E-mail e celular ficam só no Asaas (quando há CNPJ/CPF) — é por eles que a cobrança é enviada.
          </p>
        </div>
        <ModalFooter submitting={saving} onClose={onClose} onSubmit={save} label="Cadastrar cliente" />
      </div>
    </div>
  );
};

/** Ignora acento e caixa — "ancora" acha "Ancóra". */
const norm = (s: string) =>
  (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/**
 * Seleção de cliente por digitação, com atalho para cadastrar um novo na hora.
 * A carteira já passa de uma centena de nomes: rolar a lista inteira não é
 * opção, então a lista sai em ordem alfabética e filtra por nome ou documento.
 */
const ClientField: React.FC<{
  companies: Company[]; value: string;
  onChange: (id: string) => void;
  onClientCreated: (c: Company) => void;
}> = ({ companies, value, onChange, onClientCreated }) => {
  const [creating, setCreating] = useState<null | string>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);

  const selected = companies.find(c => c.id === value);

  const sorted = useMemo(
    () => [...companies].sort((a, b) => (a.name || '').localeCompare(b.name || '', 'pt-BR')),
    [companies],
  );

  const options = useMemo(() => {
    const q = norm(query.trim());
    if (!q) return sorted;
    const digitsQ = query.replace(/\D/g, '');
    return sorted.filter(c =>
      norm(c.name).includes(q) || (!!digitsQ && (c.cnpj || '').replace(/\D/g, '').includes(digitsQ)));
  }, [sorted, query]);

  // Clique fora fecha e devolve o campo ao cliente que estava selecionado.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery('');
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const pick = (c: Company) => {
    onChange(c.id);
    setQuery('');
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) { setOpen(true); return; }
      setHighlight(h => {
        const next = e.key === 'ArrowDown' ? h + 1 : h - 1;
        return Math.max(0, Math.min(options.length - 1, next));
      });
    } else if (e.key === 'Enter') {
      if (open && options[highlight]) { e.preventDefault(); pick(options[highlight]); }
    } else if (e.key === 'Escape') {
      setOpen(false);
      setQuery('');
    }
  };

  return (
    <div ref={boxRef} className="relative">
      <div className="flex items-center justify-between mb-1">
        <label className={`${labelCls} mb-0`}>Cliente *</label>
        <button
          type="button" onClick={() => setCreating('')}
          className="text-xs font-medium text-mcsystem-600 hover:text-mcsystem-700 flex items-center gap-1"
        >
          <Plus size={12} /> Novo cliente
        </button>
      </div>

      <div className="relative">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
        <input
          type="text"
          className={`${inputCls} pl-9 pr-8`}
          placeholder={selected ? selected.name : 'Digite para buscar o cliente...'}
          value={open ? query : (selected?.name || '')}
          onChange={e => { setQuery(e.target.value); setHighlight(0); setOpen(true); }}
          onFocus={() => { setQuery(''); setHighlight(0); setOpen(true); }}
          onKeyDown={onKeyDown}
        />
        <ChevronDown size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
      </div>

      {open && (
        <div className="absolute z-10 mt-1 w-full max-h-60 overflow-y-auto bg-white border border-gray-200 rounded-lg shadow-lg">
          {options.length === 0 ? (
            <button
              type="button" onClick={() => { setOpen(false); setCreating(query.trim()); }}
              className="w-full text-left px-3 py-2.5 text-sm text-mcsystem-600 hover:bg-mcsystem-50 flex items-center gap-1.5"
            >
              <Plus size={14} /> Nenhum cliente encontrado — cadastrar "{query.trim()}"
            </button>
          ) : options.map((c, i) => (
            <button
              key={c.id} type="button"
              onMouseEnter={() => setHighlight(i)}
              onClick={() => pick(c)}
              className={`w-full text-left px-3 py-2 text-sm flex items-center justify-between gap-2 ${
                i === highlight ? 'bg-mcsystem-50' : ''} ${c.id === value ? 'font-semibold text-mcsystem-700' : 'text-gray-700'}`}
            >
              <span className="truncate">{c.name}</span>
              <span className={`text-xs whitespace-nowrap ${c.cnpj ? 'text-gray-400' : 'text-red-400'}`}>
                {c.cnpj || 'sem CNPJ/CPF'}
              </span>
            </button>
          ))}
        </div>
      )}

      {selected && !selected.cnpj && (
        <p className="text-xs text-red-500 mt-1">Este cliente não tem CNPJ/CPF — obrigatório para o Asaas. Complete o cadastro em Clientes.</p>
      )}
      {creating !== null && (
        <NewClientModal
          initialName={creating}
          onClose={() => setCreating(null)}
          onCreated={c => { onClientCreated(c); onChange(c.id); setQuery(''); }}
        />
      )}
    </div>
  );
};

const todayPlus = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
};

/**
 * Multa, juros e desconto que o Asaas aplica sozinho. Fica recolhido porque a
 * maioria das cobranças sai no padrão — quem precisa, abre.
 */
type Terms = {
  fineValue: number; fineType: 'PERCENTAGE' | 'FIXED';
  interestValue: number;
  discountValue: number; discountType: 'PERCENTAGE' | 'FIXED'; discountDeadline: number;
};

const emptyTerms: Terms = {
  fineValue: 0, fineType: 'PERCENTAGE',
  interestValue: 0,
  discountValue: 0, discountType: 'PERCENTAGE', discountDeadline: 0,
};

const termsPayload = (t: Terms) => ({
  fineValue: t.fineValue || undefined,
  fineType: t.fineValue ? t.fineType : undefined,
  interestValue: t.interestValue || undefined,
  discountValue: t.discountValue || undefined,
  discountType: t.discountValue ? t.discountType : undefined,
  discountDeadline: t.discountValue ? t.discountDeadline : undefined,
});

const ChargeTermsFields: React.FC<{ terms: Terms; onChange: (t: Terms) => void }> = ({ terms, onChange }) => {
  const active = terms.fineValue > 0 || terms.interestValue > 0 || terms.discountValue > 0;
  const [open, setOpen] = useState(active);
  const patch = (p: Partial<Terms>) => onChange({ ...terms, ...p });
  const unit = (type: 'PERCENTAGE' | 'FIXED') => (type === 'PERCENTAGE' ? '%' : 'R$');

  return (
    <div className="border border-gray-200 rounded-lg overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="w-full px-3 py-2.5 flex items-center justify-between text-sm hover:bg-gray-50 transition-colors"
      >
        <span className="font-medium text-gray-700 flex items-center gap-2">
          {open ? <ChevronDown size={15} className="text-gray-400" /> : <ChevronRight size={15} className="text-gray-400" />}
          Multa, juros e desconto
        </span>
        <span className="text-xs text-gray-400">
          {active
            ? [
                terms.fineValue ? `multa ${terms.fineValue}${unit(terms.fineType)}` : null,
                terms.interestValue ? `juros ${terms.interestValue}%/mês` : null,
                terms.discountValue ? `desc. ${terms.discountValue}${unit(terms.discountType)}` : null,
              ].filter(Boolean).join(' · ')
            : 'padrão da conta Asaas'}
        </span>
      </button>

      {open && (
        <div className="p-3 pt-0 space-y-3 border-t border-gray-100">
          <div className="grid grid-cols-2 gap-3 pt-3">
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1">Multa por atraso</label>
              <div className="flex gap-2">
                <input
                  type="number" step="0.01" min="0" value={terms.fineValue || ''}
                  onChange={e => patch({ fineValue: parseFloat(e.target.value) || 0 })}
                  placeholder="0" className={`${inputCls} flex-1`}
                />
                <select value={terms.fineType} onChange={e => patch({ fineType: e.target.value as any })} className={`${inputCls} w-20`}>
                  <option value="PERCENTAGE">%</option>
                  <option value="FIXED">R$</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1">Juros ao mês (%)</label>
              <input
                type="number" step="0.01" min="0" value={terms.interestValue || ''}
                onChange={e => patch({ interestValue: parseFloat(e.target.value) || 0 })}
                placeholder="0" className={inputCls}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1">Desconto por antecipação</label>
              <div className="flex gap-2">
                <input
                  type="number" step="0.01" min="0" value={terms.discountValue || ''}
                  onChange={e => patch({ discountValue: parseFloat(e.target.value) || 0 })}
                  placeholder="0" className={`${inputCls} flex-1`}
                />
                <select value={terms.discountType} onChange={e => patch({ discountType: e.target.value as any })} className={`${inputCls} w-20`}>
                  <option value="PERCENTAGE">%</option>
                  <option value="FIXED">R$</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1">Válido até</label>
              <select
                value={terms.discountDeadline}
                onChange={e => patch({ discountDeadline: Number(e.target.value) })}
                disabled={!terms.discountValue}
                className={`${inputCls} disabled:bg-gray-100 disabled:text-gray-400`}
              >
                <option value={0}>o vencimento</option>
                {[1, 3, 5, 7, 10, 15, 30].map(d => (
                  <option key={d} value={d}>{d} dia{d > 1 ? 's' : ''} antes</option>
                ))}
              </select>
            </div>
          </div>

          <p className="text-[11px] text-gray-400">
            Em branco, vale o que estiver configurado na conta Asaas.
          </p>
        </div>
      )}
    </div>
  );
};

const ChargeModal: React.FC<{
  companies: Company[]; products: Product[]; revenueTypes: RevenueType[];
  submitting: boolean; onClose: () => void; onSubmit: (form: any) => void;
  onClientCreated: (c: Company) => void;
}> = ({ companies, products, revenueTypes, submitting, onClose, onSubmit, onClientCreated }) => {
  const [clientId, setClientId] = useState('');
  const [productId, setProductId] = useState('');
  const [value, setValue] = useState(0);
  const [dueDate, setDueDate] = useState(todayPlus(5));
  const [description, setDescription] = useState('');
  const [billingType, setBillingType] = useState('UNDEFINED');
  const [revenueTypeId, setRevenueTypeId] = useState('');
  const [installments, setInstallments] = useState(1);
  const [terms, setTerms] = useState<Terms>(emptyTerms);

  const onProduct = (id: string) => {
    setProductId(id);
    const p = products.find(x => x.id === id);
    if (p) {
      setValue(p.price);
      if (!description) setDescription(p.name);
    }
  };

  const submit = () => {
    if (!clientId) return alert('Selecione o cliente.');
    if (!value || value <= 0) return alert('Informe um valor válido.');
    if (!dueDate) return alert('Informe o vencimento.');
    onSubmit({
      clientId, productId: productId || undefined, value, dueDate, description, billingType,
      revenueTypeId: revenueTypeId || undefined,
      installmentCount: installments > 1 ? installments : undefined,
      ...termsPayload(terms),
    });
  };

  return (
    <ModalShell title="Nova Cobrança" icon={<FileText size={20} className="text-mcsystem-500" />} onClose={onClose}>
      <div className="p-6 space-y-4">
        <div className="bg-mcsystem-50 border border-mcsystem-100 text-mcsystem-800 text-xs rounded-lg px-3 py-2">
          Cobrança única, sem recorrência. Se o cliente paga todo mês, crie uma <b>assinatura</b>.
        </div>
        <ClientField companies={companies} value={clientId} onChange={setClientId} onClientCreated={onClientCreated} />

        <div>
          <label className={labelCls}>Produto (opcional — preenche valor/descrição)</label>
          <select value={productId} onChange={e => onProduct(e.target.value)} className={inputCls}>
            <option value="">Nenhum</option>
            {products.map(p => <option key={p.id} value={p.id}>{p.name} — {formatBRL(p.price)}</option>)}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className={labelCls}>Valor (R$) *</label>
            <div className="relative">
              <DollarSign size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input type="number" step="0.01" min="0" value={value} onChange={e => setValue(parseFloat(e.target.value))} className={`${inputCls} pl-9`} />
            </div>
          </div>
          <div>
            <label className={labelCls}>Vencimento *</label>
            <input type="date" value={dueDate} onChange={e => setDueDate(e.target.value)} className={inputCls} />
          </div>
        </div>

        <div>
          <label className={labelCls}>Descrição</label>
          <input type="text" value={description} onChange={e => setDescription(e.target.value)} className={inputCls} placeholder="Ex: Mensalidade Julho" />
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className={labelCls}>Forma de pagamento</label>
            <select value={billingType} onChange={e => setBillingType(e.target.value)} className={inputCls}>
              {BILLING_TYPES.map(b => <option key={b.value} value={b.value}>{b.label}</option>)}
            </select>
          </div>
          <div>
            <label className={labelCls}>Tipo de receita (opcional)</label>
            <select value={revenueTypeId} onChange={e => setRevenueTypeId(e.target.value)} className={inputCls}>
              <option value="">Nenhum</option>
              {revenueTypes.map(rt => <option key={rt.id} value={rt.id}>{rt.name}</option>)}
            </select>
          </div>
        </div>

        <div>
          <label className={labelCls}>Parcelamento</label>
          <div className="flex items-center gap-3">
            <select value={installments} onChange={e => setInstallments(Number(e.target.value))} className={`${inputCls} w-40`}>
              <option value={1}>À vista</option>
              {Array.from({ length: 23 }, (_, i) => i + 2).map(n => (
                <option key={n} value={n}>{n}x</option>
              ))}
            </select>
            {installments > 1 && (
              <span className="text-xs text-gray-500">
                {installments}× de <b className="text-gray-700">{formatBRL((Number(value) || 0) / installments)}</b> —
                gera {installments} cobranças, uma por mês
              </span>
            )}
          </div>
        </div>

        <ChargeTermsFields terms={terms} onChange={setTerms} />
      </div>
      <ModalFooter submitting={submitting} onClose={onClose} onSubmit={submit} label="Gerar cobrança" />
    </ModalShell>
  );
};

const SubscriptionModal: React.FC<{
  companies: Company[]; products: Product[];
  submitting: boolean; onClose: () => void; onSubmit: (form: any) => void;
  onClientCreated: (c: Company) => void;
}> = ({ companies, products, submitting, onClose, onSubmit, onClientCreated }) => {
  const [clientId, setClientId] = useState('');
  const [productId, setProductId] = useState('');
  const [value, setValue] = useState(0);
  const [cycle, setCycle] = useState('MONTHLY');
  const [nextDueDate, setNextDueDate] = useState(todayPlus(5));
  const [description, setDescription] = useState('');
  const [billingType, setBillingType] = useState('UNDEFINED');
  const [multi, setMulti] = useState(false);
  const [splitRows, setSplitRows] = useState<SplitRow[]>([]);
  const [terms, setTerms] = useState<Terms>(emptyTerms);
  const [maxPayments, setMaxPayments] = useState<number | ''>('');
  const [semAsaas, setSemAsaas] = useState(false);

  const computeEndDate = (start: string, cy: string, count: number): string => {
    const d = new Date(start + 'T00:00:00');
    const step = cycleStep(cy);
    for (let i = 0; i < count - 1; i++) {
      if (step.days) d.setDate(d.getDate() + step.days);
      else d.setMonth(d.getMonth() + step.months);
    }
    return d.toISOString().slice(0, 10);
  };

  const onProduct = (id: string) => {
    setProductId(id);
    const p = products.find(x => x.id === id);
    if (p) {
      setValue(p.price);
      if (!description) setDescription(p.name);
    }
  };

  const splitSum = Math.round(splitRows.reduce((s, r) => s + (Number(r.amount) || 0), 0) * 100) / 100;

  const submit = () => {
    if (!clientId) return alert('Selecione o cliente.');
    if (!value || value <= 0) return alert('Informe um valor válido.');
    if (!nextDueDate) return alert('Informe o primeiro vencimento.');
    if (multi && (splitSum !== Math.round(value * 100) / 100 || !splitRows.every(r => r.product_id) || !splitRows.length)) {
      return alert('O rateio precisa fechar com o valor da assinatura e todos os produtos precisam estar preenchidos.');
    }
    const endDate = maxPayments && maxPayments > 0
      ? computeEndDate(nextDueDate, cycle, maxPayments)
      : undefined;
    onSubmit({
      clientId,
      productId: (multi ? dominantProduct(splitRows) : productId) || undefined,
      splitProducts: multi ? rowsToPct(splitRows) : undefined,
      value, cycle, nextDueDate, description, billingType,
      endDate,
      maxPayments: maxPayments || undefined,
      semAsaas,
      ...(semAsaas ? {} : termsPayload(terms)),
    });
  };

  return (
    <ModalShell title="Nova Assinatura" icon={<Repeat size={20} className="text-mcsystem-500" />} onClose={onClose}>
      <div className="p-6 space-y-4">
        <ClientField companies={companies} value={clientId} onChange={setClientId} onClientCreated={onClientCreated} />

        <label className="flex items-start gap-2.5 p-3 rounded-xl border border-gray-200 bg-gray-50 cursor-pointer">
          <input type="checkbox" checked={semAsaas} onChange={e => setSemAsaas(e.target.checked)}
            className="mt-0.5 rounded border-gray-300 text-mcsystem-600 focus:ring-mcsystem-500" />
          <span className="text-sm">
            <b className="text-gray-800">Pagamento fora do Asaas</b>
            <span className="block text-gray-500">O cliente paga por PIX direto (ex.: clientes da MC Castro). Fica só no sistema, sem cobrança no Asaas.</span>
          </span>
        </label>

        <div>
          <div className="flex items-center justify-between mb-1">
            <label className={`${labelCls} mb-0`}>Produto (opcional — preenche valor/descrição)</label>
            <label className="flex items-center gap-2 text-xs text-gray-600 cursor-pointer">
              <input
                type="checkbox" checked={multi}
                onChange={e => {
                  setMulti(e.target.checked);
                  if (e.target.checked && splitRows.length === 0) {
                    setSplitRows(productId ? [{ product_id: productId, amount: Number(value) || 0 }] : [{ product_id: '', amount: 0 }]);
                  }
                }}
                className="rounded border-gray-300 text-mcsystem-600 focus:ring-mcsystem-500"
              />
              Mais de um produto (rateio)
            </label>
          </div>
          {multi ? (
            <SplitEditor products={products} total={Number(value) || 0} rows={splitRows} onChange={setSplitRows} />
          ) : (
            <select value={productId} onChange={e => onProduct(e.target.value)} className={inputCls}>
              <option value="">Nenhum</option>
              {products.map(p => <option key={p.id} value={p.id}>{p.name} — {formatBRL(p.price)}</option>)}
            </select>
          )}
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className={labelCls}>Valor (R$) *</label>
            <div className="relative">
              <DollarSign size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input type="number" step="0.01" min="0" value={value} onChange={e => setValue(parseFloat(e.target.value))} className={`${inputCls} pl-9`} />
            </div>
          </div>
          <div>
            <label className={labelCls}>Ciclo</label>
            <select value={cycle} onChange={e => setCycle(e.target.value)} className={inputCls}>
              {CYCLE_OPTIONS.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className={labelCls}>{semAsaas ? 'Dia do 1º pagamento *' : '1º vencimento *'}</label>
            <input type="date" value={nextDueDate} onChange={e => setNextDueDate(e.target.value)} className={inputCls} />
          </div>
          <div className={semAsaas ? 'hidden' : ''}>
            <label className={labelCls}>Forma de pagamento</label>
            <select value={billingType} onChange={e => setBillingType(e.target.value)} className={inputCls}>
              {BILLING_TYPES.map(b => <option key={b.value} value={b.value}>{b.label}</option>)}
            </select>
          </div>
        </div>

        <div>
          <label className={labelCls}>Quantidade de cobranças (opcional)</label>
          <div className="flex items-center gap-3">
            <input
              type="number" min="1" max="120" step="1"
              value={maxPayments}
              onChange={e => setMaxPayments(e.target.value ? parseInt(e.target.value) : '')}
              className={`${inputCls} w-24`}
              placeholder="∞"
            />
            <span className="text-sm text-gray-500">
              {maxPayments && maxPayments > 0 && nextDueDate
                ? `Última cobrança em ${new Date(computeEndDate(nextDueDate, cycle, maxPayments) + 'T00:00:00').toLocaleDateString('pt-BR')}`
                : 'Deixe vazio para cobrar indefinidamente'}
            </span>
          </div>
        </div>

        <div>
          <label className={labelCls}>Descrição</label>
          <input type="text" value={description} onChange={e => setDescription(e.target.value)} className={inputCls} placeholder="Ex: Plano mensal" />
        </div>

        {!semAsaas && <ChargeTermsFields terms={terms} onChange={setTerms} />}
      </div>
      <ModalFooter submitting={submitting} onClose={onClose} onSubmit={submit} label="Criar assinatura" />
    </ModalShell>
  );
};

type SplitRow = { product_id: string; amount: number };

/** Mostra o rateio da linha sem precisar abrir o modal. */
const ProductChips: React.FC<{ items: { name: string | undefined; value: number }[] }> = ({ items }) => (
  <div className="flex flex-wrap gap-1">
    {items.map((it, i) => (
      <span key={i} className="inline-block text-xs bg-mcsystem-50 text-mcsystem-700 px-2 py-1 rounded-md whitespace-nowrap">
        {it.name || 'Sem produto'} <span className="text-mcsystem-400">{formatBRL(it.value)}</span>
      </span>
    ))}
  </div>
);

/**
 * Rateio de um valor entre vários produtos (ex: "Kaivaa + Hello Rating" numa
 * cobrança só). O usuário digita em R$ porque é como ele pensa o preço; quem
 * consome converte para % quando precisa.
 */
const SplitEditor: React.FC<{
  products: Product[];
  total: number;
  rows: SplitRow[];
  onChange: (rows: SplitRow[]) => void;
  disabled?: boolean;
}> = ({ products, total, rows, onChange, disabled }) => {
  const sum = Math.round(rows.reduce((s, r) => s + (Number(r.amount) || 0), 0) * 100) / 100;
  const left = Math.round(((total || 0) - sum) * 100) / 100;
  const ok = left === 0 && rows.length > 0;
  const patch = (i: number, p: Partial<SplitRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));

  return (
    <div className="border border-gray-200 rounded-lg p-3 space-y-2 bg-gray-50">
      {rows.map((r, i) => (
        <div key={i} className="flex gap-2 items-center">
          <select
            value={r.product_id}
            disabled={disabled}
            onChange={e => patch(i, { product_id: e.target.value })}
            className={`${inputCls} flex-1 bg-white disabled:bg-gray-100`}
          >
            <option value="">Selecione o produto</option>
            {products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <input
            type="number" step="0.01" min="0" value={r.amount || ''}
            disabled={disabled}
            onChange={e => patch(i, { amount: parseFloat(e.target.value) || 0 })}
            placeholder="R$"
            className={`${inputCls} w-28 bg-white disabled:bg-gray-100`}
          />
          <button
            type="button" disabled={disabled}
            onClick={() => onChange(rows.filter((_, j) => j !== i))}
            className="p-2 text-gray-400 hover:text-red-600 disabled:opacity-40"
            title="Remover"
          >
            <Trash2 size={16} />
          </button>
        </div>
      ))}

      <button
        type="button" disabled={disabled}
        onClick={() => onChange([...rows, { product_id: '', amount: left > 0 ? left : 0 }])}
        className="text-sm font-medium text-mcsystem-700 hover:text-mcsystem-900 flex items-center gap-1 disabled:opacity-40"
      >
        <Plus size={14} /> Adicionar produto
      </button>

      <div className={`flex justify-between text-sm px-2 py-1.5 rounded-md ${ok ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}`}>
        <span className="font-semibold">{ok ? 'Rateio fechado' : 'Restante a dividir'}</span>
        <span className="font-bold">{formatBRL(ok ? total : left)}</span>
      </div>
    </div>
  );
};

/** Converte o rateio em R$ para %, normalizando pela soma (fecha sempre 100). */
const rowsToPct = (rows: SplitRow[]) => {
  const valid = rows.filter(r => r.product_id && Number(r.amount) > 0);
  const sum = valid.reduce((s, r) => s + Number(r.amount), 0);
  if (!sum) return [];
  return valid.map(r => ({ product_id: r.product_id, pct: (Number(r.amount) / sum) * 100 }));
};

/** Produto que fica com a maior fatia — usado nas listagens e como fallback. */
const dominantProduct = (rows: SplitRow[]): string | null => {
  const valid = rows.filter(r => r.product_id && Number(r.amount) > 0);
  if (!valid.length) return null;
  return valid.reduce((a, b) => (Number(b.amount) > Number(a.amount) ? b : a)).product_id;
};

const ChargeEditModal: React.FC<{ charge: FinancialRecord; products: Product[]; onClose: () => void; onSaved: (u: Partial<FinancialRecord> & { id: string }) => void }> = ({ charge, products, onClose, onSaved }) => {
  const isPaid = (charge.status as string) === 'Pago';
  const [productId, setProductId] = useState(charge.product_id || '');
  const [value, setValue] = useState(charge.amount || 0);
  const [dueDate, setDueDate] = useState(charge.dueDate || '');
  const [description, setDescription] = useState(charge.description || '');
  const [saving, setSaving] = useState(false);
  const [multi, setMulti] = useState((charge.split_revenue?.length || 0) > 0);
  const [splitRows, setSplitRows] = useState<SplitRow[]>(
    (charge.split_revenue || []).map(s => ({ product_id: s.product_id || '', amount: s.amount })),
  );

  const splitSum = Math.round(splitRows.reduce((s, r) => s + (Number(r.amount) || 0), 0) * 100) / 100;
  const splitOk = !multi || (splitRows.length > 0 && splitSum === Math.round((Number(value) || 0) * 100) / 100
    && splitRows.every(r => r.product_id));

  const save = async () => {
    if (!splitOk) {
      alert('O rateio precisa fechar com o valor da cobrança e todos os produtos precisam estar preenchidos.');
      return;
    }
    setSaving(true);
    try {
      const split = multi ? splitRows.filter(r => r.product_id && Number(r.amount) > 0) : null;
      const finalProduct = multi ? dominantProduct(splitRows) : (productId || null);
      const params: any = {
        recordId: charge.id, paymentId: charge.asaas_payment_id,
        productId: finalProduct,
        splitRevenue: split,
        // Marca como definido na mão: o sync horário para de sobrescrever.
        productManual: true,
      };
      if (!isPaid) { params.value = value; params.dueDate = dueDate; params.description = description; }
      await asaasUpdateCharge(params);
      const updated: Partial<FinancialRecord> & { id: string } = {
        id: charge.id,
        product_id: (finalProduct || undefined) as any,
        split_revenue: (split || undefined) as any,
        product_manual: true,
      };
      if (!isPaid) { updated.amount = Number(value); updated.dueDate = dueDate; updated.competenceDate = dueDate; updated.description = description; }
      onSaved(updated);
    } catch (e: any) {
      alert(`Erro ao salvar cobrança: ${e.message}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell title="Editar Cobrança" icon={<FileText size={20} className="text-mcsystem-500" />} onClose={onClose}>
      <div className="p-6 space-y-4">
        {isPaid && (
          <div className="bg-yellow-50 border border-yellow-200 text-yellow-800 text-xs rounded-lg px-3 py-2">
            Cobrança já paga — no Asaas só dá pra alterar o <b>produto</b> (valor/vencimento ficam travados).
          </div>
        )}
        <div>
          <div className="flex items-center justify-between mb-1">
            <label className={`${labelCls} mb-0`}>Produto</label>
            <label className="flex items-center gap-2 text-xs text-gray-600 cursor-pointer">
              <input
                type="checkbox" checked={multi}
                onChange={e => {
                  setMulti(e.target.checked);
                  if (e.target.checked && splitRows.length === 0) {
                    setSplitRows(productId ? [{ product_id: productId, amount: Number(value) || 0 }] : [{ product_id: '', amount: 0 }]);
                  }
                }}
                className="rounded border-gray-300 text-mcsystem-600 focus:ring-mcsystem-500"
              />
              Mais de um produto (rateio)
            </label>
          </div>
          {multi ? (
            <SplitEditor products={products} total={Number(value) || 0} rows={splitRows} onChange={setSplitRows} />
          ) : (
            <select value={productId} onChange={e => setProductId(e.target.value)} className={inputCls}>
              <option value="">Sem produto</option>
              {products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          )}
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className={labelCls}>Valor (R$)</label>
            <input type="number" step="0.01" min="0" value={value} disabled={isPaid} onChange={e => setValue(parseFloat(e.target.value))} className={`${inputCls} disabled:bg-gray-100 disabled:text-gray-400`} />
          </div>
          <div>
            <label className={labelCls}>Vencimento</label>
            <input type="date" value={dueDate} disabled={isPaid} onChange={e => setDueDate(e.target.value)} className={`${inputCls} disabled:bg-gray-100 disabled:text-gray-400`} />
          </div>
        </div>
        <div>
          <label className={labelCls}>Descrição</label>
          <input type="text" value={description} disabled={isPaid} onChange={e => setDescription(e.target.value)} className={`${inputCls} disabled:bg-gray-100 disabled:text-gray-400`} />
        </div>
      </div>
      <ModalFooter submitting={saving} onClose={onClose} onSubmit={save} label="Salvar" />
    </ModalShell>
  );
};

const SubscriptionEditModal: React.FC<{ sub: Subscription; products: Product[]; onClose: () => void; onSaved: (u: Partial<Subscription> & { id: string }) => void }> = ({ sub, products, onClose, onSaved }) => {
  const [productId, setProductId] = useState(sub.product_id || '');
  const [value, setValue] = useState(sub.value || 0);
  const [nextDueDate, setNextDueDate] = useState(sub.next_due_date || '');
  const [cycle, setCycle] = useState(sub.cycle || 'MONTHLY');
  const [description, setDescription] = useState(sub.description || '');
  const [saving, setSaving] = useState(false);
  const [multi, setMulti] = useState((sub.split_products?.length || 0) > 0);
  const [maxPayments, setMaxPayments] = useState<number | ''>(sub.max_payments || '');
  // O rateio é guardado em %, mas editado em R$ sobre o valor atual da assinatura.
  const [splitRows, setSplitRows] = useState<SplitRow[]>(
    (sub.split_products || []).map(s => ({
      product_id: s.product_id,
      amount: Math.round((sub.value || 0) * s.pct) / 100,
    })),
  );

  const splitSum = Math.round(splitRows.reduce((s, r) => s + (Number(r.amount) || 0), 0) * 100) / 100;
  const splitOk = !multi || (splitRows.length > 0 && splitSum === Math.round((Number(value) || 0) * 100) / 100
    && splitRows.every(r => r.product_id));

  const save = async () => {
    if (!splitOk) {
      alert('O rateio precisa fechar com o valor da assinatura e todos os produtos precisam estar preenchidos.');
      return;
    }
    setSaving(true);
    try {
      const splitProducts = multi ? rowsToPct(splitRows) : null;
      const finalProduct = multi ? dominantProduct(splitRows) : (productId || null);
      const editComputeEnd = (start: string, cy: string, count: number): string => {
        const d = new Date(start + 'T00:00:00');
        const step = cycleStep(cy);
        for (let i = 0; i < count - 1; i++) {
          if (step.days) d.setDate(d.getDate() + step.days);
          else d.setMonth(d.getMonth() + step.months);
        }
        return d.toISOString().slice(0, 10);
      };
      const endDate = maxPayments && maxPayments > 0 && nextDueDate
        ? editComputeEnd(nextDueDate, cycle, maxPayments)
        : (maxPayments === '' && sub.max_payments ? null : undefined);
      const res: any = await asaasUpdateSubscription({
        rowId: sub.id, subscriptionId: sub.asaas_id,
        value, nextDueDate, cycle, description,
        productId: finalProduct,
        splitProducts,
        productManual: true,
        ...(endDate !== undefined ? { endDate: endDate || undefined, maxPayments: maxPayments || undefined } : {}),
      } as any);
      onSaved({
        id: sub.id, product_id: (finalProduct || null) as any,
        split_products: (splitProducts || null) as any,
        value: Number(value), next_due_date: nextDueDate, cycle, description,
        max_payments: maxPayments || undefined,
        end_date: typeof endDate === 'string' ? endDate : undefined,
      });
      const n = res?.chargesUpdated || 0;
      if (multi && n > 0) alert(`Rateio aplicado a ${n} cobrança(s) desta assinatura.`);
    } catch (e: any) {
      alert(`Erro ao salvar assinatura: ${e.message}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell title="Editar Assinatura" icon={<Repeat size={20} className="text-mcsystem-500" />} onClose={onClose}>
      <div className="p-6 space-y-4">
        <div>
          <div className="flex items-center justify-between mb-1">
            <label className={`${labelCls} mb-0`}>Produto</label>
            <label className="flex items-center gap-2 text-xs text-gray-600 cursor-pointer">
              <input
                type="checkbox" checked={multi}
                onChange={e => {
                  setMulti(e.target.checked);
                  if (e.target.checked && splitRows.length === 0) {
                    setSplitRows(productId ? [{ product_id: productId, amount: Number(value) || 0 }] : [{ product_id: '', amount: 0 }]);
                  }
                }}
                className="rounded border-gray-300 text-mcsystem-600 focus:ring-mcsystem-500"
              />
              Mais de um produto (rateio)
            </label>
          </div>
          {multi ? (
            <>
              <SplitEditor products={products} total={Number(value) || 0} rows={splitRows} onChange={setSplitRows} />
              <p className="text-xs text-gray-500 mt-1.5">
                O rateio é guardado em % e aplicado a toda cobrança gerada por esta assinatura —
                continua certo mesmo com desconto ou reajuste.
              </p>
            </>
          ) : (
            <select value={productId} onChange={e => setProductId(e.target.value)} className={inputCls}>
              <option value="">Sem produto</option>
              {products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          )}
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className={labelCls}>Valor (R$)</label>
            <input type="number" step="0.01" min="0" value={value} onChange={e => setValue(parseFloat(e.target.value))} className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>Ciclo</label>
            <select value={cycle} onChange={e => setCycle(e.target.value)} className={inputCls}>
              {CYCLE_OPTIONS.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className={labelCls}>Próx. vencimento</label>
            <input type="date" value={nextDueDate} onChange={e => setNextDueDate(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>Qtd. cobranças</label>
            <input
              type="number" min="1" max="120" step="1"
              value={maxPayments}
              onChange={e => setMaxPayments(e.target.value ? parseInt(e.target.value) : '')}
              className={inputCls}
              placeholder="∞"
            />
          </div>
        </div>
        {maxPayments && maxPayments > 0 && nextDueDate && (
          <p className="text-xs text-gray-500 -mt-2">
            Última cobrança em {(() => {
              const d = new Date(nextDueDate + 'T00:00:00');
              const step = cycleStep(cycle);
              for (let i = 0; i < (maxPayments as number) - 1; i++) {
                if (step.days) d.setDate(d.getDate() + step.days);
                else d.setMonth(d.getMonth() + step.months);
              }
              return d.toLocaleDateString('pt-BR');
            })()}
          </p>
        )}
        <div>
          <label className={labelCls}>Descrição</label>
          <input type="text" value={description} onChange={e => setDescription(e.target.value)} className={inputCls} />
        </div>
      </div>
      <ModalFooter submitting={saving} onClose={onClose} onSubmit={save} label="Salvar" />
    </ModalShell>
  );
};

const ModalFooter: React.FC<{ submitting: boolean; onClose: () => void; onSubmit: () => void; label: string }> = ({ submitting, onClose, onSubmit, label }) => (
  <div className="bg-gray-50 px-6 py-4 border-t border-gray-100 flex justify-end gap-3">
    <button onClick={onClose} disabled={submitting} className="px-4 py-2.5 rounded-lg text-gray-600 font-medium hover:bg-gray-200 transition-colors disabled:opacity-50">Cancelar</button>
    <button onClick={onSubmit} disabled={submitting} className="px-5 py-2.5 bg-mcsystem-900 text-white rounded-lg font-semibold hover:bg-mcsystem-800 transition-colors flex items-center gap-2 disabled:opacity-50">
      {submitting ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}{label}
    </button>
  </div>
);
