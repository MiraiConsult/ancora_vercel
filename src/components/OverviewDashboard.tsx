import React, { useMemo, useState, useRef, useEffect } from 'react';
import { ChartOfAccount, FinancialRecord, Product, Company, Subscription, User, Bank } from '../types';
import {
  ResponsiveContainer, ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend,
  BarChart, LineChart, Cell,
} from 'recharts';
import { ChevronDown, Check, ArrowUp, ArrowDown, X, ExternalLink, ChevronRight, QrCode } from 'lucide-react';
import { ChargeShareModal } from './ChargeShareModal';
import { ClientMovement } from './ClientMovement';
import { computeMovement, MOVEMENT_SCOPES, normName, shiftMes, SystemOverride } from '../lib/clientMovement';
import { supabase } from '../lib/supabaseClient';
import { dataDoLancamento } from '../lib/dataLancamento';
import { abateDespesa, rubricasDeDespesa } from '../lib/abateDespesa';
import { paraDRE } from '../lib/acordoDRE';

interface OverviewDashboardProps {
  records: FinancialRecord[];
  products: Product[];
  companies: Company[];
  subscriptions: Subscription[];
  /** Contas bancárias: o card Saldo segue a conta do Asaas. */
  banks?: Bank[];
  chartOfAccounts?: ChartOfAccount[];
  currentUser: User;
  onNavigate?: (page: string) => void;
}

const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const ALL_MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const NO_PRODUCT = 'Sem produto';

// Paleta categórica validada (CVD-safe, ordem fixa — nunca ciclar)
const SERIES = ['#3c8d10', '#e8833a', '#7c5ce0', '#eda100', '#2a78d6', '#e87ba4'];
// Paleta de status (reservada — nunca usada como série)
const STATUS = { good: '#0ca30c', warning: '#fab219', critical: '#d03b3b' };

const INK = { primary: '#111827', secondary: '#6b7280', muted: '#9ca3af', grid: '#eef0f3' };

const brl = (v: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 }).format(v || 0);
const brlExact = (v: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v || 0);

/** 2026-11-15 → 15/11/2026 */
const fmtDate = (iso?: string) => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '—');
const brlShort = (v: number) => {
  const a = Math.abs(v);
  if (a >= 1_000_000) return `${(v / 1_000_000).toFixed(1)} mi`;
  if (a >= 1_000) return `${(v / 1_000).toFixed(0)} mil`;
  return String(Math.round(v));
};
const pct = (v: number) => `${v.toFixed(1)}%`;

const makeSigla = (name: string) => {
  const stop = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'o', 'a', 'em', 'para']);
  const words = name.trim().split(/\s+/).filter(w => !stop.has(w.toLowerCase()));
  if (words.length >= 2) return words.slice(0, 3).map(w => w[0]).join('').toUpperCase();
  return (words[0] || name).slice(0, 3).toUpperCase();
};
const buildSiglas = (names: string[]) => {
  const map: Record<string, string> = {};
  const used = new Set<string>();
  names.forEach(n => {
    let s = makeSigla(n);
    const base = s; let k = 2;
    while (used.has(s)) s = `${base}${k++}`;
    used.add(s); map[n] = s;
  });
  return map;
};
const endLabel = (text: string, color: string, lastIndex: number) => (props: any) => {
  const { x, y, index } = props;
  if (index !== lastIndex || x == null || y == null) return null;
  return (
    <g>
      <circle cx={x} cy={y} r={3.5} fill={color} stroke="#fff" strokeWidth={2} />
      <text x={x + 9} y={y} dy={4} fill={INK.secondary} fontSize={11} fontWeight={600}>{text}</text>
    </g>
  );
};

const monthlyFactor = (cycle?: string) => {
  switch (cycle) {
    case 'WEEKLY': return 4.333;
    case 'BIWEEKLY': return 2.166;
    case 'QUARTERLY': return 1 / 3;
    case 'SEMIANNUALLY': return 1 / 6;
    case 'YEARLY': return 1 / 12;
    default: return 1;
  }
};

export const OverviewDashboard: React.FC<OverviewDashboardProps> = ({ records, products, companies, subscriptions, banks = [], chartOfAccounts = [], currentUser, onNavigate }) => {
  const productName = (id?: string | null) => products.find(p => p.id === id)?.name || null;
  const companyName = (id?: string) => companies.find(c => c.id === id)?.name || 'Sem cliente';

  // Aporte, empréstimo e transferência são caixa, não faturamento — fora daqui.
  const rubricasDespesa = useMemo(() => rubricasDeDespesa(chartOfAccounts), [chartOfAccounts]);
  // Mesma conta do DRE: acordo só com os 20% da Mirai e sem o repasse ao
  // credor. O saldo da conta Asaas, mais abaixo, segue com os valores cheios.
  const idsAcordo = useMemo(
    () => new Set(products.filter(p => (p.name || '').trim().toLowerCase() === 'acordo').map(p => p.id)),
    [products],
  );
  const validRecords = useMemo(
    () => paraDRE(records.filter(r => !r.needsValidation && !r.non_operating), idsAcordo),
    [records, idsAcordo],
  );

  const availableYears = useMemo(() => {
    // O ano corrente está sempre na lista, mesmo sem lançamento — é nele que
    // a tela abre.
    const years = new Set<number>([new Date().getFullYear()]);
    validRecords.forEach(r => { const y = dataDoLancamento(r).slice(0, 4); if (y) years.add(parseInt(y)); });
    return Array.from(years).filter(Boolean).sort((a, b) => b - a);
  }, [validRecords]);

  const productOptions = useMemo(() => {
    const names = new Set<string>(products.map(p => p.name));
    names.add(NO_PRODUCT);
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [products]);

  // Abre sempre no ano corrente. O maior ano com lançamento podia ser 2028,
  // por causa de parcela de acordo longa.
  const [year, setYear] = useState<number>(new Date().getFullYear());
  const [selectedMonths, setSelectedMonths] = useState<number[]>(ALL_MONTHS);
  const [selectedProducts, setSelectedProducts] = useState<string[] | null>(null);
  const [compareEnabled, setCompareEnabled] = useState(true);
  const [compareYear, setCompareYear] = useState<number>(new Date().getFullYear() - 1);

  const activeProducts = selectedProducts ?? productOptions;
  const productSet = useMemo(() => new Set(activeProducts), [activeProducts]);
  const isProductFiltered = selectedProducts !== null && selectedProducts.length !== productOptions.length;
  const monthsSorted = useMemo(() => [...selectedMonths].sort((a, b) => a - b), [selectedMonths]);

  const recordProductNames = (r: FinancialRecord): string[] =>
    (r.split_revenue && r.split_revenue.length > 0)
      ? r.split_revenue.map(sp => productName(sp.product_id) || NO_PRODUCT)
      : [productName(r.product_id) || NO_PRODUCT];

  const incomeUnderFilter = (r: FinancialRecord): number => {
    if (r.split_revenue && r.split_revenue.length > 0) {
      return r.split_revenue
        .filter(sp => productSet.has(productName(sp.product_id) || NO_PRODUCT))
        .reduce((s, sp) => s + Math.abs(sp.amount), 0);
    }
    return productSet.has(productName(r.product_id) || NO_PRODUCT) ? r.amount : 0;
  };

  const aggregate = (targetYear: number) => {
    const yearStr = String(targetYear);
    const monthIndex = new Map(monthsSorted.map((mi, idx) => [mi, idx]));
    const monthly = monthsSorted.map(mi => ({ month: MONTHS[mi - 1], mi, receita: 0, despesa: 0, saldo: 0 }));

    let totalIncome = 0, totalExpense = 0, receivedIncome = 0, pendingIncome = 0, overdueIncome = 0;
    const byProduct = new Map<string, number>();
    const prodMonthly: Record<string, Record<number, number>> = {};
    const clientsProdMonth: Record<string, Record<number, Set<string>>> = {};
    const statusMap: Record<string, number> = { Pago: 0, Pendente: 0, Atrasado: 0 };
    const byClient = new Map<string, number>();

    validRecords.forEach(r => {
      const d = dataDoLancamento(r);
      if (!d.startsWith(yearStr)) return;
      const mi = parseInt(d.slice(5, 7));
      const idx = monthIndex.get(mi);
      if (idx === undefined) return;

      if (abateDespesa(r, rubricasDespesa)) {
        totalExpense -= r.amount;
        monthly[idx].despesa -= r.amount;
      } else if (r.amount >= 0) {
        const val = incomeUnderFilter(r);
        if (val === 0) return;
        totalIncome += val;
        monthly[idx].receita += val;

        const st = (r.status as string) || 'Pendente';
        if (st === 'Pago') { receivedIncome += val; statusMap.Pago += val; }
        else if (st === 'Atrasado') { overdueIncome += val; statusMap.Atrasado += val; }
        else { pendingIncome += val; statusMap.Pendente += val; }

        const bump = (pn: string, amt: number) => {
          byProduct.set(pn, (byProduct.get(pn) || 0) + amt);
          if (!prodMonthly[pn]) prodMonthly[pn] = {};
          prodMonthly[pn][mi] = (prodMonthly[pn][mi] || 0) + amt;
          if (r.companyId) {
            if (!clientsProdMonth[pn]) clientsProdMonth[pn] = {};
            if (!clientsProdMonth[pn][mi]) clientsProdMonth[pn][mi] = new Set();
            clientsProdMonth[pn][mi].add(r.companyId);
          }
        };
        if (r.split_revenue && r.split_revenue.length > 0) {
          r.split_revenue.forEach(sp => {
            const pn = productName(sp.product_id) || NO_PRODUCT;
            if (productSet.has(pn)) bump(pn, Math.abs(sp.amount));
          });
        } else {
          bump(productName(r.product_id) || NO_PRODUCT, val);
        }
        byClient.set(companyName(r.companyId), (byClient.get(companyName(r.companyId)) || 0) + val);
      } else {
        const abs = Math.abs(r.amount);
        totalExpense += abs;
        monthly[idx].despesa += abs;
      }
    });
    monthly.forEach(m => { m.saldo = m.receita - m.despesa; });

    const balance = totalIncome - totalExpense;
    return {
      monthly, totalIncome, totalExpense, balance,
      margin: totalIncome > 0 ? (balance / totalIncome) * 100 : 0,
      receivedIncome, pendingIncome, overdueIncome,
      overdueRate: totalIncome > 0 ? (overdueIncome / totalIncome) * 100 : 0,
      byProduct, prodMonthly, clientsProdMonth, statusMap, byClient,
    };
  };

  const clientsByMonth = useMemo(() => {
    const map = new Map<string, Set<string>>();
    validRecords.forEach(r => {
      if (r.amount < 0 || !r.companyId || abateDespesa(r, rubricasDespesa)) return;
      if (!recordProductNames(r).some(pn => productSet.has(pn))) return;
      const mk = dataDoLancamento(r).slice(0, 7);
      if (!mk) return;
      if (!map.has(mk)) map.set(mk, new Set());
      map.get(mk)!.add(r.companyId);
    });
    return map;
  }, [validRecords, productSet, products, rubricasDespesa]);

  // Ajustes manuais da lista de clientes (entrada, valor e situação).
  const [overrides, setOverrides] = useState<SystemOverride[]>([]);
  useEffect(() => {
    if (!currentUser?.tenant_id) return;
    let vivo = true;
    supabase.from('client_system_overrides').select('client_id, system, entry_date, exit_date, monthly_value, status')
      .eq('tenant_id', currentUser.tenant_id)
      .then(({ data, error }) => {
        if (error) { console.warn('client_system_overrides:', error.message); return; }
        if (vivo) setOverrides((data || []) as SystemOverride[]);
      });
    return () => { vivo = false; };
  }, [currentUser?.tenant_id]);

  // Repasse (mensageria, ads) não é venda: cobrar só a mensageria não mantém o
  // cliente ativo. Sem isso, quem cancelou seguia ativo no mês do último consumo.
  const recordsMovimento = useMemo(
    () => records.filter(r => !abateDespesa(r, rubricasDespesa)),
    [records, rubricasDespesa],
  );

  const movGeral = useMemo(
    () => computeMovement(recordsMovimento, subscriptions, products, MOVEMENT_SCOPES[0], overrides),
    [recordsMovimento, subscriptions, products, overrides],
  );

  const primary = useMemo(() => aggregate(year),[validRecords, year, monthsSorted, productSet, products, companies, rubricasDespesa]);
  const compare = useMemo(() => compareEnabled ? aggregate(compareYear) : null,
    [validRecords, compareYear, compareEnabled, monthsSorted, productSet, products, companies, rubricasDespesa]);

  const derived = useMemo(() => {
    const now = new Date();
    const nowKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

    const productData = Array.from(primary.byProduct.entries())
      .map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);
    const topProductNames = productData.slice(0, 6).map(p => p.name);
    const prodMonthlyData = monthsSorted.map(mi => {
      const entry: Record<string, any> = { month: MONTHS[mi - 1] };
      topProductNames.forEach(pn => { entry[pn] = primary.prodMonthly[pn]?.[mi] || 0; });
      return entry;
    });

    // Churn e novos vêm do movimento de clientes, o mesmo da seção "Entradas e
    // saídas" — a conta antiga chamava de novo quem só voltou e contava
    // devedor de acordo como cliente.
    const comBase = movGeral.filter(m => m.renovaram.length + m.sairam.length > 0);
    const avgChurn = comBase.length
      ? comBase.reduce((a, m) => a + (m.sairam.length / (m.renovaram.length + m.sairam.length)) * 100, 0) / comBase.length
      : 0;
    const newLastMonth = movGeral.length ? movGeral[movGeral.length - 1].novos.length : 0;

    const clientProdNames = Object.entries(primary.clientsProdMonth)
      .map(([name, months]) => ({ name, total: new Set(Object.values(months).flatMap(s => Array.from(s))).size }))
      .sort((a, b) => b.total - a.total).slice(0, 6).map(p => p.name);
    const activeClientsSeries: Record<string, any>[] = [];
    monthsSorted.forEach(mi => {
      const mk = `${year}-${String(mi).padStart(2, '0')}`;
      if (mk > nowKey) return;
      const entry: Record<string, any> = { month: MONTHS[mi - 1] };
      clientProdNames.forEach(pn => { entry[pn] = primary.clientsProdMonth[pn]?.[mi]?.size || 0; });
      activeClientsSeries.push(entry);
    });

    const today = new Date(); today.setHours(0, 0, 0, 0);
    const aging: Record<string, number> = { 'Vencido': 0, '0-30d': 0, '31-60d': 0, '60d+': 0 };
    validRecords.forEach(r => {
      if (r.amount < 0 || (r.status as string) === 'Pago' || !r.dueDate) return;
      const val = incomeUnderFilter(r);
      if (val === 0) return;
      const due = new Date(r.dueDate + 'T00:00:00');
      const diff = Math.floor((due.getTime() - today.getTime()) / 86400000);
      if (diff < 0) aging['Vencido'] += val;
      else if (diff <= 30) aging['0-30d'] += val;
      else if (diff <= 60) aging['31-60d'] += val;
      else aging['60d+'] += val;
    });
    const agingData = Object.entries(aging).map(([name, value]) => ({ name, value }));

    const statusTotal = primary.statusMap.Pago + primary.statusMap.Pendente + primary.statusMap.Atrasado;
    const statusRows = [
      { name: 'Pago', value: primary.statusMap.Pago, color: STATUS.good },
      { name: 'Pendente', value: primary.statusMap.Pendente, color: STATUS.warning },
      { name: 'Atrasado', value: primary.statusMap.Atrasado, color: STATUS.critical },
    ].map(s => ({ ...s, share: statusTotal ? (s.value / statusTotal) * 100 : 0 }));

    const topClients = Array.from(primary.byClient.entries())
      .map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value).slice(0, 7);

    const evolution = primary.monthly.map((m, i) => ({
      ...m,
      receitaCmp: compare ? (compare.monthly[i]?.receita ?? 0) : undefined,
      despesaCmp: compare ? (compare.monthly[i]?.despesa ?? 0) : undefined,
    }));

    return {
      productData, topProductNames, prodMonthlyData, avgChurn, newLastMonth,
      clientProdNames, activeClientsSeries, agingData, statusRows, topClients, evolution,
    };
  }, [primary, compare, monthsSorted, year, clientsByMonth, validRecords, productSet, movGeral]);

  const recurring = useMemo(() => {
    const active = subscriptions.filter(s =>
      (s.status || 'ACTIVE') === 'ACTIVE' && productSet.has(productName(s.product_id) || NO_PRODUCT));
    const mrr = active.reduce((sum, s) => sum + (s.value || 0) * monthlyFactor(s.cycle), 0);
    const activeSubscribers = new Set(active.map(s => s.client_id).filter(Boolean)).size;
    const byProduct = new Map<string, Set<string>>();
    active.forEach(s => {
      // Assinatura dividida (ex.: Kaivaa + Hello Growth) conta o cliente nos dois produtos.
      const ids = s.split_products?.length ? s.split_products.map(p => p.product_id) : [s.product_id];
      ids.forEach(id => {
        const pn = productName(id) || NO_PRODUCT;
        if (!byProduct.has(pn)) byProduct.set(pn, new Set());
        if (s.client_id) byProduct.get(pn)!.add(s.client_id);
      });
    });
    const activeClientsByProduct = Array.from(byProduct.entries())
      .map(([name, set]) => ({ name, value: set.size })).sort((a, b) => b.value - a.value);
    // Um item por cliente, somando o MRR de todas as assinaturas dele
    const perClient = new Map<string, { label: string; tag?: string; value: number }>();
    active.forEach(s => {
      const key = s.client_id || s.id;
      const cur = perClient.get(key) || { label: companyName(s.client_id), tag: productName(s.product_id) || undefined, value: 0 };
      cur.value += (s.value || 0) * monthlyFactor(s.cycle);
      perClient.set(key, cur);
    });
    const activeClientList = Array.from(perClient.entries())
      .map(([id, v]) => ({ id, label: v.label, sub: 'Assinatura ativa', tag: v.tag, value: v.value }))
      .sort((a, b) => b.value - a.value);
    return { mrr, arr: mrr * 12, activeSubscribers, activeClientsByProduct, activeClientList };
  }, [subscriptions, productSet, products]);

  const arpu = recurring.activeSubscribers > 0 ? recurring.mrr / recurring.activeSubscribers : 0;

  /**
   * Saldo em conta = o do Asaas. O sync lê o saldo lá a cada hora e grava na
   * conta "Asaas"; é esse número que vale. Sem leitura ainda, cai na conta do
   * sistema (saldo inicial + lançamentos pagos da conta).
   */
  const saldoAsaas = useMemo(() => {
    const conta = banks.find(b => b.asaas_balance_at) || banks.find(b => (b.name || '').trim().toLowerCase() === 'asaas');
    if (!conta) return null;
    const movimentos = records.filter(r => r.bankId === conta.id);
    const calculado = (conta.initialBalance || 0)
      + movimentos.filter(r => (r.status as string) === 'Pago').reduce((a, r) => a + (r.amount || 0), 0);
    return {
      conta,
      valor: conta.asaas_balance ?? calculado,
      lidoEm: conta.asaas_balance_at || null,
      movimentos,
    };
  }, [banks, records]);

  /**
   * Um card por sistema: recorrente contratado hoje, clientes com assinatura,
   * receita dos últimos 5 meses (competência) e o total do ano escolhido.
   * MDT soma mensalidades e acordos, que são as duas receitas dele.
   */
  const sistemasResumo = useMemo(() => {
    const mesAtual = new Date().toISOString().slice(0, 7);
    const ultimos = Array.from({ length: 5 }, (_, i) => shiftMes(mesAtual, i - 4));
    const defs = [
      { key: 'HG', nome: 'Hello Growth', produtos: ['hellogrowth', 'hellorating'], nota: 'Faturamento' },
      { key: 'KAIVAA', nome: 'Kaivaa', produtos: ['kaivaa'], nota: 'Faturamento' },
      { key: 'MDT', nome: 'MDT Cobranças', produtos: ['mdtcobrancas', 'acordo'], nota: 'Mensalidades + acordos' },
    ];
    return defs.map(d => {
      const ids = new Set(products.filter(p => d.produtos.includes(normName(p.name))).map(p => p.id));
      const recorrente = new Set(products.filter(p => d.produtos.includes(normName(p.name)) && normName(p.name) !== 'acordo').map(p => p.id));
      const fatia = (r: FinancialRecord) => r.split_revenue?.length
        ? r.split_revenue.filter(sp => sp.product_id && ids.has(sp.product_id)).reduce((a, sp) => a + (sp.amount || 0), 0)
        : (r.product_id && ids.has(r.product_id) ? r.amount : 0);
      const porMes = new Map<string, number>();
      let ano = 0;
      validRecords.forEach(r => {
        if (r.amount <= 0 || abateDespesa(r, rubricasDespesa)) return;
        const v = fatia(r);
        if (!v) return;
        const mk = (r.competenceDate || r.dueDate || '').slice(0, 7);
        porMes.set(mk, (porMes.get(mk) || 0) + v);
        if (mk.startsWith(String(year))) ano += v;
      });
      const ativas = subscriptions.filter(sub => (sub.status || 'ACTIVE').toUpperCase() === 'ACTIVE');
      let mrr = 0;
      const clientes = new Set<string>();
      ativas.forEach(sub => {
        const v = sub.split_products?.length
          ? sub.split_products.filter(sp => sp.product_id && recorrente.has(sp.product_id)).reduce((a, sp) => a + (sub.value || 0) * sp.pct / 100, 0)
          : (sub.product_id && recorrente.has(sub.product_id) ? sub.value || 0 : 0);
        if (!v) return;
        mrr += v;
        if (sub.client_id) clientes.add(sub.client_id);
      });
      const barras = ultimos.map(mk => ({ mes: MONTHS[parseInt(mk.slice(5, 7)) - 1], valor: porMes.get(mk) || 0 }));
      const max = Math.max(1, ...barras.map(b => b.valor));
      return { ...d, mrr, clientes: clientes.size, ano, barras: barras.map(b => ({ ...b, h: b.valor ? Math.max(4, Math.round(b.valor / max * 64)) : 2 })) };
    });
  }, [validRecords, subscriptions, products, year, rubricasDespesa]);
  const ltv = derived.avgChurn > 0 ? arpu / (derived.avgChurn / 100) : null;

  const siglaFat = useMemo(() => buildSiglas(derived.topProductNames), [derived.topProductNames]);
  const siglaCli = useMemo(() => buildSiglas(derived.clientProdNames), [derived.clientProdNames]);

  // ---- Drill-down dos KPIs ----
  const [drill, setDrill] = useState<null | { title: string; rows: DrillRow[]; goTo?: string; semMeses?: boolean }>(null);

  const inPeriod = (r: FinancialRecord) => {
    const d = dataDoLancamento(r);
    if (!d.startsWith(String(year))) return false;
    return monthsSorted.includes(parseInt(d.slice(5, 7)));
  };
  // Lançamento dividido entre produtos (ex.: Kaivaa + Hello Growth) entra em
  // cada produto pela sua parte, respeitando o filtro de produto da tela.
  const splitParts = (r: FinancialRecord) => (r.split_revenue?.length
    ? r.split_revenue
        .map(sp => ({ tag: productName(sp.product_id) || NO_PRODUCT, value: Math.abs(sp.amount) }))
        .filter(p => productSet.has(p.tag))
    : undefined);
  const toRow = (r: FinancialRecord): DrillRow => ({
    id: r.id,
    label: r.description || 'Lançamento',
    sub: companyName(r.companyId),
    tag: (r.split_revenue?.length
      ? (splitParts(r) || []).map(p => p.tag).join(' + ')
      : productName(r.product_id)) || undefined,
    parts: r.amount >= 0 && !abateDespesa(r, rubricasDespesa) ? splitParts(r) : undefined,
    date: dataDoLancamento(r),
    value: r.amount >= 0 && !abateDespesa(r, rubricasDespesa) ? incomeUnderFilter(r) : r.amount,
    status: r.status as string,
    record: r,
  });
  const incomeRows = (extra?: (r: FinancialRecord) => boolean) =>
    validRecords.filter(r => r.amount >= 0 && !abateDespesa(r, rubricasDespesa) && inPeriod(r) && incomeUnderFilter(r) !== 0 && (!extra || extra(r)))
      .sort((a, b) => dataDoLancamento(b).localeCompare(dataDoLancamento(a))).map(toRow);

  /** semMeses: a data da linha não é competência (ex.: próximo vencimento), então não vira evolução mensal. */
  const openDrill = (title: string, rows: DrillRow[], goTo?: string, semMeses?: boolean) => setDrill({ title, rows, goTo, semMeses });

  // Receita por cliente por mês — base para o drill de churn
  /**
   * Clientes que saíram + quanto faturavam no último mês antes de sair.
   * Mesma regra da seção "Clientes: entradas e saídas" (movGeral): devedor de
   * acordo não é cliente, e mês é competência.
   */
  const churnedRows = useMemo((): DrillRow[] => {
    const acordo = new Set(products.filter(p => normName(p.name) === 'acordo').map(p => p.id));
    const receita = new Map<string, number>();
    validRecords.forEach(r => {
      if (r.amount <= 0 || !r.companyId || abateDespesa(r, rubricasDespesa)) return;
      const val = r.split_revenue?.length
        ? r.split_revenue.filter(sp => !(sp.product_id && acordo.has(sp.product_id))).reduce((a, sp) => a + (sp.amount || 0), 0)
        : (r.product_id && acordo.has(r.product_id) ? 0 : r.amount);
      if (!val) return;
      const k = `${(r.competenceDate || r.dueDate || '').slice(0, 7)}|${r.companyId}`;
      receita.set(k, (receita.get(k) || 0) + val);
    });
    return movGeral.flatMap(m => {
      const anterior = shiftMes(m.mes, -1);
      return m.sairam.map(cid => ({
        id: `${m.mes}-${cid}`,
        label: companyName(cid),
        sub: `Última cobrança em ${MONTHS[parseInt(anterior.slice(5, 7)) - 1]}/${anterior.slice(2, 4)}`,
        date: `${m.mes}-01`,
        value: receita.get(`${anterior}|${cid}`) || 0,
      }));
    }).sort((a, b) => b.value - a.value);
  }, [movGeral, validRecords, products, companies]);

  const monthsLabel = monthsSorted.length === 0 ? 'Nenhum'
    : monthsSorted.length === 12 ? 'Ano cheio'
    : monthsSorted.length === 1 ? MONTHS[monthsSorted[0] - 1]
    : isContiguous(monthsSorted) ? `${MONTHS[monthsSorted[0] - 1]}–${MONTHS[monthsSorted[monthsSorted.length - 1] - 1]}`
    : `${monthsSorted.length} meses`;
  const productsLabel = isProductFiltered ? `${activeProducts.length} de ${productOptions.length}` : 'Todos';
  const scopeLabel = `${isProductFiltered ? `${activeProducts.length} produtos` : 'todos os produtos'} · ${year}`;

  return (
    <div className="-m-8">
      {/* Barra de filtros */}
      <div className="sticky top-0 z-30 bg-mcsystem-50/95 backdrop-blur px-8 py-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <p className="text-xs font-semibold uppercase tracking-[0.08em] text-mcsystem-700">
            Visão geral · {scopeLabel}{compare ? ` contra ${compareYear}` : ''}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Pill label="Ano" value={String(year)}>
              {close => (
                <div className="p-1">
                  {availableYears.map(y => (
                    <Option key={y} active={y === year} onClick={() => { setYear(y); close(); }}>{y}</Option>
                  ))}
                </div>
              )}
            </Pill>

            <Pill label="Meses" value={monthsLabel}>
              {() => (
                <div className="p-3 w-72">
                  <div className="grid grid-cols-4 gap-1.5 mb-3">
                    {MONTHS.map((m, i) => {
                      const on = selectedMonths.includes(i + 1);
                      return (
                        <button key={m} onClick={() => setSelectedMonths(prev =>
                          prev.includes(i + 1) ? prev.filter(x => x !== i + 1) : [...prev, i + 1].sort((a, b) => a - b))}
                          className={`py-1.5 rounded-lg text-xs font-semibold capitalize transition-colors ${on ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-500 hover:bg-gray-200'}`}>
                          {m}
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex justify-between text-xs border-t border-gray-100 pt-2">
                    <button onClick={() => setSelectedMonths(ALL_MONTHS)} className="text-gray-700 font-medium hover:underline">Ano cheio</button>
                    <button onClick={() => setSelectedMonths([new Date().getMonth() + 1])} className="text-gray-700 font-medium hover:underline">Mês atual</button>
                    <button onClick={() => setSelectedMonths(ALL_MONTHS.slice(0, new Date().getMonth() + 1))} className="text-gray-700 font-medium hover:underline">Até hoje</button>
                    {/* Desmarca tudo, para escolher só os meses que interessam. */}
                    <button onClick={() => setSelectedMonths([])} className="text-red-600 font-medium hover:underline">Limpar</button>
                  </div>
                </div>
              )}
            </Pill>

            <Pill label="Produtos" value={productsLabel}>
              {() => (
                <div className="p-2 w-64 max-h-72 overflow-y-auto">
                  <div className="flex justify-between px-2 pb-2 mb-1 border-b border-gray-100 text-xs">
                    <button onClick={() => setSelectedProducts(null)} className="text-gray-700 font-medium hover:underline">Todos</button>
                    <button onClick={() => setSelectedProducts([])} className="text-red-500 font-medium hover:underline">Limpar</button>
                  </div>
                  {productOptions.map(opt => {
                    const on = activeProducts.includes(opt);
                    return (
                      <button key={opt} onClick={() => {
                        const next = on ? activeProducts.filter(o => o !== opt) : [...activeProducts, opt];
                        setSelectedProducts(next.length === productOptions.length ? null : next);
                      }} className="w-full flex items-center gap-2.5 px-2 py-1.5 rounded-lg hover:bg-gray-50 text-left">
                        <span className={`h-4 w-4 rounded border flex items-center justify-center flex-shrink-0 ${on ? 'bg-gray-900 border-gray-900' : 'border-gray-300'}`}>
                          {on && <Check size={11} className="text-white" strokeWidth={3} />}
                        </span>
                        <span className="text-sm text-gray-700 truncate">{opt}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </Pill>

            <Pill label="Comparar com" value={compareEnabled ? String(compareYear) : 'Desligado'}>
              {close => (
                <div className="p-1 w-48">
                  <Option active={!compareEnabled} onClick={() => { setCompareEnabled(false); close(); }}>Desligado</Option>
                  {[...new Set([...availableYears, year - 1, year - 2])].sort((a, b) => b - a).filter(y => y !== year).map(y => (
                    <Option key={y} active={compareEnabled && y === compareYear}
                      onClick={() => { setCompareYear(y); setCompareEnabled(true); close(); }}>{y} · mesmos meses</Option>
                  ))}
                </div>
              )}
            </Pill>
          </div>
        </div>
      </div>

      <div className="px-8 py-8 space-y-10">
        {/* Resumo */}
        <section className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4">
            <Kpi dark label="Recorrente (MRR)" value={brl(recurring.mrr)} hint={`ARR ${brl(recurring.arr)}`}
              onClick={() => openDrill('Assinaturas ativas', subscriptions
                .filter(s => (s.status || 'ACTIVE') === 'ACTIVE' && productSet.has(productName(s.product_id) || NO_PRODUCT))
                .sort((a, b) => (b.value || 0) - (a.value || 0))
                .map(s => ({
                  id: s.id, label: s.description || 'Assinatura', sub: companyName(s.client_id),
                  tag: s.split_products?.length
                    ? s.split_products.map(p => productName(p.product_id) || NO_PRODUCT).join(' + ')
                    : productName(s.product_id) || undefined,
                  parts: s.split_products?.length
                    ? s.split_products.map(p => ({ tag: productName(p.product_id) || NO_PRODUCT, value: (s.value || 0) * p.pct / 100 }))
                    : undefined,
                  date: s.next_due_date,
                  value: s.value || 0, status: s.cycle,
                })), 'billing', true)} />
            <Kpi label="Receita total" value={brl(primary.totalIncome)}
              delta={compare ? deltaOf(primary.totalIncome, compare.totalIncome) : null} compareYear={compareYear}
              onClick={() => openDrill('Receita total', incomeRows(), 'entries')} />
            <Kpi label="Clientes ativos" value={String(recurring.activeSubscribers)}
              hint={`+${derived.newLastMonth} novos · ${movGeral.length ? movGeral[movGeral.length - 1].sairam.length : 0} saíram no mês`}
              onClick={() => openDrill('Clientes com assinatura ativa', recurring.activeClientList, 'companies')} />
            <Kpi label="Retenção" value={pct(100 - derived.avgChurn)} tone="text-mcsystem-700" hint={`média mensal · churn ${pct(derived.avgChurn)}`}
              onClick={() => openDrill('Clientes perdidos e receita que saiu', churnedRows, 'companies')} />
            <Kpi label="Em atraso" value={brl(primary.overdueIncome)} tone="text-[#a3470f]" hint={`${pct(primary.overdueRate)} da receita`}
              onClick={() => openDrill('Cobranças em atraso', incomeRows(r => (r.status as string) === 'Atrasado'), 'entries')} />
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Kpi compact label="Recebido" value={brl(primary.receivedIncome)}
              delta={compare ? deltaOf(primary.receivedIncome, compare.receivedIncome) : null} compareYear={compareYear}
              onClick={() => openDrill('Recebido', incomeRows(r => (r.status as string) === 'Pago'), 'entries')} />
            <Kpi compact label="A receber" value={brl(primary.pendingIncome)}
              onClick={() => openDrill('A receber', incomeRows(r => (r.status as string) === 'Pendente'), 'entries')} />
            {saldoAsaas ? (
              <Kpi compact label="Saldo no Asaas" value={brlExact(saldoAsaas.valor)}
                tone={saldoAsaas.valor < 0 ? 'text-red-600' : undefined}
                hint={`${saldoAsaas.lidoEm
                  ? `conferido ${new Date(saldoAsaas.lidoEm).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`
                  : 'ainda não conferido'} · resultado ${brl(primary.balance)} (${pct(primary.margin)})`}
                onClick={() => openDrill('Movimentações da conta Asaas',
                  saldoAsaas.movimentos.filter(r => (r.status as string) === 'Pago')
                    .sort((a, b) => (b.paymentDate || b.dueDate || '').localeCompare(a.paymentDate || a.dueDate || ''))
                    .map(r => ({ ...toRow(r), value: r.amount, date: r.paymentDate || r.dueDate })), 'entries')} />
            ) : (
              <Kpi compact label="Saldo" value={brl(primary.balance)} hint={`Margem ${pct(primary.margin)}`}
                delta={compare ? deltaOf(primary.balance, compare.balance) : null} compareYear={compareYear}
                onClick={() => openDrill('Despesas do período',
                  validRecords.filter(r => (r.amount < 0 || abateDespesa(r, rubricasDespesa)) && inPeriod(r))
                    .sort((a, b) => dataDoLancamento(b).localeCompare(dataDoLancamento(a))).map(toRow), 'entries')} />
            )}
            <Kpi compact label="ARPU" value={brl(arpu)} hint={ltv !== null ? `LTV ${brl(ltv)}` : undefined}
              onClick={() => openDrill('Receita recorrente por cliente', recurring.activeClientList, 'companies')} />
          </div>
          {isProductFiltered && (
            <p className="text-xs text-mirai-muted bg-white border border-[rgba(11,20,11,0.08)] rounded-xl px-4 py-2.5">
              Filtro de produto ativo — despesas não são classificadas por produto, então Saldo considera a despesa total do período.
            </p>
          )}
        </section>

        {/* Entradas e saídas de clientes */}
        <section>
          <ClientMovement records={recordsMovimento} subscriptions={subscriptions} products={products} companies={companies}
            overrides={overrides} setOverrides={setOverrides} tenantId={currentUser?.tenant_id} />
        </section>

        {/* Sistemas */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <SectionTitle title="Sistemas" context="recorrente hoje e receita dos últimos 5 meses" />
            {onNavigate && (
              <button onClick={() => onNavigate('systems')} className="text-[13px] font-semibold text-mcsystem-700 hover:text-mirai-ink">
                Abrir detalhe por sistema →
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {sistemasResumo.map(sis => (
              <button key={sis.key} type="button" onClick={() => onNavigate?.('systems')}
                className="text-left bg-white border border-[rgba(11,20,11,0.08)] rounded-[22px] p-5 flex flex-col gap-4 hover:border-[rgba(11,20,11,0.18)] hover:shadow-sm transition-all">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-display text-lg font-semibold text-mirai-ink">{sis.nome}</span>
                  <span className="text-xs text-mirai-muted">{sis.clientes} clientes</span>
                </div>
                <div>
                  <p className="text-xs text-mirai-muted">Recorrente hoje</p>
                  <p className="font-display text-[26px] font-semibold tracking-tight text-mirai-ink tabular-nums">{brlExact(sis.mrr)}</p>
                </div>
                <div className="space-y-1.5">
                  <div aria-hidden="true" className="grid grid-cols-5 gap-1.5 items-end h-16">
                    {sis.barras.map((b, i) => (
                      <div key={i} title={`${b.mes}: ${brlExact(b.valor)}`} className="rounded-md"
                        style={{ height: b.h, background: i === sis.barras.length - 1 ? '#3c8d10' : '#cfe8b4' }} />
                    ))}
                  </div>
                  <div className="grid grid-cols-5 gap-1.5 text-[11px] text-mirai-muted text-center">
                    {sis.barras.map((b, i) => <span key={i}>{b.mes}</span>)}
                  </div>
                </div>
                <div className="flex justify-between gap-2 pt-3 border-t border-[rgba(11,20,11,0.08)] text-[13px]">
                  <span className="text-mirai-muted">{sis.nota} {year}</span>
                  <span className="font-bold text-mirai-ink tabular-nums">{brl(sis.ano)}</span>
                </div>
              </button>
            ))}
          </div>
        </section>

        {/* Top clientes */}
        <section>
          <Panel title="Top clientes" subtitle={`Receita no período · ${year}`}>
            {derived.topClients.length === 0 ? (
              <p className="py-10 text-center text-sm text-mirai-muted">Sem receita no período</p>
            ) : (
              <ol className="space-y-3">
                {derived.topClients.map((c, i) => (
                  <li key={c.name} className="grid grid-cols-[24px_minmax(120px,260px)_minmax(0,1fr)_110px] gap-3 items-center text-sm">
                    <span className="font-bold text-[#8a978c] tabular-nums">{i + 1}</span>
                    <span className="truncate text-mirai-ink" title={c.name}>{c.name}</span>
                    <span aria-hidden="true" className="h-2.5 rounded-full bg-mcsystem-100 block">
                      <span className="block h-2.5 rounded-full bg-mcsystem-600" style={{ width: `${(c.value / derived.topClients[0].value) * 100}%` }} />
                    </span>
                    <span className="text-right font-bold tabular-nums text-mirai-ink">{brl(c.value)}</span>
                  </li>
                ))}
              </ol>
            )}
          </Panel>
        </section>

        {/* Recebíveis */}
        <section className="space-y-4">
          <SectionTitle title="Recebíveis" context="aging e situação das cobranças" />
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            <Panel title="Aging de recebíveis" subtitle="A receber por vencimento">
              <ChartBox>
                <BarChart data={derived.agingData} margin={{ top: 16, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid stroke={INK.grid} vertical={false} />
                  <XAxis dataKey="name" tick={{ fontSize: 12, fill: INK.secondary }} axisLine={false} tickLine={false} dy={6} interval={0} />
                  <YAxis tickFormatter={brlShort} tick={axisTick} axisLine={false} tickLine={false} width={54} />
                  <Tooltip {...tooltipProps} formatter={(v: any) => brlExact(v)} />
                  <Bar dataKey="value" name="A receber" radius={[4, 4, 0, 0]} maxBarSize={56}
                    label={{ position: 'top', formatter: (v: any) => brl(v), fontSize: 11, fill: INK.secondary }}>
                    {derived.agingData.map((_, i) => (
                      <Cell key={i} fill={i === 0 ? STATUS.critical : SERIES[4]} />
                    ))}
                  </Bar>
                </BarChart>
              </ChartBox>
            </Panel>

            <Panel title="Situação das cobranças" subtitle={`Receita do período · ${year}`}>
              <div className="h-72 flex flex-col justify-center gap-5">
                <div className="flex h-3 rounded-full overflow-hidden bg-gray-100 gap-0.5">
                  {derived.statusRows.filter(s => s.value > 0).map(s => (
                    <div key={s.name} style={{ width: `${s.share}%`, background: s.color }} />
                  ))}
                </div>
                <div className="space-y-3">
                  {derived.statusRows.map(s => (
                    <div key={s.name} className="flex items-center justify-between">
                      <div className="flex items-center gap-2.5">
                        <span className="h-2.5 w-2.5 rounded-full" style={{ background: s.color }} />
                        <span className="text-sm font-medium text-gray-700">{s.name}</span>
                      </div>
                      <div className="flex items-center gap-4">
                        <span className="text-sm font-semibold text-gray-900 tabular-nums">{brlExact(s.value)}</span>
                        <span className="text-xs text-gray-400 tabular-nums w-12 text-right">{pct(s.share)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </Panel>
          </div>
        </section>

        <p className="text-xs text-gray-400 pb-2">
          Churn e novos clientes calculados a partir do histórico de cobranças. MRR, ARPU e base ativa consideram as assinaturas ativas.
        </p>
      </div>

      {drill && (
        <DrillModal
          title={drill.title}
          rows={drill.rows}
          semMeses={drill.semMeses}
          onClose={() => setDrill(null)}
          onGoTo={drill.goTo && onNavigate ? () => { onNavigate(drill.goTo!); setDrill(null); } : undefined}
        />
      )}
    </div>
  );
};

// ---------- Drill-down ----------

interface DrillRow {
  id: string;
  label: string;
  sub?: string;
  tag?: string;
  /** Partes por produto, quando o lançamento é dividido entre produtos. */
  parts?: { tag: string; value: number }[];
  date?: string;
  value: number;
  status?: string;
  /** Lançamento de origem — com ele a linha abre boleto, PIX e link do Asaas. */
  record?: FinancialRecord;
}

/** Produto → valor da linha; linha dividida conta em cada produto pela sua parte. */
const rowParts = (r: DrillRow) => (r.parts?.length ? r.parts : [{ tag: r.tag || 'Sem produto', value: r.value }]);

const statusChip = (s?: string) => {
  if (!s) return null;
  const map: Record<string, string> = {
    Pago: 'text-green-700 bg-green-50',
    Pendente: 'text-amber-700 bg-amber-50',
    Atrasado: 'text-red-700 bg-red-50',
  };
  return <span className={`text-[11px] font-medium px-2 py-0.5 rounded-md ${map[s] || 'text-gray-500 bg-gray-100'}`}>{s}</span>;
};

const DrillModal: React.FC<{ title: string; rows: DrillRow[]; onClose: () => void; onGoTo?: () => void; semMeses?: boolean }> = ({ title, rows, onClose, onGoTo, semMeses }) => {
  const [tab, setTab] = useState<'CHART' | 'LIST'>('CHART');
  /** Produto clicado no gráfico: abre a tabela de clientes ao lado. */
  const [produtoSel, setProdutoSel] = useState<string | null>(null);
  /** Cliente clicado na tabela do produto: abre as cobranças dele. */
  const [clienteSel, setClienteSel] = useState<string | null>(null);
  /** Mês clicado na evolução mensal: lista as linhas dele logo abaixo. */
  const [mesSel, setMesSel] = useState<string | null>(null);
  /** Cobrança aberta para pegar link, PIX e boleto e mandar ao cliente. */
  const [shareRow, setShareRow] = useState<DrillRow | null>(null);
  const shareBtn = (r: DrillRow) => r.record?.asaas_payment_id ? (
    <button onClick={e => { e.stopPropagation(); setShareRow(r); }}
      title="Link, PIX e boleto para mandar ao cliente"
      className="p-1.5 rounded-md text-gray-400 hover:text-mcsystem-600 hover:bg-mcsystem-50 inline-flex align-middle">
      <QrCode size={14} />
    </button>
  ) : null;
  const total = rows.reduce((s, r) => s + r.value, 0);

  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [onClose]);

  // Evolução mensal a partir das próprias linhas
  const byMonth = useMemo(() => {
    const m = new Map<string, number>();
    rows.forEach(r => {
      if (!r.date) return;
      const k = r.date.slice(0, 7);
      m.set(k, (m.get(k) || 0) + r.value);
    });
    return Array.from(m.entries()).sort((a, b) => a[0].localeCompare(b[0]))
      .map(([k, v]) => ({ key: k, month: MONTHS[parseInt(k.slice(5, 7)) - 1] || k, value: v }));
  }, [rows]);

  const linhasDoMes = useMemo(() => (mesSel
    ? rows.filter(r => (r.date || '').startsWith(mesSel)).sort((a, b) => Math.abs(b.value) - Math.abs(a.value))
    : []), [rows, mesSel]);

  // Quebra por produto
  const byTag = useMemo(() => {
    const m = new Map<string, number>();
    rows.forEach(r => rowParts(r).forEach(p => m.set(p.tag, (m.get(p.tag) || 0) + p.value)));
    return Array.from(m.entries()).map(([name, value]) => ({ name, value }))
      .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  }, [rows]);

  // Quebra por status (quando houver)
  const byStatus = useMemo(() => {
    const m = new Map<string, number>();
    rows.forEach(r => { if (r.status) m.set(r.status, (m.get(r.status) || 0) + r.value); });
    return Array.from(m.entries()).map(([name, value]) => ({ name, value }));
  }, [rows]);

  // Clientes do produto clicado, do maior valor para o menor
  const clientesDoProduto = useMemo(() => {
    if (!produtoSel) return [];
    const m = new Map<string, { value: number; n: number; linhas: { r: DrillRow; parte: number }[] }>();
    rows.forEach(r => {
      const parte = rowParts(r).filter(p => p.tag === produtoSel).reduce((s, p) => s + p.value, 0);
      if (!rowParts(r).some(p => p.tag === produtoSel)) return;
      const k = r.sub || 'Sem cliente';
      const c = m.get(k) || { value: 0, n: 0, linhas: [] as { r: DrillRow; parte: number }[] };
      c.value += parte; c.n += 1;
      c.linhas.push({ r, parte });
      m.set(k, c);
    });
    return Array.from(m.entries()).map(([name, c]) => ({
      name, ...c,
      linhas: c.linhas.sort((a, b) => (a.r.date || '').localeCompare(b.r.date || '')),
    })).sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  }, [rows, produtoSel]);

  useEffect(() => { setClienteSel(null); }, [produtoSel]);

  const hasMonth = !semMeses && byMonth.length > 1;
  const hasTag = byTag.length > 1;
  const hasCharts = hasMonth || hasTag;

  return (
    <>
    <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-[200] flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-5xl max-h-[88vh] flex flex-col animate-in fade-in zoom-in-95 duration-150"
        onClick={e => e.stopPropagation()}>
        {/* Header */}
        <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h3 className="font-bold text-gray-900 truncate">{title}</h3>
            <p className="text-xs text-gray-400 mt-0.5">{rows.length} registro(s) · <span className="font-semibold text-gray-600">{brlExact(total)}</span></p>
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            {hasCharts && (
              <div className="flex bg-gray-100 rounded-lg p-0.5">
                <button onClick={() => setTab('CHART')}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${tab === 'CHART' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
                  Gráficos
                </button>
                <button onClick={() => setTab('LIST')}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${tab === 'LIST' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
                  Lançamentos
                </button>
              </div>
            )}
            {onGoTo && (
              <button onClick={onGoTo}
                className="text-xs font-semibold text-gray-700 hover:text-gray-900 border border-gray-200 hover:border-gray-300 rounded-lg px-3 py-1.5 flex items-center gap-1.5">
                Abrir módulo <ExternalLink size={12} />
              </button>
            )}
            <button onClick={onClose} className="p-1.5 text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-lg">
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="overflow-y-auto">
          {rows.length === 0 ? (
            <div className="py-20 text-center text-gray-300 text-sm">Nenhum registro no período</div>
          ) : (tab === 'CHART' && hasCharts) ? (
            <div className="p-6 space-y-6">
              {hasMonth && (
                <div>
                  <h4 className="text-sm font-semibold text-gray-800 mb-1">Evolução mensal</h4>
                  <p className="text-xs text-gray-400 mb-3">Distribuição do valor ao longo dos meses · clique num mês para ver o detalhe</p>
                  <div className="h-56">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={byMonth} margin={{ top: 16, right: 8, left: 0, bottom: 0 }}>
                        <CartesianGrid stroke={INK.grid} vertical={false} />
                        <XAxis dataKey="month" tick={axisTick} axisLine={false} tickLine={false} dy={6} />
                        <YAxis tickFormatter={brlShort} tick={axisTick} axisLine={false} tickLine={false} width={54} />
                        <Tooltip {...tooltipProps} formatter={(v: any) => brlExact(v)} />
                        <Bar dataKey="value" name="Valor" radius={[4, 4, 0, 0]} maxBarSize={34} cursor="pointer"
                          onClick={(d: any) => setMesSel(m => (m === d?.key ? null : d?.key ?? null))}
                          label={{ position: 'top', formatter: (v: any) => brlShort(v), fontSize: 10, fill: INK.muted }}>
                          {byMonth.map((d, i) => (
                            <Cell key={i} fill={d.value < 0 ? STATUS.critical : SERIES[0]}
                              fillOpacity={mesSel && mesSel !== d.key ? 0.3 : 1} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                  {mesSel && (
                    <div className="mt-4 border border-gray-100 rounded-xl overflow-hidden">
                      <div className="px-4 py-2.5 bg-gray-50 flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-gray-800">
                          {MONTHS[parseInt(mesSel.slice(5, 7)) - 1]}/{mesSel.slice(2, 4)} · {linhasDoMes.length} registro(s) · {brlExact(linhasDoMes.reduce((a, r) => a + r.value, 0))}
                        </span>
                        <button onClick={() => setMesSel(null)} title="Fechar"
                          className="p-1 text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-md"><X size={14} /></button>
                      </div>
                      <div className="max-h-64 overflow-y-auto">
                        <table className="w-full text-sm">
                          <tbody className="divide-y divide-gray-100">
                            {linhasDoMes.map(r => (
                              <tr key={r.id} className="hover:bg-gray-50">
                                <td className="px-4 py-2">
                                  <div className="font-medium text-gray-800">{r.label}</div>
                                  {(r.sub || r.tag) && (
                                    <div className="text-xs text-gray-400 flex items-center gap-2 mt-0.5">
                                      {r.sub}
                                      {r.tag && <span className="text-[11px] bg-gray-100 text-gray-600 px-1.5 py-0.5 rounded">{r.tag}</span>}
                                    </div>
                                  )}
                                </td>
                                <td className="px-4 py-2 w-24">{statusChip(r.status)}</td>
                                <td className="px-1 py-2 w-8">{shareBtn(r)}</td>
                                <td className={`px-4 py-2 text-right tabular-nums font-semibold whitespace-nowrap ${r.value < 0 ? 'text-red-600' : 'text-gray-900'}`}>
                                  {brlExact(r.value)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {hasTag && (
                  <div>
                    <h4 className="text-sm font-semibold text-gray-800 mb-1">Por produto</h4>
                    <p className="text-xs text-gray-400 mb-3">Composição do total · clique num produto para ver os clientes</p>
                    <div className="h-56">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart layout="vertical" data={byTag} margin={{ top: 4, right: 64, left: 8, bottom: 4 }}>
                          <CartesianGrid stroke={INK.grid} horizontal={false} />
                          <XAxis type="number" tickFormatter={brlShort} tick={axisTick} axisLine={false} tickLine={false} />
                          <YAxis type="category" dataKey="name" width={120} tick={{ fontSize: 11, fill: INK.secondary }} axisLine={false} tickLine={false} />
                          <Tooltip {...tooltipProps} formatter={(v: any) => brlExact(v)} />
                          <Bar dataKey="value" name="Valor" radius={[0, 4, 4, 0]} maxBarSize={18} cursor="pointer"
                            onClick={(d: any) => setProdutoSel(p => (p === d?.name ? null : d?.name ?? null))}
                            label={{ position: 'right', formatter: (v: any) => brlShort(v), fontSize: 10, fill: INK.muted }}>
                            {byTag.map((d, i) => (
                              <Cell key={i} fill={SERIES[i % SERIES.length]}
                                fillOpacity={produtoSel && produtoSel !== d.name ? 0.3 : 1} />
                            ))}
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                )}

                {produtoSel ? (
                  <div>
                    <div className="flex items-start justify-between gap-2 mb-3">
                      <div>
                        <h4 className="text-sm font-semibold text-gray-800 mb-1">Clientes · {produtoSel}</h4>
                        <p className="text-xs text-gray-400">
                          {clientesDoProduto.length} cliente(s) · {brlExact(clientesDoProduto.reduce((a, c) => a + c.value, 0))}
                        </p>
                      </div>
                      <button onClick={() => setProdutoSel(null)} title="Fechar"
                        className="p-1 text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-md"><X size={14} /></button>
                    </div>
                    <div className="max-h-72 overflow-y-auto border border-gray-100 rounded-xl">
                      <table className="w-full text-sm">
                        <tbody className="divide-y divide-gray-100">
                          {clientesDoProduto.map(c => {
                            const aberto = clienteSel === c.name;
                            return (
                              <React.Fragment key={c.name}>
                                <tr onClick={() => setClienteSel(aberto ? null : c.name)}
                                  className={`cursor-pointer ${aberto ? 'bg-gray-50' : 'hover:bg-gray-50'}`}>
                                  <td className="px-3 py-2 text-gray-800">
                                    <span className="inline-flex items-center gap-1">
                                      <ChevronRight size={13} className={`text-gray-400 transition-transform ${aberto ? 'rotate-90' : ''}`} />
                                      {c.name}
                                    </span>
                                    {c.n > 1 && <span className="ml-1.5 text-[11px] text-gray-400">{c.n} lanç.</span>}
                                  </td>
                                  <td className={`px-3 py-2 text-right tabular-nums font-semibold whitespace-nowrap ${c.value < 0 ? 'text-red-600' : 'text-gray-900'}`}>
                                    {brlExact(c.value)}
                                  </td>
                                </tr>
                                {aberto && c.linhas.map(({ r, parte }) => (
                                  <tr key={`${c.name}-${r.id}`} className="bg-gray-50/60">
                                    <td className="pl-8 pr-3 py-1.5">
                                      <div className="text-xs text-gray-700 truncate max-w-[16rem]" title={r.label}>{r.label}</div>
                                      <div className="text-[11px] text-gray-400 flex items-center gap-2 mt-0.5">
                                        {fmtDate(r.date)}
                                        {statusChip(r.status)}
                                      </div>
                                    </td>
                                    <td className={`px-3 py-1.5 text-right text-xs tabular-nums whitespace-nowrap ${parte < 0 ? 'text-red-600' : 'text-gray-700'}`}>
                                      {shareBtn(r)}
                                      {brlExact(parte)}
                                    </td>
                                  </tr>
                                ))}
                              </React.Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : byStatus.length > 1 && (
                  <div>
                    <h4 className="text-sm font-semibold text-gray-800 mb-1">Por situação</h4>
                    <p className="text-xs text-gray-400 mb-3">Distribuição por status</p>
                    <div className="h-56">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart layout="vertical" data={byStatus} margin={{ top: 4, right: 64, left: 8, bottom: 4 }}>
                          <CartesianGrid stroke={INK.grid} horizontal={false} />
                          <XAxis type="number" tickFormatter={brlShort} tick={axisTick} axisLine={false} tickLine={false} />
                          <YAxis type="category" dataKey="name" width={90} tick={{ fontSize: 11, fill: INK.secondary }} axisLine={false} tickLine={false} />
                          <Tooltip {...tooltipProps} formatter={(v: any) => brlExact(v)} />
                          <Bar dataKey="value" name="Valor" radius={[0, 4, 4, 0]} maxBarSize={18}
                            label={{ position: 'right', formatter: (v: any) => brlShort(v), fontSize: 10, fill: INK.muted }}>
                            {byStatus.map((d, i) => (
                              <Cell key={i} fill={d.name === 'Pago' ? STATUS.good : d.name === 'Atrasado' ? STATUS.critical : STATUS.warning} />
                            ))}
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <table className="w-full text-sm">
              <tbody className="divide-y divide-gray-100">
                {rows.map(r => (
                  <tr key={r.id} className="hover:bg-gray-50">
                    <td className="px-6 py-3">
                      <div className="font-medium text-gray-800 truncate max-w-md">{r.label}</div>
                      <div className="text-xs text-gray-400 flex items-center gap-2 mt-0.5">
                        {r.sub}
                        {r.tag && <span className="text-[11px] bg-gray-100 text-gray-600 px-1.5 py-0.5 rounded">{r.tag}</span>}
                      </div>
                    </td>
                    <td className="px-3 py-3 text-gray-500 text-xs whitespace-nowrap">{fmtDate(r.date)}</td>
                    <td className="px-3 py-3">{statusChip(r.status)}</td>
                    <td className="px-1 py-3 w-8">{shareBtn(r)}</td>
                    <td className={`px-6 py-3 text-right font-semibold tabular-nums whitespace-nowrap ${r.value < 0 ? 'text-red-600' : 'text-gray-900'}`}>
                      {brlExact(r.value)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
    {/* Fora do overlay: lá dentro, clicar no modal de envio fecharia o detalhe. */}
    {shareRow?.record && (
      <ChargeShareModal
        charge={shareRow.record}
        clientName={shareRow.sub || 'cliente'}
        onClose={() => setShareRow(null)}
      />
    )}
    </>
  );
};

// ---------- helpers ----------

const isContiguous = (arr: number[]) => arr.every((v, i) => i === 0 || v === arr[i - 1] + 1);
const siglaLegend = (map: Record<string, string>, names: string[]) =>
  names.map(n => map[n]).filter(Boolean).join(' × ') || '—';

const axisTick = { fontSize: 11, fill: INK.muted };
const tooltipProps = {
  contentStyle: { borderRadius: 10, border: '1px solid #e5e7eb', fontSize: 12, boxShadow: '0 4px 16px rgba(0,0,0,.06)' },
  cursor: { fill: 'rgba(0,0,0,.03)' },
};
const legendProps = {
  wrapperStyle: { fontSize: 12, paddingTop: 8 },
  iconType: 'circle' as const,
  iconSize: 8,
};

const deltaOf = (curr: number, prev: number) => {
  if (!prev) return null;
  return ((curr - prev) / Math.abs(prev)) * 100;
};

const SectionTitle: React.FC<{ title: string; context?: string }> = ({ title, context }) => (
  <div className="flex flex-wrap items-baseline gap-2">
    <h2 className="text-[22px] font-semibold text-mirai-ink">{title}</h2>
    {context && <span className="text-[13px] text-mirai-muted">· {context}</span>}
  </div>
);

/**
 * Card de indicador. `dark` é o destaque da linha (painel escuro da marca com o
 * valor em lime); `compact` é a linha secundária, menor.
 */
const Kpi: React.FC<{
  label: string; value: string; hint?: string; delta?: number | null; compareYear?: number;
  onClick?: () => void; dark?: boolean; compact?: boolean; tone?: string;
}> = ({ label, value, hint, delta, compareYear, onClick, dark, compact, tone }) => {
  const up = (delta ?? 0) >= 0;
  const Tag: any = onClick ? 'button' : 'div';
  return (
    <Tag onClick={onClick}
      className={`text-left w-full transition-all rounded-[22px] ${compact ? 'p-4' : 'p-5'} ${dark
        ? 'bg-mirai-panel text-white'
        : 'bg-white border border-[rgba(11,20,11,0.08)]'} ${onClick ? `cursor-pointer hover:-translate-y-0.5 focus:outline-none focus:ring-2 focus:ring-mirai-lime/60 ${dark ? '' : 'hover:border-[rgba(11,20,11,0.18)] hover:shadow-sm'}` : ''}`}>
      <div className="flex items-center justify-between">
        <div className={`text-[11px] font-semibold uppercase tracking-[0.06em] ${dark ? 'text-[#b9c6ba]' : 'text-mirai-muted'}`}>{label}</div>
        {onClick && <ChevronDown size={13} className={`-rotate-90 ${dark ? 'text-[#8a978c]' : 'text-gray-300'}`} />}
      </div>
      <div className={`mt-2 font-display font-semibold tracking-tight tabular-nums ${compact ? 'text-xl' : 'text-[28px] leading-tight'} ${dark ? 'text-mirai-lime' : tone || 'text-mirai-ink'}`}>{value}</div>
      <div className="mt-2 flex flex-wrap items-center gap-2 min-h-[22px]">
        {delta !== null && delta !== undefined && (
          <span className={`inline-flex items-center gap-0.5 text-xs font-semibold px-1.5 py-0.5 rounded-md ${up ? 'text-mcsystem-700 bg-mcsystem-100' : 'text-red-700 bg-red-50'}`}>
            {up ? <ArrowUp size={11} strokeWidth={3} /> : <ArrowDown size={11} strokeWidth={3} />}
            {Math.abs(delta).toFixed(1)}%
          </span>
        )}
        {delta !== null && delta !== undefined && compareYear && <span className={`text-xs ${dark ? 'text-[#b9c6ba]' : 'text-mirai-muted'}`}>vs. {compareYear}</span>}
        {hint && <span className={`text-xs ${dark ? 'text-[#b9c6ba]' : 'text-mirai-muted'}`}>{hint}</span>}
      </div>
    </Tag>
  );
};

const Panel: React.FC<{ title: string; subtitle?: string; className?: string; children: React.ReactNode }> = ({ title, subtitle, className = '', children }) => (
  <div className={`bg-white rounded-[28px] border border-[rgba(11,20,11,0.08)] p-5 sm:p-7 ${className}`}>
    <div className="mb-5">
      <h3 className="text-lg font-semibold text-mirai-ink">{title}</h3>
      {subtitle && <p className="text-[13px] text-mirai-muted mt-0.5">{subtitle}</p>}
    </div>
    {children}
  </div>
);

const ChartBox: React.FC<{ children: React.ReactElement; height?: string; empty?: boolean }> = ({ children, height = 'h-72', empty }) => (
  <div className={height}>
    {empty
      ? <div className="h-full flex items-center justify-center text-gray-300 text-sm">Sem dados no período</div>
      : <ResponsiveContainer width="100%" height="100%">{children}</ResponsiveContainer>}
  </div>
);

const Pill: React.FC<{ label: string; value: string; children: (close: () => void) => React.ReactNode }> = ({ label, value, children }) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);
  return (
    <div className="relative" ref={ref}>
      <button onClick={() => setOpen(o => !o)}
        className="pl-4 pr-3 py-2 rounded-full border border-gray-200 bg-white hover:border-gray-300 hover:shadow-sm transition-all flex items-center gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-400">{label}</span>
        <span className="text-sm font-semibold text-gray-900">{value}</span>
        <ChevronDown size={14} className={`text-gray-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="absolute top-full right-0 mt-2 bg-white border border-gray-200 rounded-2xl shadow-xl z-50 animate-in fade-in zoom-in-95 duration-150 overflow-hidden">
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
};

const Option: React.FC<{ active?: boolean; onClick: () => void; children: React.ReactNode }> = ({ active, onClick, children }) => (
  <button onClick={onClick}
    className={`w-full text-left px-3 py-2 rounded-lg text-sm whitespace-nowrap flex items-center justify-between gap-4 ${active ? 'bg-gray-900 text-white font-semibold' : 'text-gray-700 hover:bg-gray-50'}`}>
    {children}
    {active && <Check size={13} strokeWidth={3} />}
  </button>
);
