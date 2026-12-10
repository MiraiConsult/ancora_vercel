import React, { useState, useMemo, useEffect, useRef } from 'react';
import { FinancialRecord, TransactionType, TransactionStatus, ChartOfAccount, RevenueType, Bank, Company, User, FinancialRecordSplit, Product, Subscription, Supplier } from '../types';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, Cell, AreaChart, Area, Line, PieChart, Pie, ComposedChart, LineChart, ReferenceLine } from 'recharts';
import { ArrowUpCircle, ArrowDownCircle, AlertCircle, Bot, FileText, PieChart as PieIcon, DollarSign, Plus, X, Save, List, Hash, Tag, Search, Pencil, Trash2, Landmark, Tags, Grid3X3, CalendarRange, FileCheck, Filter, Upload, Download, ChevronDown, Wallet, ArrowRightLeft, LayoutDashboard, ChevronRight, Eye, EyeOff, Calendar, ArrowUpRight, ArrowDownRight, Minus, Settings2, Check, Copy, RefreshCw, BarChart3, TrendingDown, Sparkles, CreditCard, Clock, CalendarClock, Lock, CheckSquare, Square, CheckCircle2, Calculator, Split, Building, Edit3, Table, BookTemplate, BookOpen, ArrowUp, ArrowDown, ArrowUpDown, Users, Package, Barcode } from 'lucide-react';
import * as XLSX from 'xlsx';
import { generateFinancialInsight } from '../services/geminiService';
import { supabase } from '../lib/supabaseClient';
import { gravar } from '../lib/gravar';
import { useExcluirCobrancas } from './useExcluirCobrancas';
import { CashEvolutionByBank } from './finance/CashEvolutionByBank';
import { DateRangeFilter, presetRange, inRange, type DateRange } from './DateRangeFilter';
import { dataDoLancamento } from '../lib/dataLancamento';
import { RUBRICA_ENTRADA, RUBRICA_SAIDA, itensMensageriaDRE } from '../lib/mensageria';
import { paraDRE, RUBRICA_REPASSE_CREDOR } from '../lib/acordoDRE';
import { abateDespesa, rubricasDeDespesa } from '../lib/abateDespesa';
import { PayRecordModal } from './PayRecordModal';
import { isProjected, projectSubscriptions, shiftMonthKey } from '../lib/subscriptionProjection';
import { RecordsDrillModal } from './RecordsDrillModal';
import { isAsaasEnabled } from '../config';
import { ConciliacaoAsaas, type AbrirCompensacao } from './ConciliacaoAsaas';
import { CompensacaoModal } from './CompensacaoModal';
import { asaasSyncExtrato } from '../services/asaasService';
import { contaAsaas, haQuanto, podeReceberMovimento } from '../lib/conciliacao';
import { montarLista, resumoTarifas } from '../lib/listaDoDia';

interface FinanceDashboardProps {
  records: FinancialRecord[];
  setRecords: React.Dispatch<React.SetStateAction<FinancialRecord[]>>;
  revenueTypes: RevenueType[];
  setRevenueTypes: React.Dispatch<React.SetStateAction<RevenueType[]>>;
  banks: Bank[];
  setBanks: React.Dispatch<React.SetStateAction<Bank[]>>;
  chartOfAccounts: ChartOfAccount[];
  setChartOfAccounts: React.Dispatch<React.SetStateAction<ChartOfAccount[]>>;
  companies: Company[];
  setCompanies: React.Dispatch<React.SetStateAction<Company[]>>;
  products: Product[];
  suppliers?: Supplier[];
  setSuppliers?: React.Dispatch<React.SetStateAction<Supplier[]>>;
  /** Assinaturas ativas — usadas para projetar o caixa além do que o Asaas já emitiu. */
  subscriptions?: Subscription[];
  setSubscriptions?: React.Dispatch<React.SetStateAction<Subscription[]>>;
  currentUser: User;
  /** Aba inicial quando a navegação vem do menu lateral */
  initialTab?: MainTab;
  /** Esconde a barra de abas interna (menu lateral já faz a navegação) */
  hideTabs?: boolean;
  /** Relê lançamentos e contas do banco (depois de buscar o extrato do Asaas). */
  onRecarregar?: () => Promise<void>;
}

export type MainTab = 'RECONCILIATION' | 'DRE' | 'COA' | 'VALIDATION' | 'CASH_EVOLUTION';
type ReportViewMode = 'SUMMARY' | 'DETAILED';

interface PeriodConfig {
    year: number;
    months: number[]; // 1-12
}

// --- Internal Component: Searchable Select ---
const SearchableSelect = ({ options, value, onChange, placeholder, required }: { options: { value: string, label: string }[], value: string | undefined, onChange: (val: string) => void, placeholder?: string, required?: boolean }) => {
    const [isOpen, setIsOpen] = useState(false);
    const [search, setSearch] = useState('');
    const wrapperRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) {
                setIsOpen(false);
            }
        };
        document.addEventListener("mousedown", handleClickOutside);
        return () => document.removeEventListener("mousedown", handleClickOutside);
    }, []);

    const filtered = options.filter((o) => o.label.toLowerCase().includes(search.toLowerCase()));
    const selected = options.find((o) => o.value === value);

    return (
        <div className="relative" ref={wrapperRef}>
            <div 
                className={`w-full px-3 py-2.5 border rounded-lg bg-white flex justify-between items-center cursor-pointer transition-shadow ${required && !value ? 'border-red-300' : 'border-gray-200 focus-within:ring-2 focus-within:ring-mcsystem-500'}`}
                onClick={() => setIsOpen(!isOpen)}
            >
                <span className={`block truncate text-sm font-medium ${!selected ? 'text-gray-400' : 'text-gray-800'}`}>
                    {selected ? selected.label : placeholder || 'Selecione...'}
                </span>
                <ChevronDown size={16} className="text-gray-400 flex-shrink-0" />
            </div>
            
            {isOpen && (
                <div className="absolute z-50 w-full mt-1 bg-white border border-gray-200 rounded-lg shadow-xl max-h-60 overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-100">
                    <div className="p-2 border-b border-gray-100 bg-gray-50">
                        <div className="relative">
                            <Search size={14} className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400" />
                            <input 
                                autoFocus
                                type="text" 
                                className="w-full pl-8 pr-2 py-1.5 text-xs border border-gray-200 rounded-md focus:outline-none focus:border-mcsystem-500 focus:ring-1 focus:ring-mcsystem-500" 
                                placeholder="Digite para buscar..." 
                                value={search}
                                onChange={e => setSearch(e.target.value)}
                            />
                        </div>
                    </div>
                    <div className="overflow-y-auto flex-1">
                        {filtered.length > 0 ? filtered.map((opt) => (
                            <div 
                                key={opt.value} 
                                onClick={() => { onChange(opt.value); setIsOpen(false); setSearch(''); }}
                                className={`px-3 py-2 text-xs cursor-pointer hover:bg-blue-50 border-l-2 border-transparent hover:border-mcsystem-500 ${opt.value === value ? 'bg-blue-50 text-mcsystem-700 font-bold border-mcsystem-500' : 'text-gray-600'}`}
                            >
                                {opt.label}
                            </div>
                        )) : <div className="p-3 text-xs text-gray-400 text-center">Nenhuma opção encontrada.</div>}
                    </div>
                </div>
            )}
        </div>
    )
}

export const FinanceDashboard: React.FC<FinanceDashboardProps> = ({ 
    records,
    setRecords,
    revenueTypes,
    setRevenueTypes,
    banks,
    setBanks,
    chartOfAccounts,
    setChartOfAccounts,
    companies,
    setCompanies,
    products,
    suppliers,
    setSuppliers,
    subscriptions = [],
    setSubscriptions,
    currentUser,
    initialTab,
    hideTabs = false,
    onRecarregar,
}) => {
  const productName = (id?: string | null) => products.find(p => p.id === id)?.name || null;
  // 'CASH_EVOLUTION' foi incorporado à tela de Lançamentos (painel recolhível)
  const [activeTab, setActiveTab] = useState<MainTab>(
    initialTab === 'CASH_EVOLUTION' ? 'RECONCILIATION' : (initialTab || 'RECONCILIATION')
  );
  const [showCashEvolution, setShowCashEvolution] = useState(initialTab === 'CASH_EVOLUTION');
  const [reportViewMode, setReportViewMode] = useState<ReportViewMode>('SUMMARY');
  
  // --- View Options & Advanced Filtering ---
  const [hideEmptyRows, setHideEmptyRows] = useState(true);
  
  // Default: Current Year, All Months
  const currentYear = new Date().getFullYear();
  const [primaryPeriod, setPrimaryPeriod] = useState<PeriodConfig>({
      year: currentYear,
      months: [1,2,3,4,5,6,7,8,9,10,11,12]
  });
  
  // Default Compare: Previous Year, Same Months
  const [comparePeriod, setComparePeriod] = useState<PeriodConfig>({
      year: currentYear - 1,
      months: [1,2,3,4,5,6,7,8,9,10,11,12]
  });
  
  const [isCompareEnabled, setIsCompareEnabled] = useState(false);
  const [isPeriodMenuOpen, setIsPeriodMenuOpen] = useState(false);
  const periodMenuRef = useRef<HTMLDivElement>(null);

  const [insight, setInsight] = useState<string>('');
  const [loadingInsight, setLoadingInsight] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Import Menu State
  const [isImportMenuOpen, setIsImportMenuOpen] = useState(false);
  const importMenuRef = useRef<HTMLInputElement>(null);

  // Dashboard Date Filters (legacy - kept for compatibility)
  const [dashboardFilterStartDate, setDashboardFilterStartDate] = useState<string>('');
  const [dashboardFilterEndDate, setDashboardFilterEndDate] = useState<string>('');

  // Dashboard Period Selector (independent from DRE/Cashflow)
  const [dashboardPrimaryPeriod, setDashboardPrimaryPeriod] = useState<PeriodConfig>({
      year: currentYear,
      months: [new Date().getMonth() + 1] // Default: current month
  });
  const [dashboardComparePeriod, setDashboardComparePeriod] = useState<PeriodConfig>({
      year: currentYear - 1,
      months: [new Date().getMonth() + 1]
  });
  const [isDashboardCompareEnabled, setIsDashboardCompareEnabled] = useState(false);
  const [dashboardSubTab, setDashboardSubTab] = useState<'OVERVIEW' | 'REVENUE' | 'CLIENTS' | 'PROJECTION'>('OVERVIEW');
  const [isDashboardPeriodMenuOpen, setIsDashboardPeriodMenuOpen] = useState(false);
  const dashboardPeriodMenuRef = useRef<HTMLDivElement>(null);

  // Reconciliation Filters & Bulk Selection
  const [reconFilterType, setReconFilterType] = useState<TransactionType | 'ALL'>('ALL');
  const [reconFilterStatus, setReconFilterStatus] = useState<TransactionStatus | 'ALL'>('ALL');
  const [reconFilterBank, setReconFilterBank] = useState<string>('ALL');
  const [reconSearch, setReconSearch] = useState('');
  /** Período da lista de lançamentos, no mesmo filtro do resto do sistema. */
  const [reconRange, setReconRange] = useState<DateRange>(() => presetRange('MONTH'));
  /** Lançamento aberto na própria linha — evita abrir modal só para conferir. */
  const [expandedRecordId, setExpandedRecordId] = useState<string | null>(null);
  /** Lançamentos: receitas agrupadas por produto (lembra a escolha) e grupos abertos. */
  const [groupIncomeByProduct, setGroupIncomeByProduct] = useState<boolean>(() => {
    try { return localStorage.getItem('mf.agruparReceitas') === '1'; } catch { return false; }
  });
  const [openIncomeGroups, setOpenIncomeGroups] = useState<Set<string>>(new Set());
  // Coluna Em atraso (vencidos e não pagos): dá para ocultar, e
  // a escolha fica guardada neste navegador.
  const [mostrarPrevisto, setMostrarPrevisto] = useState<boolean>(() => {
    try { return localStorage.getItem('mf.saldoPrevisto') !== '0'; } catch { return true; }
  });
  const toggleMostrarPrevisto = () => setMostrarPrevisto(v => {
    try { localStorage.setItem('mf.saldoPrevisto', v ? '0' : '1'); } catch { /* sem armazenamento: só não lembra */ }
    return !v;
  });
  const toggleGroupIncome = () => setGroupIncomeByProduct(v => {
    try { localStorage.setItem('mf.agruparReceitas', v ? '0' : '1'); } catch { /* sem armazenamento: só não lembra */ }
    return !v;
  });
  const [billTarget, setBillTarget] = useState<FinancialRecord | null>(null);

  // --- Asaas: extrato automático e conciliação ---
  // O agendamento busca o extrato a cada 5 minutos. Esta tela, aberta, pede
  // uma busca ao entrar (se a última tem mais de 2 minutos) e relê os
  // lançamentos a cada 5 minutos, para o que entrou aparecer sem F5.
  const asaasAtivo = isAsaasEnabled(currentUser?.tenant_id);
  const [conciliacaoAberta, setConciliacaoAberta] = useState(false);
  /** Compensação aberta: a partir do lançamento ou da conciliação de um PIX menor. */
  const [compensacao, setCompensacao] = useState<(Partial<AbrirCompensacao> & { lancamento: FinancialRecord }) | null>(null);
  const [buscandoAsaas, setBuscandoAsaas] = useState(false);
  const [erroBuscaAsaas, setErroBuscaAsaas] = useState<string | null>(null);
  const buscandoRef = useRef(false);
  const buscarAsaas = async () => {
    if (buscandoRef.current) return;
    buscandoRef.current = true;
    setBuscandoAsaas(true);
    setErroBuscaAsaas(null);
    try {
      await asaasSyncExtrato();
    } catch (e) {
      setErroBuscaAsaas('Não foi possível buscar o extrato agora: ' + ((e as Error)?.message || e));
    }
    try { await onRecarregar?.(); } finally {
      buscandoRef.current = false;
      setBuscandoAsaas(false);
    }
  };
  useEffect(() => {
    if (!asaasAtivo || activeTab !== 'RECONCILIATION') return;
    const lidoEm = contaAsaas(banks)?.asaas_balance_at;
    if (!lidoEm || Date.now() - Date.parse(lidoEm) > 2 * 60 * 1000) buscarAsaas();
    const t = setInterval(() => {
      if (document.visibilityState === 'visible' && !buscandoRef.current) onRecarregar?.();
    }, 5 * 60 * 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asaasAtivo, activeTab]);
  const [selectedRecordIds, setSelectedRecordIds] = useState<Set<string>>(new Set());

  // Sorting State for Reconciliation
  type SortableKeys = keyof FinancialRecord | 'category';
  // Abre do dia 1 do período para a frente, como um extrato: lido de cima para
  // baixo, o saldo acumulado vai somando na ordem em que o dinheiro se moveu.
  const [sortConfig, setSortConfig] = useState<{ key: SortableKeys; direction: 'ascending' | 'descending' }>({ key: 'dueDate', direction: 'ascending' });


  // Drill Down State
  const [isDrillDownOpen, setIsDrillDownOpen] = useState(false);
  const [drillDownRecords, setDrillDownRecords] = useState<FinancialRecord[]>([]);
  const [drillDownTitle, setDrillDownTitle] = useState('');
  const [drillDownSubtitle, setDrillDownSubtitle] = useState('');
  /** Valor que a tela mostrava — o modal avisa quando a soma não bate (rateio). */
  const [drillDownExpected, setDrillDownExpected] = useState<number | undefined>(undefined);
  /** Rubricas do nó clicado — o detalhe mostra só as fatias delas. */
  const [drillDownRubricIds, setDrillDownRubricIds] = useState<string[] | undefined>(undefined);
  /** Idem para a linha de receita, que é agrupada por produto ou tipo de receita. */
  const [drillDownProductIds, setDrillDownProductIds] = useState<string[] | undefined>(undefined);
  const [drillDownRevTypeIds, setDrillDownRevTypeIds] = useState<string[] | undefined>(undefined);

  // Modal State (Transactions)
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingTransactionId, setEditingTransactionId] = useState<string | null>(null);
  const [editChoiceModal, setEditChoiceModal] = useState<{ isOpen: boolean, record: FinancialRecord | null }>({ isOpen: false, record: null });
  
  // Transaction Form State
  /**
   * Rateio por rubrica no formulário. Vazio = uma rubrica só (comportamento
   * antigo). Com linhas, a soma delas é que define o valor do lançamento.
   */
  const [rubricSplit, setRubricSplit] = useState<{ rubric_id: string; description?: string; amount: number; product_id?: string }[]>([]);

  const [newRecord, setNewRecord] = useState<Partial<FinancialRecord>>({
      description: '',
      amount: 0,
      type: TransactionType.EXPENSE,
      status: TransactionStatus.PENDING,
      dueDate: new Date().toISOString().split('T')[0],
      rubricId: '',
      revenueTypeId: '',
      bankId: '',
      companyId: ''
  });

  
  // New States for Installments/Payment Method
  const [installmentCount, setInstallmentCount] = useState<number>(1);
  const [amountDistribution, setAmountDistribution] = useState<'TOTAL' | 'RECURRING'>('TOTAL');
  const [installmentsPreview, setInstallmentsPreview] = useState<Array<{ dueDate: string, competenceDate: string, amount: number }>>([]);

  // --- COA States ---
  const [isCOAModalOpen, setIsCOAModalOpen] = useState(false);
  const [coaFormType, setCoaFormType] = useState<'rubric' | 'group' | 'classification'>('classification');
  const [coaFormData, setCoaFormData] = useState<Partial<Record<'classificationName' | 'classificationCode' | 'groupName' | 'centerCode' | 'rubricName', string>>>({});
  const [selectedClassificationForCascading, setSelectedClassificationForCascading] = useState<string>('');

  const [editingRubricId, setEditingRubricId] = useState<string | null>(null);
  
  // COA Bulk & Import
  const [isBulkEditingCOA, setIsBulkEditingCOA] = useState(false);
  const [bulkCOAData, setBulkCOAData] = useState<ChartOfAccount[]>([]);
  const [selectedCOAIds, setSelectedCOAIds] = useState<Set<string>>(new Set());
  const coaFileInputRef = useRef<HTMLInputElement>(null);

  const isMockUser = currentUser.id.startsWith('u') && currentUser.id.length < 10;

  // --- Quick-add Modal States ---
  const [isNewRevenueTypeModalOpen, setIsNewRevenueTypeModalOpen] = useState(false);
  const [newRevenueTypeName, setNewRevenueTypeName] = useState('');

  const [isNewBankModalOpen, setIsNewBankModalOpen] = useState(false);
  const [newBankData, setNewBankData] = useState<Partial<Bank>>({ name: '', agency: '', account: '' });

  const [isNewCompanyModalOpen, setIsNewCompanyModalOpen] = useState(false);
  const [newCompanyData, setNewCompanyData] = useState<Partial<Company>>({ name: '', segment: '' });
  /**
   * Renomear o cliente ou fornecedor do lançamento: o nome que veio do Asaas
   * ou do CNPJ (ex.: "LP SERVIÇOS DE MARKETING LTDA") nem sempre é o nome por
   * que a gente conhece o cliente. Só muda aqui; o cadastro no Asaas fica como
   * está, e o sync não sobrescreve nome de cliente que já existe.
   */
  const [renomear, setRenomear] = useState<{ tipo: 'c' | 's'; id: string; nome: string } | null>(null);
  const salvarNovoNome = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renomear) return;
    const nome = renomear.nome.trim();
    if (!nome) return;
    const tabela = renomear.tipo === 'c' ? 'clients' : 'suppliers';
    if (!isMockUser && !await gravar(supabase.from(tabela).update({ name: nome }).eq('id', renomear.id), 'renomear o cadastro')) return;
    if (renomear.tipo === 'c') setCompanies(prev => prev.map(c => (c.id === renomear.id ? { ...c, name: nome } : c)));
    else setSuppliers?.(prev => prev.map(sp => (sp.id === renomear.id ? { ...sp, name: nome } : sp)));
    setRenomear(null);
  };

  const [isNewRubricModalOpen, setIsNewRubricModalOpen] = useState(false);
  const [newRubricData, setNewRubricData] = useState({ centerCode: '', rubricName: '' });

  // State for the split revenue UI checkbox
  const [isSplittingRevenue, setIsSplittingRevenue] = useState(false);

  // --- Derived lists for Dropdowns ---
  /**
   * A classificação é identificada por código **e** nome.
   *
   * O plano de contas herdado usa só dois códigos: 1 para entrada e 3 para
   * tudo que sai. Debaixo do 3 convivem CUSTO FIXO, CUSTO VARIÁVEL,
   * INVESTIMENTOS e NÃO-OPERACIONAIS — quatro classificações, um código só.
   * Enquanto a chave era o código, o Map guardava a primeira e descartava as
   * outras em silêncio: o seletor de nova rubrica só oferecia "1 - RECEITA" e
   * "3 - CUSTO VARIÁVEL", e o DRE juntava as quatro num bloco só.
   */
  const classificationKey = (code: string, name: string) => `${code}|${name}`;
  const uniqueClassifications = useMemo(() => {
      const map = new Map<string, { code: string; name: string }>();
      chartOfAccounts.forEach(c => {
          const k = classificationKey(c.classificationCode, c.classificationName);
          if (!map.has(k)) map.set(k, { code: c.classificationCode, name: c.classificationName });
      });
      return Array.from(map.entries())
        .map(([key, v]) => ({ key, code: v.code, name: v.name }))
        .sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }) || a.name.localeCompare(b.name, 'pt-BR'));
  }, [chartOfAccounts]);

  const uniqueCenters = useMemo(() => {
      const map = new Map<string, { name: string, classificationCode: string, classificationName: string }>();
      chartOfAccounts.forEach(c => {
          if (!map.has(c.centerCode)) {
              map.set(c.centerCode, { name: c.centerName, classificationCode: c.classificationCode, classificationName: c.classificationName });
          }
      });
      return Array.from(map.entries())
        .map(([code, d]) => ({
          code, name: d.name,
          classificationCode: d.classificationCode,
          classificationName: d.classificationName,
          classificationKey: classificationKey(d.classificationCode, d.classificationName),
        }))
        .sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }));
  }, [chartOfAccounts]);

  // Extract available years from records
  const availableYears = useMemo(() => {
      const years = new Set<number>();
      years.add(new Date().getFullYear()); // Always include current year
      years.add(new Date().getFullYear() - 1); // include prev
      records.forEach(r => {
          if (r.dueDate) years.add(new Date(r.dueDate).getFullYear());
          if (r.paymentDate) years.add(new Date(r.paymentDate).getFullYear());
      });
      return Array.from(years).sort((a, b) => b - a);
  }, [records]);

  const monthNames = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

  const pendingValidationRecords = records.filter(r => r.needsValidation);

  // Effect to set the split checkbox state when modal opens
  useEffect(() => {
    if (isModalOpen) {
        const record = editingTransactionId ? records.find(r => r.id === editingTransactionId) : null;
        if (record && record.split_revenue && record.split_revenue.length > 0) {
            setIsSplittingRevenue(true);
        } else {
            setIsSplittingRevenue(false);
        }
    }
  }, [isModalOpen, editingTransactionId, records]);

  // Clear selections when filters change
  useEffect(() => {
      setSelectedRecordIds(new Set());
  }, [reconFilterType, reconFilterStatus, reconFilterBank, reconSearch, activeTab]);

  // Effect to auto-set Transaction Type based on Rubric
  useEffect(() => {
      if (newRecord.rubricId) {
          const rubric = chartOfAccounts.find(c => c.id === newRecord.rubricId);
          if (rubric) {
              const isIncome = rubric.classificationCode === '1';
              // Only override type if not already set correctly or if in editing mode
              if (!editingTransactionId) {
                  setNewRecord(prev => ({
                      ...prev,
                      type: isIncome ? TransactionType.INCOME : TransactionType.EXPENSE
                  }));
              }
          }
      }
  }, [newRecord.rubricId, chartOfAccounts, editingTransactionId]);

  // Effect to generate installments preview
  useEffect(() => {
    // Generate preview if count >= 1 and we are NOT editing
    if (installmentCount >= 1 && !editingTransactionId) {
        // Com rateio, o valor do lançamento é a soma das fatias.
        const inputAmount = rubricSplit.length > 0 ? rubricSplitTotal : (newRecord.amount || 0);
        const count = installmentCount;
        
        let baseAmount = 0;
        let remainder = 0;

        if (amountDistribution === 'TOTAL') {
            // Logic: Split total amount across installments
            baseAmount = Math.floor((inputAmount / count) * 100) / 100;
            remainder = Math.round((inputAmount - (baseAmount * count)) * 100) / 100;
        } else {
            // Logic: Repeat amount for each installment (Recurring/Provision)
            baseAmount = inputAmount;
            remainder = 0;
        }
        
        const newPreviews = [];
        for (let i = 0; i < count; i++) {
            // Dia 31 em mês mais curto vira o último dia: o Date empurraria a
            // parcela para o mês seguinte, e novembro ficaria sem parcela no DRE.
            const [y, m, d] = (newRecord.dueDate || new Date().toISOString().slice(0, 10)).split('-').map(Number);
            const dia = Math.min(d, new Date(y, m + i, 0).getDate());
            const dateStr = new Date(y, m - 1 + i, dia).toISOString().split('T')[0];

            const amount = (i === 0 && amountDistribution === 'TOTAL') ? baseAmount + remainder : baseAmount;
            // Uma data só: cada parcela fica no mês em que cai.
            newPreviews.push({ dueDate: dateStr, competenceDate: dateStr, amount: Number(amount.toFixed(2)) });
        }
        setInstallmentsPreview(newPreviews);
    } 
  }, [installmentCount, newRecord.amount, rubricSplit, newRecord.dueDate, editingTransactionId, amountDistribution]);

  // Click outside handler for Menus
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (importMenuRef.current && !importMenuRef.current.contains(event.target as Node)) {
        setIsImportMenuOpen(false);
      }
      if (periodMenuRef.current && !periodMenuRef.current.contains(event.target as Node)) {
        setIsPeriodMenuOpen(false);
      }
      if (dashboardPeriodMenuRef.current && !dashboardPeriodMenuRef.current.contains(event.target as Node)) {
        setIsDashboardPeriodMenuOpen(false);
      }
    };
    document.addEventListener("click", handleClickOutside);
    return () => {
      document.removeEventListener("click", handleClickOutside);
    };
  }, [importMenuRef, periodMenuRef]);


  // === HANDLERS ===
  
  const requestSort = (key: SortableKeys) => {
    let direction: 'ascending' | 'descending' = 'ascending';
    if (sortConfig.key === key && sortConfig.direction === 'ascending') {
        direction = 'descending';
    }
    setSortConfig({ key, direction });
  };
  
  // --- Revenue Split Handlers ---
  const handleToggleSplit = (e: React.ChangeEvent<HTMLInputElement>) => {
    const isChecked = e.target.checked;
    setIsSplittingRevenue(isChecked);
    if (isChecked && (!newRecord.split_revenue || newRecord.split_revenue.length === 0)) {
        setNewRecord(prev => ({...prev, split_revenue: [{ product_id: '', amount: 0 }]}));
    } else if (!isChecked) {
        // Clear split data if unchecked to prevent accidental saving
        setNewRecord(prev => ({...prev, split_revenue: [] }));
    }
  };

  const handleSplitChange = (index: number, field: 'product_id' | 'amount', value: string | number) => {
      const updatedSplits = [...(newRecord.split_revenue || [])];
      const finalValue = field === 'amount' ? Number(value) : value;
      updatedSplits[index] = { ...updatedSplits[index], [field]: finalValue };
      setNewRecord(prev => ({ ...prev, split_revenue: updatedSplits }));
  };

  const addSplit = () => {
      setNewRecord(prev => ({
          ...prev,
          split_revenue: [...(prev.split_revenue || []), { product_id: '', amount: 0 }]
      }));
  };

  const removeSplit = (index: number) => {
      setNewRecord(prev => ({
          ...prev,
          split_revenue: (prev.split_revenue || []).filter((_, i) => i !== index)
      }));
  };
  
  // --- Quick-Add Handlers ---
  const handleSaveNewRevenueType = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRevenueTypeName.trim()) return;

    const newType: RevenueType = { 
        id: `rt_${Date.now()}`, 
        tenant_id: currentUser.tenant_id, 
        name: newRevenueTypeName.trim() 
    };
    
    setRevenueTypes(prev => [...prev, newType]); // Optimistic update
    
    if (!isMockUser) {
        try {
            const { tenant_id, ...payloadForDb } = newType;
            const { error } = await supabase.from('revenue_types').insert(payloadForDb);
            if (error) throw error;
            
            // On success
            setNewRecord(prev => ({ ...prev, revenueTypeId: newType.id }));
            setIsNewRevenueTypeModalOpen(false);
            setNewRevenueTypeName('');
        } catch (error: any) {
            console.error("Error saving new revenue type:", error);
            alert("Erro ao salvar novo tipo de receita: " + error.message);
            setRevenueTypes(prev => prev.filter(rt => rt.id !== newType.id)); // Rollback
            return;
        }
    } else {
        // Mock user success
        setNewRecord(prev => ({ ...prev, revenueTypeId: newType.id }));
        setIsNewRevenueTypeModalOpen(false);
        setNewRevenueTypeName('');
    }
  };

  const handleSaveNewBank = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBankData.name?.trim()) return;
    
    const newBank: Bank = { 
        id: `b_${Date.now()}`, 
        tenant_id: currentUser.tenant_id, 
        name: newBankData.name.trim(),
        agency: newBankData.agency || '',
        account: newBankData.account || '',
        initialBalance: 0 // Default value as it's not in the form
    };
    
    setBanks(prev => [...prev, newBank]); // Optimistic update
    
    if (!isMockUser) {
        try {
            const { tenant_id, ...payloadForDb } = newBank;
            const { error } = await supabase.from('banks').insert(payloadForDb);
            if (error) throw error;
            
            // On success
            setNewRecord(prev => ({ ...prev, bankId: newBank.id }));
            setIsNewBankModalOpen(false);
            setNewBankData({ name: '', agency: '', account: '' });

        } catch (error: any) {
            console.error("Error saving new bank:", error);
            alert("Erro ao salvar novo banco: " + error.message);
            setBanks(prev => prev.filter(b => b.id !== newBank.id)); // Rollback
            return;
        }
    } else {
        // Mock user success
        setNewRecord(prev => ({ ...prev, bankId: newBank.id }));
        setIsNewBankModalOpen(false);
        setNewBankData({ name: '', agency: '', account: '' });
    }
  };
  
  const handleSaveNewCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCompanyData.name?.trim()) return;

    // Create the full object with a client-side generated ID
    const newCompany: Company = {
      id: `c_${Date.now()}`,
      tenant_id: currentUser.tenant_id,
      name: newCompanyData.name.trim(),
      status: 'Prospect',
      segment: newCompanyData.segment || 'Pequeno',
      cnpj: '',
      location: '',
    };
    
    // Optimistic UI update
    setCompanies(prev => [...prev, newCompany]);
    
    if (!isMockUser) {
        try {
            // The trigger will handle tenant_id, but we need to provide the primary key 'id'
            const { tenant_id, ...payloadForDb } = newCompany;
            const { error } = await supabase.from('clients').insert(payloadForDb);
            if (error) throw error;
            
            // On success: update main form, close modal, reset local form
            setNewRecord(prev => ({...prev, companyId: newCompany.id}));
            setIsNewCompanyModalOpen(false);
            setNewCompanyData({ name: '', segment: '' });

        } catch (error: any) {
            console.error("Error saving new company:", error);
            alert("Erro ao salvar novo cliente: " + error.message);
            // Rollback optimistic update on failure
            setCompanies(prev => prev.filter(c => c.id !== newCompany.id));
            // Do not close modal, do not reset form, just return
            return;
        }
    } else {
        // Mock user logic (always succeeds)
        setNewRecord(prev => ({...prev, companyId: newCompany.id}));
        setIsNewCompanyModalOpen(false);
        setNewCompanyData({ name: '', segment: '' });
    }
  };
  
  const handleSaveNewRubric = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRubricData.centerCode || !newRubricData.rubricName) return;
  
    // A classificação vem do próprio grupo. Buscar por código traria a
    // classificação errada, já que várias dividem o mesmo código.
    const center = uniqueCenters.find(c => c.code === newRubricData.centerCode);
    if (!center) return;
    const classification = { code: center.classificationCode, name: center.classificationName };
  
    const existingInCenter = chartOfAccounts.filter(c => c.centerCode === newRubricData.centerCode);
    let maxSuffix = 0;
    existingInCenter.forEach(c => {
        const parts = c.rubricCode.split('.');
        const suffix = parseInt(parts[parts.length - 1]);
        if (!isNaN(suffix) && suffix > maxSuffix) maxSuffix = suffix;
    });
    const nextCode = `${newRubricData.centerCode}.${maxSuffix + 1}`;
    const newId = `coa_${Date.now()}`;
    const entryToSave: ChartOfAccount = { 
        id: newId, 
        tenant_id: currentUser.tenant_id, 
        classificationCode: classification.code, 
        classificationName: classification.name, 
        centerCode: center.code, 
        centerName: center.name, 
        rubricCode: nextCode, 
        rubricName: newRubricData.rubricName.toUpperCase() 
    };
    
    setChartOfAccounts(prev => [...prev, entryToSave]);
    
    if (!isMockUser) {
        // Sem conferir, a rubrica aparecia no lançamento e não existia no banco.
        if (!await gravar(supabase.from('chart_of_accounts').insert(entryToSave), 'salvar a rubrica')) return;
    }
    
    setNewRecord(prev => ({...prev, rubricId: entryToSave.id}));
    setIsNewRubricModalOpen(false);
    setNewRubricData({ centerCode: '', rubricName: '' });
  };

  const toggleMonth = (monthIndex: number, isCompare: boolean) => {
      const targetPeriod = isCompare ? comparePeriod : primaryPeriod;
      const setTarget = isCompare ? setComparePeriod : setPrimaryPeriod;
      
      const newMonths = targetPeriod.months.includes(monthIndex)
          ? targetPeriod.months.filter(m => m !== monthIndex)
          : [...targetPeriod.months, monthIndex].sort((a,b) => a - b);
      
      setTarget({ ...targetPeriod, months: newMonths });
  };

  const selectAllMonths = (isCompare: boolean) => {
      const setTarget = isCompare ? setComparePeriod : setPrimaryPeriod;
      const targetYear = isCompare ? comparePeriod.year : primaryPeriod.year;
      setTarget({ year: targetYear, months: [1,2,3,4,5,6,7,8,9,10,11,12] });
  };

  const clearMonths = (isCompare: boolean) => {
      const setTarget = isCompare ? setComparePeriod : setPrimaryPeriod;
      const targetYear = isCompare ? comparePeriod.year : primaryPeriod.year;
      setTarget({ year: targetYear, months: [] });
  };

  const copyPrimaryToCompare = () => {
      setComparePeriod({
          year: comparePeriod.year, // Keep selected year
          months: [...primaryPeriod.months] // Copy months
      });
  };

  // ... (Import Handlers Unchanged) ...
  const handleDownloadTemplate = () => {
    const BOM = "\uFEFF";
    const headers = ['Data', 'Descricao', 'Valor', 'Tipo', 'Categoria', 'Banco', 'Cliente', 'Tipo de Receita'];
    const row1 = ['20/12/2023', 'Venda de Consultoria', '2500,00', 'Receita', 'Serviços Prestados', 'Banco Itaú', 'Empresa Exemplo', 'Consultoria'];
    const row2 = ['22/12/2023', 'Conta de Luz', '350,50', 'Despesa', 'Energia Elétrica', 'Nubank', '', ''];
    const csvContent = BOM + [headers.join(';'), row1.join(';'), row2.join(';')].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', 'modelo_financeiro.csv');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setIsImportMenuOpen(false);
  };

  const handleImportClick = () => { if (fileInputRef.current) fileInputRef.current.click(); setIsImportMenuOpen(false); };
  
  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    if (isMockUser) {
        alert("A importação não está disponível para o usuário de demonstração.");
        if (fileInputRef.current) fileInputRef.current.value = '';
        return;
    }
    const file = event.target.files?.[0];
    if (!file) return;
    
    const reader = new FileReader();
    
    reader.onload = async (e) => {
        const arrayBuffer = e.target?.result as ArrayBuffer;
        if (!arrayBuffer) return;

        // Decode using windows-1252 for Excel compatibility
        const text = new TextDecoder('windows-1252').decode(arrayBuffer);
        if (!text) return;

        try {
            const lines = text.split(/\r?\n/);
const newRecords: FinancialRecord[] = [];
            const separator = lines[0].includes(";") ? ";" : ",";
            
            const headerRow = lines[0].toLowerCase();
            const headers = headerRow.split(separator).map(h => h.trim());

            const getIndex = (keys: string[]) => {
               for (const key of keys) {
                   const index = headers.indexOf(key);
                   if (index !== -1) return index;
               }
               return -1;
            }

            const dueDateIdx = getIndex(["data", "vencimento"]);
            const descIdx = getIndex(["descricao", "descrição"]);
            const amountIdx = getIndex(["valor"]);
            const typeIdx = getIndex(["tipo"]);
            const categoryIdx = getIndex(["categoria"]);
            const bankIdx = getIndex(["banco"]);
            const clientIdx = getIndex(["cliente"]);
            const revenueTypeIdx = getIndex(["tipo de receita"]);
            

            const parseDate = (str: string) => {
                if (!str) return new Date().toISOString().split('T')[0];
                if (str.includes('/')) {
                    const parts = str.split('/');
                    if (parts.length === 3) {
                       const [day, month, year] = parts;
                       return `${year.padStart(4, '20')}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
                    }
                } else if (str.includes('-')) {
                    return str; // Already ISO-ish
                }
                return new Date().toISOString().split('T')[0];
            }
            const parseAmount = (raw: string) => {
               if (!raw) return 0;
               let clean = raw.replace(/"/g, '').trim();
               if (clean.includes(',') && clean.includes('.')) { 
                   clean = clean.replace(/\./g, '').replace(',', '.'); 
               } else if (clean.includes(',')) { 
                   clean = clean.replace(',', '.'); 
               }
               const value = parseFloat(clean);
               return isNaN(value) ? 0 : value;
            }

            for (let i = 1; i < lines.length; i++) {
                const line = lines[i].trim();
                if (!line) continue;
                
                const cols = line.split(separator);
                if (cols.length < 3) continue;

                const recordId = `imp-${Date.now()}-${i}`;
                const dueDate = parseDate(cols[dueDateIdx]);
                const amount = parseAmount(cols[amountIdx]);
                const typeStr = cols[typeIdx]?.toLowerCase() || '';
                const type = (typeStr.includes('receita') || typeStr.includes('entrada')) ? TransactionType.INCOME : TransactionType.EXPENSE;
                const clientName = cols[clientIdx]?.trim();
                const foundCompany = companies.find(c => c.name.toLowerCase() === clientName?.toLowerCase());
                const revenueTypeName = cols[revenueTypeIdx]?.trim();
                let foundRevenueType = revenueTypes.find(r => r.name.toLowerCase() === revenueTypeName?.toLowerCase());

                if (!foundRevenueType && revenueTypeName) {
                    const { data: newRevenueType, error: newRevenueTypeError } = await supabase
                        .from('revenue_types')
                        .insert({ name: revenueTypeName, tenant_id: currentUser.tenant_id })
                        .select()
                        .single();

                    if (newRevenueTypeError) {
                        console.error('Error creating new revenue type:', newRevenueTypeError);
                    } else if (newRevenueType) {
                        foundRevenueType = newRevenueType;
                        setRevenueTypes(prev => [...prev, newRevenueType]);
                    }
                }



                const mainRecord: FinancialRecord = {
                    id: recordId,
                    tenant_id: currentUser.tenant_id,
                    description: cols[descIdx] || "Sem descrição",
                    amount: amount,
                    type,
                    status: TransactionStatus.PENDING,
                    dueDate,
                    competenceDate: dueDate,
                    bankId: banks.find(b => b.name.toLowerCase().includes(cols[bankIdx]?.toLowerCase()))?.id,
                    rubricId: chartOfAccounts.find(c => c.rubricName.toUpperCase() === cols[categoryIdx]?.toUpperCase())?.id,
                    companyId: foundCompany?.id,
                    revenueTypeId: foundRevenueType?.id,
                    category: cols[categoryIdx] || '',
                };
                newRecords.push(mainRecord);
            }

            if (newRecords.length > 0) {
                const { error } = await supabase.from('financial_records').insert(newRecords);
                if (error) throw error;
                setRecords(prev => [...newRecords, ...prev]);
                alert(`${newRecords.length} transações importadas com sucesso!`);
            } else {
                alert("Nenhuma transação válida encontrada no arquivo.");
            }
        } catch (error: any) { 
            console.error("Erro na importação:", error); 
            alert(`Erro ao processar arquivo: ${error.message || 'Formato inválido'}`); 
        }
        if (fileInputRef.current) fileInputRef.current.value = '';
    };
    reader.readAsArrayBuffer(file);
  };

  const handleSaveCOA = async (e: React.FormEvent) => {
    e.preventDefault();
    let entryToSave: ChartOfAccount | null = null;
    
    if (coaFormType === 'classification') {
        if (!coaFormData.classificationName) { alert("O nome da classificação é obrigatório."); return; }
        
        const classCodes = chartOfAccounts.map(c => parseInt(c.classificationCode)).filter(c => !isNaN(c));
        const maxClassCode = classCodes.length > 0 ? Math.max(...classCodes) : 0;
        const newClassCode = (maxClassCode + 1).toString();
        
        const groupName = coaFormData.groupName?.trim().toUpperCase() || 'GERAL';
        const rubricName = coaFormData.rubricName?.trim().toUpperCase() || `OUTRAS DE ${groupName}`;

        entryToSave = {
            id: `coa_${Date.now()}`, tenant_id: currentUser.tenant_id,
            classificationCode: newClassCode,
            classificationName: coaFormData.classificationName.toUpperCase(),
            centerCode: `${newClassCode}.1`,
            centerName: groupName,
            rubricCode: `${newClassCode}.1.1`,
            rubricName: rubricName
        };
    } else if (coaFormType === 'group') {
        if (!coaFormData.classificationCode || !coaFormData.groupName) { alert("Selecione a classificação e informe o nome do grupo."); return; }

        const classification = uniqueClassifications.find(c => c.key === coaFormData.classificationCode);
        if (!classification) return;

        // O sufixo do novo grupo olha todo o código, não só a classificação:
        // classificações que dividem o código dividem também a numeração dos
        // grupos, e repetir um código existente juntaria os dois no relatório.
        const centersInClass = chartOfAccounts.filter(c => c.classificationCode === classification.code);
        const centerSuffixes = centersInClass.map(c => parseInt(c.centerCode.split('.')[1]) || 0);
        const maxCenterSuffix = centerSuffixes.length > 0 ? Math.max(...centerSuffixes) : 0;
        const newCenterCode = `${classification.code}.${maxCenterSuffix + 1}`;

        const groupName = coaFormData.groupName.toUpperCase();
        const rubricName = coaFormData.rubricName?.trim().toUpperCase() || `OUTRAS DE ${groupName}`;

        entryToSave = {
            id: `coa_${Date.now()}`, tenant_id: currentUser.tenant_id,
            classificationCode: classification.code,
            classificationName: classification.name,
            centerCode: newCenterCode,
            centerName: groupName,
            rubricCode: `${newCenterCode}.1`,
            rubricName: rubricName
        };
    } else { // rubric
        if (!coaFormData.centerCode || !coaFormData.rubricName) { alert("Selecione o grupo e informe o nome da rubrica."); return; }

        const center = uniqueCenters.find(c => c.code === coaFormData.centerCode);
        if (!center) return;
        const classification = { code: center.classificationCode, name: center.classificationName };

        if (editingRubricId) {
            const existing = chartOfAccounts.find(c => c.id === editingRubricId);
            entryToSave = {
                id: editingRubricId, tenant_id: currentUser.tenant_id,
                classificationCode: classification.code,
                classificationName: classification.name,
                centerCode: center.code,
                centerName: center.name,
                rubricCode: existing?.rubricCode || center.code + '.1',
                rubricName: coaFormData.rubricName.toUpperCase()
            };
        } else {
            const existingInCenter = chartOfAccounts.filter(c => c.centerCode === coaFormData.centerCode);
            let maxSuffix = 0;
            existingInCenter.forEach(c => {
                const parts = c.rubricCode.split('.');
                if (parts.length === 3) {
                    const suffix = parseInt(parts[2]);
                    if (!isNaN(suffix) && suffix > maxSuffix) maxSuffix = suffix;
                }
            });
            const newRubricCode = `${coaFormData.centerCode}.${maxSuffix + 1}`;

            entryToSave = {
                id: `coa_${Date.now()}`, tenant_id: currentUser.tenant_id,
                classificationCode: classification.code,
                classificationName: classification.name,
                centerCode: center.code,
                centerName: center.name,
                rubricCode: newRubricCode,
                rubricName: coaFormData.rubricName.toUpperCase()
            };
        }
    }

    if (entryToSave) {
        if (!isMockUser) {
            const { error } = await supabase.from('chart_of_accounts').upsert(entryToSave);
            if (error) { console.error("Error saving COA:", error); alert(`Erro ao salvar: ${error.message}`); return; }
        }
        if (editingRubricId) {
            setChartOfAccounts(prev => prev.map(c => c.id === editingRubricId ? entryToSave! : c));
        } else {
            setChartOfAccounts(prev => [...prev, entryToSave!].sort((a,b) => a.rubricCode.localeCompare(b.rubricCode, 'en', { numeric: true })));
        }
    }

    setIsCOAModalOpen(false);
    setEditingRubricId(null);
    setCoaFormData({ classificationName: '', classificationCode: '', groupName: '', centerCode: '', rubricName: '' });
    setSelectedClassificationForCascading('');
  };

  const handleEditRubric = (e: React.MouseEvent, rubric: ChartOfAccount) => {
    e.preventDefault(); e.stopPropagation();
    setEditingRubricId(rubric.id);
    setCoaFormData({ classificationName: rubric.classificationName, classificationCode: rubric.classificationCode, centerCode: rubric.centerCode, rubricName: rubric.rubricName });
    // Sem isso a Classificação abria vazia e o Grupo ficava desabilitado ao
    // editar — o formulário não mostrava onde a rubrica já estava.
    setSelectedClassificationForCascading(classificationKey(rubric.classificationCode, rubric.classificationName));
    setIsCOAModalOpen(true);
    setCoaFormType('rubric');
  };
  const handleDeleteRubric = async (e: React.MouseEvent, id: string) => { e.preventDefault(); e.stopPropagation(); if (window.confirm('Tem certeza que deseja excluir esta rubrica?')) { const removida = chartOfAccounts.find(c => c.id === id); setChartOfAccounts(prev => prev.filter(c => c.id !== id)); if (editingRubricId === id) { setEditingRubricId(null); } if (!isMockUser) { const ok = await gravar(supabase.from('chart_of_accounts').delete().eq('id', id), 'excluir a rubrica'); if (!ok && removida) setChartOfAccounts(prev => [...prev, removida]); } } };

  // --- COA Bulk & Import Handlers ---
  const handleImportCOAClick = () => {
      if (isMockUser) {
        alert("A importação não está disponível para o usuário de demonstração.");
        return;
      }
      if (coaFileInputRef.current) coaFileInputRef.current.click();
  };

  const handleDownloadCOATemplate = () => {
      const BOM = "\uFEFF";
      const headers = ['NomeClassificacao', 'NomeGrupo', 'NomeRubrica'];
      // CODES REMOVED FROM EXAMPLE ROWS AS REQUESTED
      const rows = [
          ['RECEITAS', 'VENDAS', 'VENDA PRODUTO A'],
          ['RECEITAS', 'VENDAS', 'VENDA SERVICO X'],
          ['DESPESAS', 'PESSOAL', 'SALARIOS'],
          ['DESPESAS', 'ADMINISTRATIVO', 'ALUGUEL']
      ];
      const csvContent = BOM + [headers.join(';'), ...rows.map(r => r.join(';'))].join('\n');
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', 'modelo_plano_de_contas.csv');
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
  };

  const handleLoadStandardModel = async () => {
      if (chartOfAccounts.length > 0 && !window.confirm("Isso adicionará o modelo padrão às suas contas existentes. Deseja continuar?")) {
          return;
      }
      
      const standardModelTemplate = [
          { classificationCode: '1', classificationName: 'RECEITAS', centerCode: '1.1', centerName: 'VENDAS', rubricCode: '1.1.1', rubricName: 'VENDA DE PRODUTOS' },
          { classificationCode: '1', classificationName: 'RECEITAS', centerCode: '1.1', centerName: 'VENDAS', rubricCode: '1.1.2', rubricName: 'SERVIÇOS PRESTADOS' },
          { classificationCode: '2', classificationName: 'CUSTO VARIÁVEL', centerCode: '2.1', centerName: 'IMPOSTOS', rubricCode: '2.1.1', rubricName: 'SIMPLES NACIONAL' },
          { classificationCode: '2', classificationName: 'CUSTO VARIÁVEL', centerCode: '2.1', centerName: 'IMPOSTOS', rubricCode: '2.1.2', rubricName: 'ICMS' },
          { classificationCode: '3', classificationName: 'DESPESA FIXA', centerCode: '3.1', centerName: 'PESSOAL', rubricCode: '3.1.1', rubricName: 'SALÁRIOS' },
          { classificationCode: '3', classificationName: 'DESPESA FIXA', centerCode: '3.1', centerName: 'PESSOAL', rubricCode: '3.1.2', rubricName: 'PRÓ-LABORE' },
          { classificationCode: '3', classificationName: 'DESPESA FIXA', centerCode: '3.2', centerName: 'ADMINISTRATIVO', rubricCode: '3.2.1', rubricName: 'ALUGUEL' },
          { classificationCode: '3', classificationName: 'DESPESA FIXA', centerCode: '3.2', centerName: 'ADMINISTRATIVO', rubricCode: '3.2.2', rubricName: 'ENERGIA' },
          { classificationCode: '3', classificationName: 'DESPESA FIXA', centerCode: '3.2', centerName: 'ADMINISTRATIVO', rubricCode: '3.2.3', rubricName: 'INTERNET' },
          { classificationCode: '3', classificationName: 'DESPESA FIXA', centerCode: '3.3', centerName: 'MARKETING', rubricCode: '3.3.1', rubricName: 'ANÚNCIOS ONLINE' },
          { classificationCode: '4', classificationName: 'INVESTIMENTOS', centerCode: '4.1', centerName: 'EQUIPAMENTOS', rubricCode: '4.1.1', rubricName: 'COMPRA DE COMPUTADORES' }
      ];

      const standardModel: ChartOfAccount[] = standardModelTemplate.map(item => ({
        ...item,
        id: `coa_std_${item.rubricCode}`,
        tenant_id: currentUser.tenant_id,
      }));

      // Merge avoiding duplicates by rubricCode
      const currentCodes = new Set(chartOfAccounts.map(c => c.rubricCode));
      const toAdd = standardModel.filter(c => !currentCodes.has(c.rubricCode));
      
      if (toAdd.length === 0) {
          alert("Todas as contas do modelo padrão já existem.");
          return;
      }

      if (!isMockUser) {
          try {
              const { error } = await supabase.from('chart_of_accounts').insert(toAdd);
              if (error) throw error;
          } catch (error: any) {
              console.error("Erro ao carregar modelo:", error);
              alert("Erro ao salvar modelo padrão.");
              return; // Do not update state if DB call fails for real user
          }
      }

      setChartOfAccounts(prev => [...prev, ...toAdd]);
      alert(`${toAdd.length} contas adicionadas com sucesso!`);
  };

  const handleCOAFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
      if (isMockUser) {
        alert("A importação não está disponível para o usuário de demonstração.");
        if (coaFileInputRef.current) coaFileInputRef.current.value = '';
        return;
      }
      const file = event.target.files?.[0];
      if (!file) return;

      const reader = new FileReader();
      reader.onload = async (e) => {
          const arrayBuffer = e.target?.result as ArrayBuffer;
          if (!arrayBuffer) return;

          // Decode using windows-1252 for Excel compatibility
          const text = new TextDecoder('windows-1252').decode(arrayBuffer);
          if (!text) return;

          try {
              const lines = text.split(/\r?\n/).slice(1); // slice(1) to skip header
              const separator = lines[0].includes(';') ? ';' : ',';
              const newCOA: ChartOfAccount[] = [];
              
              // Helper to track max suffixes for auto-generation
              const codeTracker: Record<string, number> = {};
              
              // Initialize tracker with existing codes
              chartOfAccounts.forEach(acc => {
                  const parts = acc.rubricCode.split('.');
                  const suffix = parseInt(parts[parts.length - 1]);
                  const center = acc.centerCode;
                  if (!isNaN(suffix)) {
                      codeTracker[center] = Math.max(codeTracker[center] || 0, suffix);
                  }
              });

              for (let i = 1; i < lines.length; i++) {
                  const line = lines[i].trim();
                  if (!line) continue;
                  const cols = line.split(separator).map(c => c.replace(/"/g, '').trim());
                  
                  // Handle Name-Only Import (3 columns)
                  if (cols.length === 3) {
                      const className = cols[0].toUpperCase();
                      const groupName = cols[1].toUpperCase();
                      const rubricName = cols[2].toUpperCase();

                      // 1. Determine Classification Code
                      const classCode = (className.includes('RECEITA') || className.includes('ENTRADA')) ? '1' : '3';
                      
                      // 2. Determine Group Code (Center Code)
                      let centerCode = '';
                      // Find existing group by name in the same classification
                      const existingGroup = chartOfAccounts.find(c => 
                          c.classificationCode === classCode && 
                          c.centerName.toUpperCase() === groupName
                      );

                      if (existingGroup) {
                          centerCode = existingGroup.centerCode;
                      } else {
                          // Generate new group code
                          // Find max group suffix for this classification
                          const groupSuffixes = chartOfAccounts
                              .filter(c => c.classificationCode === classCode)
                              .map(c => {
                                  const parts = c.centerCode.split('.');
                                  return parseInt(parts[parts.length - 1]) || 0;
                              });
                          const maxGroup = groupSuffixes.length > 0 ? Math.max(...groupSuffixes) : 0;
                          centerCode = `${classCode}.${maxGroup + 1}`;
                          
                          // Mock entry to prevent duplicate generation in same loop
                          chartOfAccounts.push({
                              id: 'temp', tenant_id: currentUser.tenant_id, classificationCode: classCode, classificationName: className,
                              centerCode, centerName: groupName, rubricCode: '', rubricName: ''
                          });
                      }

                      // 3. Generate Rubric Code
                      const currentMax = codeTracker[centerCode] || 0;
                      const nextSuffix = currentMax + 1;
                      codeTracker[centerCode] = nextSuffix;
                      const rubricCode = `${centerCode}.${nextSuffix}`;
                      const newId = `coa_imp_${Date.now()}_${i}`;

                      newCOA.push({
                          id: newId,
                          tenant_id: currentUser.tenant_id,
                          classificationCode: classCode,
                          classificationName: className,
                          centerCode: centerCode,
                          centerName: groupName,
                          rubricCode: rubricCode,
                          rubricName: rubricName
                      });
                  }
                  // Handle Legacy Import (6 columns)
                  else if (cols.length >= 6) {
                      const centerCode = cols[2];
                      let rubricCode = cols[4];
                      
                      // Auto-generate code if missing
                      if (!rubricCode && centerCode) {
                          const currentMax = codeTracker[centerCode] || 0;
                          const nextSuffix = currentMax + 1;
                          codeTracker[centerCode] = nextSuffix; // Update tracker
                          rubricCode = `${centerCode}.${nextSuffix}`;
                      } else if (rubricCode && centerCode) {
                          // If provided, ensure tracker is updated to avoid conflicts if mixed
                          const parts = rubricCode.split('.');
                          const suffix = parseInt(parts[parts.length - 1]);
                          if(!isNaN(suffix)) {
                              codeTracker[centerCode] = Math.max(codeTracker[centerCode] || 0, suffix);
                          }
                      }

                      if (rubricCode) {
                          const newId = `coa_imp_${Date.now()}_${i}`;
                          newCOA.push({
                              id: newId,
                              tenant_id: currentUser.tenant_id,
                              classificationCode: cols[0],
                              classificationName: cols[1],
                              centerCode: centerCode,
                              centerName: cols[3],
                              rubricCode: rubricCode,
                              rubricName: cols[5],
                          });
                      }
                  }
              }

              if (newCOA.length > 0) {
                  // Filter out temps created during simplified import
                  const validNewCOA = newCOA.filter(c => c.id !== 'temp');
                  const { error } = await supabase.from('chart_of_accounts').upsert(validNewCOA);
                  if (error) throw error;
                  
                  const existingIds = new Set(chartOfAccounts.filter(c=>c.id!=='temp').map(c => c.id));
                  const toAdd = validNewCOA.filter(c => !existingIds.has(c.id));
                  setChartOfAccounts(prev => {
                      // Update existing ones in state
                      const updated = prev.filter(c=>c.id!=='temp').map(p => {
                          const found = validNewCOA.find(n => n.id === p.id);
                          return found ? found : p;
                      });
                      return [...updated, ...toAdd];
                  });
                  alert(`${validNewCOA.length} contas processadas com sucesso!`);
              }
          } catch (error: any) {
              console.error("Erro importação COA:", error);
              alert(`Erro ao importar plano de contas: ${error.message}`);
          }
          if (coaFileInputRef.current) coaFileInputRef.current.value = '';
      };
      reader.readAsArrayBuffer(file);
  };

  const toggleBulkEditCOA = () => {
      if (isBulkEditingCOA) {
          setIsBulkEditingCOA(false);
          setBulkCOAData([]);
      } else {
          setBulkCOAData(JSON.parse(JSON.stringify(chartOfAccounts)));
          setIsBulkEditingCOA(true);
      }
  };

  const handleBulkChange = (index: number, field: keyof ChartOfAccount, value: string) => {
      const updated = [...bulkCOAData];
      updated[index] = { ...updated[index], [field]: value };
      setBulkCOAData(updated);
  };

  const saveBulkCOA = async () => {
      if (!isMockUser) {
        try {
            const { error } = await supabase.from('chart_of_accounts').upsert(bulkCOAData);
            if (error) throw error;
        } catch (error: any) {
            console.error("Erro salvar em massa:", error);
            alert("Erro ao salvar alterações.");
            return;
        }
      }
      setChartOfAccounts(bulkCOAData);
      setIsBulkEditingCOA(false);
      alert("Alterações em massa salvas com sucesso!");
  };

  const handleSelectAllCOA = () => {
      if (selectedCOAIds.size === chartOfAccounts.length) {
          setSelectedCOAIds(new Set());
      } else {
          setSelectedCOAIds(new Set(chartOfAccounts.map(c => c.id)));
      }
  };

  const handleSelectOneCOA = (id: string) => {
      const newSet = new Set(selectedCOAIds);
      if (newSet.has(id)) newSet.delete(id);
      else newSet.add(id);
      setSelectedCOAIds(newSet);
  };

  const handleBulkDeleteCOA = async () => {
      if (selectedCOAIds.size === 0) return;
      if (!window.confirm(`Tem certeza que deseja excluir ${selectedCOAIds.size} rubricas?`)) return;

      const idsToDelete = Array.from(selectedCOAIds);
      setChartOfAccounts(prev => prev.filter(c => !selectedCOAIds.has(c.id)));
      setSelectedCOAIds(new Set());

      if (!isMockUser) {
        try {
            const { error } = await supabase.from('chart_of_accounts').delete().in('id', idsToDelete);
            if (error) throw error;
        } catch (error: any) {
            console.error("Erro ao excluir rubricas:", error);
            alert("Erro ao excluir.");
            // Revert optimistic update on failure
            setChartOfAccounts(prev => [...prev, ...chartOfAccounts.filter(c => idsToDelete.includes(c.id))]);
            return;
        }
      }
      alert("Rubricas excluídas com sucesso!");
  };

  // ... (Transaction Handlers Unchanged) ...
  const handleUpdateInstallmentPreview = (index: number, field: 'amount' | 'dueDate', value: string) => {
      const updated = [...installmentsPreview];
      updated[index] = field === 'amount'
        ? { ...updated[index], amount: Number(value) }
        : { ...updated[index], dueDate: value, competenceDate: value };
      setInstallmentsPreview(updated);
  };

  const handleSaveTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    const isIncome = newRecord.type === TransactionType.INCOME;
    if (isIncome) {
      if (!newRecord.product_id) { alert("Selecione o Produto."); return; }
    } else if (!newRecord.rubricId && !rubricSplit.some(sp => sp.rubric_id)) {
      // Com rateio, a rubrica vem das fatias — o seletor único nem aparece.
      alert("Selecione uma Rubrica."); return;
    }

    // Receita: classificada pelo Produto (a rubrica é derivada pelo nome, igual ao
    // sync do Asaas, para o lançamento aparecer certo no DRE).
    const norm = (s?: string) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    // Entrada que abate despesa fica na rubrica dela: editar não a devolve à receita.
    const manterRubrica = !!newRecord.rubricId && rubricasDespesa.has(newRecord.rubricId);
    if (isIncome && !manterRubrica) {
      const prodName = products.find(p => p.id === newRecord.product_id)?.name;
      const match = chartOfAccounts.find(c => c.classificationCode === '1' && norm(c.rubricName) === norm(prodName))
        || chartOfAccounts.find(c => c.classificationCode === '1' && norm(c.rubricName) === norm('OUTRAS RECEITAS'));
      newRecord.rubricId = match?.id;
    }

    const displayCategory = isIncome && !manterRubrica
      ? (products.find(p => p.id === newRecord.product_id)?.name || 'Receita')
      : (chartOfAccounts.find(c => c.id === newRecord.rubricId)?.rubricName || 'Geral');
    const baseDescription = newRecord.description || 'Nova Transação';
    const todayStr = new Date().toISOString().split('T')[0];

    // Prepare revenue split payload if applicable
    const splitPayload = (newRecord.type === TransactionType.INCOME && newRecord.split_revenue && newRecord.split_revenue.length > 0)
        ? newRecord.split_revenue.filter(s => s.product_id && s.amount > 0)
        : null;

    // Rateio por rubrica, usado tanto no lançamento único quanto nas parcelas.
    const rubricRows = rubricSplit.filter(sp => sp.rubric_id && Number(sp.amount));
    const rubricRowsTotal = rubricRows.reduce((acc, sp) => acc + Number(sp.amount), 0);
    const dominante = (rows: { rubric_id: string; amount: number }[]) =>
      rows.length ? rows.reduce((a, b) => (Math.abs(b.amount) > Math.abs(a.amount) ? b : a)).rubric_id : undefined;

    /**
     * As fatias da parcela. Em "repetir valor", a parcela vale o total e o
     * rateio vai inteiro; em "dividir total", cada fatia encolhe na mesma
     * proporção. A última absorve o arredondamento para a soma bater com a
     * parcela — senão o DRE fica com centavos sobrando.
     */
    const rubricRowsFor = (installmentAmount: number) => {
      if (!rubricRows.length || !rubricRowsTotal) return undefined;
      const ratio = installmentAmount / rubricRowsTotal;
      const rows = rubricRows.map(sp => ({ ...sp, amount: Number((Number(sp.amount) * ratio).toFixed(2)) }));
      const diff = Number((installmentAmount - rows.reduce((a, b) => a + b.amount, 0)).toFixed(2));
      if (diff !== 0) rows[rows.length - 1].amount = Number((rows[rows.length - 1].amount + diff).toFixed(2));
      return rows;
    };

    if (installmentCount > 1 && !editingTransactionId) {
        // --- CREATE INSTALLMENTS ---
        const seriesId = `s_${Date.now()}`;
        const recordsToCreate = installmentsPreview.map((inst, i) => {
            const finalStatus = inst.dueDate < todayStr ? TransactionStatus.OVERDUE : TransactionStatus.PENDING;
            
            // Prorate split revenue if it exists
            const proratedSplits = splitPayload ? splitPayload.map(split => ({
                ...split,
                amount: parseFloat(((split.amount / installmentCount)).toFixed(2))
            })) : null;

            // Valor direto: o sinal digitado pelo usuário é mantido
            let installmentAmount = inst.amount;
            const rubricRowsDaParcela = rubricRowsFor(installmentAmount);
            return {
                id: `f${Date.now()}-${i}`,
                tenant_id: currentUser.tenant_id,
                description: `${baseDescription} (${i + 1}/${installmentCount})`,
                amount: installmentAmount,
                type: newRecord.type as TransactionType,
                status: finalStatus,
                dueDate: inst.dueDate,
                competenceDate: inst.competenceDate,
                category: displayCategory,
                rubricId: dominante(rubricRowsDaParcela || []) || newRecord.rubricId,
                split_rubrics: rubricRowsDaParcela,
                bankId: newRecord.bankId,
                companyId: newRecord.companyId,
                revenueTypeId: splitPayload ? undefined : newRecord.revenueTypeId,
                product_id: newRecord.product_id,
                split_revenue: proratedSplits || undefined,
                seriesId: seriesId,
            } as FinancialRecord;
        });
        
        // Handle remainder for prorated splits on the first installment
        if (splitPayload && recordsToCreate.length > 0) {
            const totalOriginalSplit = splitPayload.reduce((sum, s) => sum + s.amount, 0);
            const totalProrated = recordsToCreate.reduce((sum, rec) => sum + (rec.split_revenue?.reduce((s, sp) => s + sp.amount, 0) || 0), 0);
            const remainder = totalOriginalSplit - totalProrated;
            if (recordsToCreate[0].split_revenue && remainder !== 0) {
                recordsToCreate[0].split_revenue[0].amount += remainder;
            }
        }

        setRecords(prev => [...recordsToCreate, ...prev]);
        if (!isMockUser) {
            // Falhou: tira as parcelas da tela e deixa o formulário aberto para tentar de novo.
            if (!await gravar(supabase.from('financial_records').insert(recordsToCreate), 'salvar as parcelas')) {
                const criados = new Set(recordsToCreate.map(r => r.id));
                setRecords(prev => prev.filter(r => !criados.has(r.id)));
                return;
            }
        }

    } else {
        // --- CREATE/UPDATE SINGLE RECORD ---
        // Na edição, usar sempre newRecord (que reflete o formulário); installmentsPreview só para criação com parcelas
        const finalDueDate = editingTransactionId
            ? (newRecord.dueDate || todayStr)
            : (installmentsPreview.length > 0 ? installmentsPreview[0].dueDate : (newRecord.dueDate || todayStr));
        const finalStatus = newRecord.status || (finalDueDate < todayStr ? TransactionStatus.OVERDUE : TransactionStatus.PENDING);
        
        const finalAmount = editingTransactionId
            ? Number(newRecord.amount)
            : (installmentsPreview.length > 0 ? installmentsPreview[0].amount : Number(newRecord.amount));
        // Valor direto: o sinal digitado pelo usuário é mantido
        const calculatedAmount = finalAmount;
        // Com rateio, a soma das fatias manda no valor, e a rubrica principal
        // passa a ser a maior delas — as telas que leem rubricId sozinho
        // continuam mostrando algo coerente.
        const splitLimpo = rubricSplit.filter(sp => sp.rubric_id && Number(sp.amount));
        const usaRateio = splitLimpo.length > 0;
        if (usaRateio && rubricSplit.some(sp => !sp.rubric_id && Number(sp.amount))) {
          alert('Há uma linha do rateio com valor mas sem rubrica. Escolha a rubrica ou remova a linha.');
          return;
        }
        const valorFinal = usaRateio
          ? splitLimpo.reduce((acc, sp) => acc + Number(sp.amount), 0)
          : calculatedAmount;
        const rubricaDominante = usaRateio
          ? splitLimpo.reduce((a, b) => (Math.abs(b.amount) > Math.abs(a.amount) ? b : a)).rubric_id
          : newRecord.rubricId;

        const transactionToSave: Partial<FinancialRecord> = {
            ...newRecord,
            description: baseDescription,
            amount: valorFinal,
            rubricId: rubricaDominante,
            split_rubrics: usaRateio ? splitLimpo : undefined,
            // O sinal é a fonte única da verdade: positivo entra, negativo sai.
            // O type deixa de ser escolhido à parte para não poder discordar do
            // sinal — havia lançamento contado como receita numa tela e como
            // despesa em outra.
            type: valorFinal >= 0 ? TransactionType.INCOME : TransactionType.EXPENSE,
            dueDate: finalDueDate,
            competenceDate: finalDueDate,
            category: displayCategory,
            status: finalStatus,
            paymentDate: finalStatus === TransactionStatus.PAID ? (newRecord.paymentDate || finalDueDate) : undefined,
            revenueTypeId: splitPayload ? undefined : newRecord.revenueTypeId,
            split_revenue: splitPayload || undefined,
            // null explícito: "compartilhado" numa despesa precisa limpar o
            // sistema gravado — undefined some do JSON e o update não mexe.
            product_id: (newRecord.product_id || null) as any,
        };

        if (editingTransactionId) { 
            const original = records.find(rec => rec.id === editingTransactionId);
            if (!original) return;
            const finalRecord: FinancialRecord = {
                ...original, ...transactionToSave,
                // Cobrança do Asaas editada à mão: o sync passa a repetir
                // produto e rubrica escolhidos, em vez de reclassificar pela
                // descrição na rodada seguinte.
                ...(original.asaas_payment_id ? { product_manual: true } : {}),
            };

            console.log('[DEBUG EDIT] newRecord.amount:', newRecord.amount, 'type:', typeof newRecord.amount);
            console.log('[DEBUG EDIT] finalAmount:', finalAmount, 'calculatedAmount:', calculatedAmount);
            console.log('[DEBUG EDIT] transactionToSave.amount:', transactionToSave.amount);
            console.log('[DEBUG EDIT] finalRecord.amount:', finalRecord.amount);
            console.log('[DEBUG EDIT] original.amount:', original.amount);

            setRecords(prev => prev.map(rec => rec.id === editingTransactionId ? finalRecord : rec));
            if (!isMockUser) {
                try { 
                    // Remover campos que nao devem ser enviados no UPDATE para evitar rejeicao do Supabase
                    const { id: _id, tenant_id: _tid, created_at: _ca, ...updatePayload } = finalRecord as any;
                    console.log('[DEBUG] Update payload amount:', updatePayload.amount);
                    console.log('[DEBUG] editingTransactionId:', editingTransactionId);
                    const result = await supabase.from('financial_records').update(updatePayload).eq('id', editingTransactionId);

                    if (result.error) throw result.error;
                } 
                catch (error: any) {
                    // Volta a linha ao que está no banco e mantém o formulário aberto.
                    console.error("Error updating transaction:", error);
                    alert(`Não foi possível salvar a alteração. Nada foi gravado.\n\nDetalhe: ${error?.message || error}`);
                    setRecords(prev => prev.map(rec => rec.id === editingTransactionId ? original : rec));
                    return;
                }
            }
        } else {
            const finalRecord: FinancialRecord = { ...transactionToSave, id: `f${Date.now()}`, tenant_id: currentUser.tenant_id } as FinancialRecord;
            setRecords(prev => [finalRecord, ...prev]);
            if (!isMockUser) {
                if (!await gravar(supabase.from('financial_records').insert(finalRecord), 'salvar o lançamento')) {
                    setRecords(prev => prev.filter(r => r.id !== finalRecord.id));
                    return;
                }
            }
        }
    }
    setIsModalOpen(false); resetTransactionForm();
  };

  const openSingleRecordEditor = (record: FinancialRecord) => {
    setEditingTransactionId(record.id);
    
    setNewRecord({
        ...record,
        split_revenue: record.split_revenue || [],
        dueDate: dataDoLancamento(record),
    });
    // Reabre o rateio como estava gravado, para editar sem refazer.
    setRubricSplit(record.split_rubrics?.length ? record.split_rubrics.map(sp => ({ ...sp })) : []);

    setInstallmentCount(1);
    setInstallmentsPreview([{ dueDate: dataDoLancamento(record), competenceDate: dataDoLancamento(record), amount: record.amount }]);

    setIsModalOpen(true);
  };
  
  const handleEditTransaction = (e: React.MouseEvent, record: FinancialRecord) => {
      e.preventDefault();
      e.stopPropagation();
      if (record.seriesId) {
          setEditChoiceModal({ isOpen: true, record: record });
      } else {
          openSingleRecordEditor(record);
      }
  };

  const handleEditSingleInstallment = () => {
    if (editChoiceModal.record) {
        openSingleRecordEditor(editChoiceModal.record);
    }
    setEditChoiceModal({ isOpen: false, record: null });
  };
  
  const handleEditSeries = async () => {
    const record = editChoiceModal.record;
    if (!record || !record.seriesId) return;

    const seriesRecords = records
        .filter(r => r.seriesId === record.seriesId)
        .sort((a, b) => new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime());

    if (seriesRecords.length === 0) return;

    const paidCount = seriesRecords.filter(r => r.status === TransactionStatus.PAID).length;
    
    let confirmMessage = `Isso irá excluir TODAS as ${seriesRecords.length} parcelas desta série e permitirá que você crie um novo parcelamento do zero.`;
    if (paidCount > 0) {
        confirmMessage += `\n\nATENÇÃO: ${paidCount} parcela(s) já paga(s) serão removidas. Esta ação não pode ser desfeita.`;
    }
    confirmMessage += `\n\nDeseja continuar?`;

    if (window.confirm(confirmMessage)) {
        try {
            // STEP 1: Database operation first.
            if (!isMockUser) {
                const { error } = await supabase.from('financial_records').delete().eq('seriesId', record.seriesId);
                if (error) throw error;
            }

            // STEP 2: Database operation was successful, now update UI state.
            const baseDesc = (record.description || '').replace(/\s*\(\d+\/\d+\)$/, '');
            const totalAmount = seriesRecords.reduce((acc, r) => acc + r.amount, 0);
            const firstInstallment = seriesRecords[0];

            // This must be called to remove the old records from the UI.
            setRecords(prev => prev.filter(r => r.seriesId !== record.seriesId));
            
            // Prepare the new record form.
            setEditingTransactionId(null);
            setNewRecord({
                description: baseDesc,
                type: firstInstallment.type,
                rubricId: firstInstallment.rubricId,
                revenueTypeId: firstInstallment.revenueTypeId,
                product_id: firstInstallment.product_id,
                bankId: firstInstallment.bankId,
                companyId: firstInstallment.companyId,
                category: firstInstallment.category,
                amount: totalAmount,
                dueDate: new Date().toISOString().split('T')[0],
                status: TransactionStatus.PENDING,
                paymentDate: undefined,
            });
            setInstallmentCount(seriesRecords.length);
            setAmountDistribution('TOTAL');
            
            // Open the main transaction modal.
            setIsModalOpen(true);
            // Close the choice modal.
            setEditChoiceModal({ isOpen: false, record: null });

        } catch (error: any) {
            console.error("Failed to process series edit:", error);
            alert(`Ocorreu um erro ao tentar recriar a série: ${error.message}. Nenhuma alteração foi feita.`);
            // Since we didn't change state before the error, no rollback is needed. Just close the choice modal.
            setEditChoiceModal({ isOpen: false, record: null });
        }
    }
};

  // Exclusão passa pelo hook: cobrança do Asaas sai de lá também, e a de
  // assinatura pergunta se leva as futuras. Apagar só aqui deixava o cliente
  // sendo cobrado e o sync trazia a cobrança de volta em até uma hora.
  const { pedirExclusao, dialogoExclusao } = useExcluirCobrancas({
    records, subscriptions, setRecords, setSubscriptions, isMock: isMockUser,
    nomeCliente: id => companies.find(c => c.id === id)?.name || 'Sem cliente',
  });

  const handleDeleteTransaction = async (e: React.MouseEvent, id: string) => {
    e.preventDefault(); e.stopPropagation();
    const r = records.find(x => x.id === id);
    if (r) await pedirExclusao([r]);
  };
  const rubricSplitTotal = rubricSplit.reduce((acc, sp) => acc + (Number(sp.amount) || 0), 0);

  const resetTransactionForm = () => { setNewRecord({ description: '', amount: 0, type: TransactionType.EXPENSE, status: TransactionStatus.PENDING, dueDate: new Date().toISOString().split('T')[0], rubricId: '', revenueTypeId: '', bankId: '', companyId: '', split_revenue: [] }); setInstallmentCount(1); setAmountDistribution('TOTAL'); setInstallmentsPreview([]); setEditingTransactionId(null); setRubricSplit([]);  }
  const handleStatusChange = async (id: string, newStatus: TransactionStatus) => { const now = new Date().toISOString().split('T')[0]; const record = records.find(r => r.id === id); const updates: any = { status: newStatus }; if (record && newStatus === TransactionStatus.PAID && !record.paymentDate) { updates.paymentDate = now; } setRecords(prev => prev.map(r => { if (r.id === id) { return { ...r, ...updates }; } return r; })); if (!isMockUser) { const ok = await gravar(supabase.from('financial_records').update(updates).eq('id', id), 'atualizar o status do lançamento'); if (!ok && record) setRecords(prev => prev.map(r => r.id === id ? record : r)); } };

  // ... (Bulk actions unchanged) ...
  const handleSelectAll = (filteredRecords: FinancialRecord[]) => { if (selectedRecordIds.size === filteredRecords.length && filteredRecords.length > 0) { setSelectedRecordIds(new Set()); } else { setSelectedRecordIds(new Set(filteredRecords.map(r => r.id))); } };
  const handleSelectOne = (id: string) => { const newSet = new Set(selectedRecordIds); if (newSet.has(id)) newSet.delete(id); else newSet.add(id); setSelectedRecordIds(newSet); };
  const handleBulkDelete = async () => {
    const saiu = await pedirExclusao(records.filter(r => selectedRecordIds.has(r.id)));
    if (saiu.length) setSelectedRecordIds(prev => { const n = new Set(prev); saiu.forEach(id => n.delete(id)); return n; });
  };
  const handleBulkStatusChange = async (status: TransactionStatus) => {
    const idsToUpdate = Array.from(selectedRecordIds);
    const now = new Date().toISOString().split('T')[0];
    
    if (!isMockUser) {
      // Process in batches of 1000
      const batchSize = 1000;
      let allUpdatedData: any[] = [];
      
      for (let i = 0; i < idsToUpdate.length; i += batchSize) {
        const batch = idsToUpdate.slice(i, i + batchSize);
        const { data, error } = await supabase.from('financial_records').update({ status }).in('id', batch).select();
        
        if (error) {
          console.error("Error updating records:", error);
          alert("Erro ao atualizar os lançamentos. Tente novamente.");
          return;
        }
        
        if (data) {
          allUpdatedData = allUpdatedData.concat(data);
        }
      }
      
      setRecords(prev => prev.map(r => {
        const updatedRecord = allUpdatedData.find(d => d.id === r.id);
        return updatedRecord || r;
      }));
    } else {
      setRecords(prev => prev.map(r => {
        if (selectedRecordIds.has(r.id)) {
          const updatedPaymentDate = (status === TransactionStatus.PAID && !r.paymentDate) ? now : r.paymentDate;
          return { ...r, status: status, paymentDate: updatedPaymentDate } as FinancialRecord;
        }
        return r;
      }));
    }
    
    setSelectedRecordIds(new Set());
  };
  const handleBulkDuplicate = async () => {
    const recordsToDuplicate = records.filter(r => selectedRecordIds.has(r.id));
    const newRecords = recordsToDuplicate.map((r, i) => ({
      ...r,
      id: `dup-${Date.now()}-${i}`,
      description: `${r.description} (Cópia)`,
      status: TransactionStatus.PENDING,
      paymentDate: undefined
    }));
    
    setRecords(prev => [...newRecords, ...prev]);
    setSelectedRecordIds(new Set());
    
    if (!isMockUser) {
      // Insert in batches of 1000
      const batchSize = 1000;
      for (let i = 0; i < newRecords.length; i += batchSize) {
        const batch = newRecords.slice(i, i + batchSize);
        const { error } = await supabase.from('financial_records').insert(batch);
        if (error) {
          console.error('Error duplicating batch:', error);
          alert(`Erro ao duplicar registros: ${error.message}`);
          return;
        }
      }
    }
  };
  const handleBulkValidate = async () => {
    const ids = Array.from(selectedRecordIds);
    
    setRecords(prev => prev.map(r => ids.includes(r.id) ? { ...r, needsValidation: false } : r));
    setSelectedRecordIds(new Set());
    
    if (!isMockUser) {
      // Update in batches of 1000
      const batchSize = 1000;
      for (let i = 0; i < ids.length; i += batchSize) {
        const batch = ids.slice(i, i + batchSize);
        const { error } = await supabase.from('financial_records').update({ needsValidation: false }).in('id', batch);
        if (error) {
          console.error('Error validating batch:', error);
          alert(`Erro ao validar registros: ${error.message}`);
          return;
        }
      }
    }
  };

  /** Rubricas que o lançamento toca — mais de uma quando há rateio. */
  const rubricsOf = (r: FinancialRecord): ChartOfAccount[] => {
    const ids = r.split_rubrics?.length
      ? r.split_rubrics.map(sp => sp.rubric_id)
      : [r.rubricId];
    return ids.map(id => chartOfAccounts.find(c => c.id === id)).filter(Boolean) as ChartOfAccount[];
  };

  /**
   * Classificar o produto sem sair do relatório. product_manual trava o
   * registro contra o sync horário do Asaas, que reclassifica pela descrição e
   * desfaria a escolha em até uma hora.
   */
  const handleDrillProductChange = async (record: FinancialRecord, productId: string | null) => {
    // Renovação prevista não existe no banco: o produto dela vem da assinatura.
    // Gravar lá acerta todas as renovações futuras de uma vez — e também as
    // cobranças que o Asaas ainda vai emitir por ela.
    if (isProjected(record)) {
      const sub = subscriptions.find(x => x.asaas_id && x.asaas_id === record.asaas_subscription_id);
      if (!sub) { alert('Não encontrei a assinatura desta renovação.'); return []; }
      if (isMockUser) return [record.id];
      const { error } = await supabase.from('subscriptions')
        .update({ product_id: productId, product_manual: true })
        .eq('id', sub.id);
      if (error) { alert('Não foi possível trocar o produto da assinatura: ' + error.message); return []; }
      setSubscriptions?.(list => list.map(x => x.id === sub.id
        ? { ...x, product_id: (productId || undefined) as any, product_manual: true }
        : x));
      return [record.id];
    }

    const gravar = async (ids: string[]) => {
      setRecords(list => list.map(x => ids.includes(x.id)
        ? { ...x, product_id: (productId || undefined) as any, product_manual: true }
        : x));
      if (isMockUser) return true;
      const { error } = await supabase.from('financial_records')
        .update({ product_id: productId, product_manual: true })
        .in('id', ids);
      if (error) { alert('Não foi possível trocar o produto: ' + error.message); return false; }
      return true;
    };

    if (!await gravar([record.id])) return [];

    // Descrição repetida é a regra, não a exceção: o Asaas manda dezenas de
    // "Cobrança Asaas" iguais. Classificar uma de cada vez seria o mesmo
    // trabalho manual que este select veio eliminar.
    const mesmaDescricao = (a?: string, b?: string) =>
      (a || '').trim().toLowerCase() === (b || '').trim().toLowerCase();
    const iguais = records.filter(x => x.id !== record.id
      && mesmaDescricao(x.description, record.description)
      && (x.product_id || null) !== (productId || null));

    if (!iguais.length) return [record.id];

    const nome = products.find(p => p.id === productId)?.name || 'Sem produto';
    const ok = window.confirm(
      `Aplicar "${nome}" aos outros ${iguais.length} lançamento(s) com a mesma descrição?

` +
      `"${record.description}"`,
    );
    if (!ok) return [record.id];

    const ids = iguais.map(x => x.id);
    return await gravar(ids) ? [record.id, ...ids] : [record.id];
  };

  /**
   * O detalhe é um retrato tirado no clique. Editar um lançamento por ele tem
   * que aparecer na lista na hora, e o número clicado deixa de servir de
   * referência para o rodapé — o relatório já foi recalculado.
   */
  useEffect(() => {
    if (!isDrillDownOpen) return;
    const porId = new Map(records.map(r => [r.id, r]));
    const atual = drillDownRecords.flatMap(r =>
      isProjected(r) ? [r] : porId.has(r.id) ? [porId.get(r.id)!] : []);
    if (atual.length === drillDownRecords.length && atual.every((r, i) => r === drillDownRecords[i])) return;
    setDrillDownRecords(atual);
    setDrillDownExpected(undefined);
  }, [records]);

  // --- DRILL DOWN HANDLER (BUG FIX) ---
  /**
   * Abre o detalhe de um número do relatório.
   *
   * `dateKeys` é uma lista porque a coluna TOTAL é o mesmo nó somado em vários
   * meses — clicar nela tem que trazer os lançamentos de todos eles.
   */
  const handleCellClick = (node: any, dateKeys: string[], periodoLabel?: string) => {
      if (!node || !node.values) return;
      const alvo = dateKeys.reduce((a, k) => a + (node.values[k] || 0), 0);
      if (!alvo) return;
  
      // A célula pode conter renovação prevista; a lista tem que mostrar as
      // mesmas linhas, senão o detalhe não fecha com o total.
      if (node.mensageria) {
          const recs = [...new Set(itensMensageria.filter(i => dateKeys.includes(i.mes)).map(i => i.record))];
          setDrillDownRecords(recs);
          setDrillDownProductIds(undefined);
          setDrillDownRevTypeIds(undefined);
          setDrillDownRubricIds([RUBRICA_SAIDA, RUBRICA_ENTRADA]);
          setDrillDownTitle(node.name);
          setDrillDownSubtitle(`${periodoLabel || dateKeys.join(', ')} · pelo mês de consumo`);
          setDrillDownExpected(alvo);
          setIsDrillDownOpen(true);
          return;
      }
      const consumoNoPeriodo = new Set(itensMensageria.filter(i => dateKeys.includes(i.mes)).map(i => i.record.id));
      const recordsToDisplay = paraDRE([...validRecords, ...projectedRecords], idsAcordo).filter(r => {
          const rDate = dataDoLancamento(r);
          const noPeriodo = !!rDate && dateKeys.some(k => rDate.startsWith(k));
          if (!noPeriodo && !consumoNoPeriodo.has(r.id)) return false;

          if (node.type === 'ROOT') {
              // Linha de resultado: entra tudo que passou pelo período.
              return true;
          } else if (node.type === 'CLASSIFICATION') {
              if (node.code === '1') {
                  return r.amount >= 0 && !abateDespesa(r, rubricasDespesa);
              }
              // Com rateio, o lançamento aparece em toda classificação que ele toca.
              // Nome junto: várias classificações dividem o mesmo código.
              return rubricsOf(r).some(c => c.classificationCode === node.code
                && (!node.key || c.classificationName === node.name));
          } else if (node.type === 'CENTER') {
              return rubricsOf(r).some(c => c.centerCode === node.code);
          } else if (node.type === 'RUBRIC') {
              // A linha de receita segue a mesma dimensão do agrupamento:
              // Produto, Tipo de Receita, ou — sem nenhum dos dois — rubrica.
              const dim: 'PRODUCT' | 'REVENUE_TYPE' | 'COA' =
                products.some(p => p.active) ? 'PRODUCT'
                : revenueTypes.length > 0 ? 'REVENUE_TYPE'
                : 'COA';
              if (r.amount >= 0 && !abateDespesa(r, rubricasDespesa) && dim !== 'COA') {
                  const alvo = node.code === 'SEM_PRODUTO' ? null : node.code;
                  if (r.split_revenue && r.split_revenue.length > 0) {
                      return r.split_revenue.some(sp => ((dim === 'PRODUCT' ? sp.product_id : sp.revenue_type_id) ?? null) === alvo);
                  }
                  return ((dim === 'PRODUCT' ? r.product_id : r.revenueTypeId) ?? null) === alvo;
              }
              return rubricsOf(r).some(c => c.rubricCode === node.code);
          }
          return false;
      });
  
      // Quais rubricas formam este número: um lançamento rateado entra na lista
      // só com as fatias delas, e não inteiro.
      const rubricasDoNo = node.type === 'ROOT' ? undefined : chartOfAccounts.filter(c =>
        node.type === 'RUBRIC' ? c.rubricCode === node.code
        : node.type === 'CENTER' ? c.centerCode === node.code
        : c.classificationCode === node.code && (!node.key || c.classificationName === node.name),
      ).map(c => c.id);

      // Linha de receita: o código do nó é o produto (ou o tipo de receita).
      // Confirmar contra o cadastro evita confundir com rubrica de despesa,
      // que usa o mesmo tipo de nó.
      const dimReceita = products.some(p => p.active) ? 'PRODUCT'
        : revenueTypes.length > 0 ? 'REVENUE_TYPE' : 'COA';
      const ehNoDeProduto = node.type === 'RUBRIC' && dimReceita === 'PRODUCT'
        && (node.code === 'SEM_PRODUTO' || products.some(p => p.id === node.code));
      const ehNoDeTipoReceita = node.type === 'RUBRIC' && dimReceita === 'REVENUE_TYPE'
        && (node.code === 'SEM_PRODUTO' || revenueTypes.some(t => t.id === node.code));

      setDrillDownRecords(recordsToDisplay);
      setDrillDownProductIds(ehNoDeProduto ? [node.code] : undefined);
      setDrillDownRevTypeIds(ehNoDeTipoReceita ? [node.code] : undefined);
      setDrillDownRubricIds(rubricasDoNo?.length ? rubricasDoNo : undefined);
      setDrillDownTitle(node.name);
      setDrillDownSubtitle(periodoLabel || dateKeys.join(', '));
      setDrillDownExpected(alvo);
      setIsDrillDownOpen(true);
  };

  // --- Common Calculations ---
  const validRecords = records.filter(r => !r.needsValidation);
  const rubricasDespesa = useMemo(() => rubricasDeDespesa(chartOfAccounts), [chartOfAccounts]);
  // Produto Acordo: no DRE entra só a parte da Mirai (lib/acordoDRE).
  const idsAcordo = useMemo(() => new Set(products.filter(p => (p.name || '').trim().toLowerCase() === 'acordo').map(p => p.id)), [products]);
  /**
   * Mensageria no DRE é uma linha só, no mês de consumo: o cliente paga e o
   * Facebook é reembolsado um mês depois do uso, e em caixa a saída e a
   * entrada do mesmo consumo caíam em meses diferentes.
   */
  const itensMensageria = useMemo(() => itensMensageriaDRE(records.filter(r => !r.needsValidation)), [records]);
  const ehRubricaMensageria = (id?: string) => id === RUBRICA_SAIDA || id === RUBRICA_ENTRADA;

  /**
   * Renovações previstas das assinaturas ativas.
   *
   * O Asaas só emite a cobrança ~30/40 dias antes do vencimento, então o caixa
   * futuro secava logo à frente do último lote emitido, mesmo com a assinatura
   * ativa e sem prazo. Aqui o horizonte cobre pelo menos 24 meses e se estica
   * até onde o usuário estiver olhando.
   */
  const projectedRecords = useMemo(() => {
    if (!subscriptions.length) return [] as FinancialRecord[];
    const mesAtual = new Date().toISOString().slice(0, 7);
    const fim = [
      shiftMonthKey(mesAtual, 24),
      `${primaryPeriod.year}-12`,
      isCompareEnabled ? `${comparePeriod.year}-12` : '',
    ].filter(Boolean).sort().pop()!;
    // Depende de `records`, e não de `validRecords`: este último é recalculado
    // a cada render, o que faria a projeção inteira ser refeita a cada tecla
    // digitada na busca.
    return projectSubscriptions(subscriptions, records, { fromMonth: mesAtual, toMonth: fim });
  }, [subscriptions, records, primaryPeriod.year, comparePeriod.year, isCompareEnabled]);

  
  // --- DASHBOARD CHARTS DATA ---
  const dashboardChartsData = useMemo(() => {
      // Helper: filter and aggregate records for a given period
      const aggregatePeriod = (period: PeriodConfig) => {
          const monthMap = new Map<string, { month: string, income: number, expense: number, balance: number }>();
          const categoryMap = new Map<string, number>();
          const revenueTypeMap = new Map<string, number>();
          let totalIncome = 0; let totalExpense = 0; let totalPendingIncome = 0; let totalPendingExpense = 0;
          period.months.forEach(m => { const key = `${period.year}-${String(m).padStart(2, '0')}`; monthMap.set(key, { month: monthNames[m-1], income: 0, expense: 0, balance: 0 }); });
          let accumulatedBalance = 0;
          const filtered = validRecords.filter(r => {
              const d = r.dueDate;
              if (!d) return false;
              // Aporte, empréstimo e transferência entram no caixa, não no
              // resultado — ficam fora de receita, despesa, margem e DRE.
              if (r.non_operating) return false;
              const [y, mo] = d.split('-');
              return parseInt(y) === period.year && period.months.includes(parseInt(mo));
          });
          filtered.forEach(r => {
              const key = r.dueDate.slice(0, 7);
              const amt = r.amount; // Valor direto do lançamento, respeitando o sinal
              const isPositive = amt >= 0;
              if (r.status === TransactionStatus.PAID) {
                  if (monthMap.has(key)) { const entry = monthMap.get(key)!; if (isPositive) entry.income += amt; else entry.expense += Math.abs(amt); entry.balance = entry.income - entry.expense; }
                  if (isPositive) {
                      totalIncome += amt;
                      // Receita por Produto (respeita split por produto)
                      if (r.split_revenue && r.split_revenue.length > 0) {
                          r.split_revenue.forEach(sp => {
                              const pn = productName(sp.product_id) || 'Sem produto';
                              revenueTypeMap.set(pn, (revenueTypeMap.get(pn) || 0) + Math.abs(sp.amount));
                          });
                      } else {
                          const prodName = productName(r.product_id) || 'Sem produto';
                          revenueTypeMap.set(prodName, (revenueTypeMap.get(prodName) || 0) + amt);
                      }
                  } else {
                      const catName = r.category || 'Outros';
                      categoryMap.set(catName, (categoryMap.get(catName) || 0) + Math.abs(amt));
                  }
              }
              if (r.status !== TransactionStatus.PAID) {
                  if (isPositive) totalPendingIncome += amt; else totalPendingExpense += Math.abs(amt);
              }
          });
          const evolutionData = Array.from(monthMap.values()).map(d => { accumulatedBalance += d.balance; return { ...d, accBalance: accumulatedBalance }; });
          const categoryData = Array.from(categoryMap.entries()).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value).slice(0, 6);
          const revenueTypeData = Array.from(revenueTypeMap.entries()).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);
          const statusData = [{ name: 'Receitas', Pago: totalIncome, Pendente: totalPendingIncome }, { name: 'Despesas', Pago: totalExpense, Pendente: totalPendingExpense }];
          const margin = totalIncome > 0 ? ((totalIncome - totalExpense) / totalIncome) * 100 : 0;
          return { evolutionData, categoryData, revenueTypeData, statusData, totalIncome, totalExpense, balance: totalIncome - totalExpense, totalPendingIncome, totalPendingExpense, margin };
      };

      const primary = aggregatePeriod(dashboardPrimaryPeriod);
      const compare = isDashboardCompareEnabled ? aggregatePeriod(dashboardComparePeriod) : null;

      // Build combined evolution data for comparison chart
      const combinedEvolutionData = primary.evolutionData.map((d, i) => ({
          ...d,
          incomeCompare: compare?.evolutionData[i]?.income ?? null,
          expenseCompare: compare?.evolutionData[i]?.expense ?? null,
      }));

      // Delta helpers
      const delta = (curr: number, prev: number | null) => {
          if (prev === null || prev === 0) return null;
          return ((curr - prev) / Math.abs(prev)) * 100;
      };

      // ── NOVOS DATASETS ──────────────────────────────────────────────────────

      // 1. Receita por Tipo — Barras Mensais (todos os meses do período principal)
      const revenueTypeMonthlyMap = new Map<string, Map<string, number>>(); // month -> rtName -> value
      const primaryKeys = dashboardPrimaryPeriod.months.map(m => `${dashboardPrimaryPeriod.year}-${String(m).padStart(2,'0')}`);
      primaryKeys.forEach(k => revenueTypeMonthlyMap.set(k, new Map()));
      validRecords.filter(r => {
          if (!r.dueDate || r.amount <= 0 || r.status !== TransactionStatus.PAID) return false;
          return primaryKeys.includes(r.dueDate.slice(0,7));
      }).forEach(r => {
          const key = r.dueDate.slice(0,7);
          const monthMap2 = revenueTypeMonthlyMap.get(key)!;
          if (r.split_revenue && r.split_revenue.length > 0) {
              r.split_revenue.forEach(sp => {
                  const pn = productName(sp.product_id) || 'Sem produto';
                  monthMap2.set(pn, (monthMap2.get(pn) || 0) + sp.amount);
              });
          } else {
              const prodName = productName(r.product_id) || 'Sem produto';
              monthMap2.set(prodName, (monthMap2.get(prodName) || 0) + r.amount);
          }
      });
      const allRevenueTypeNames = Array.from(new Set(Array.from(revenueTypeMonthlyMap.values()).flatMap(m => Array.from(m.keys()))));
      const revenueTypeMonthlyData = primaryKeys.map(k => {
          const entry: Record<string, any> = { month: monthNames[parseInt(k.split('-')[1])-1] };
          allRevenueTypeNames.forEach(name => { entry[name] = revenueTypeMonthlyMap.get(k)?.get(name) || 0; });
          return entry;
      });

      // 2. Inadimplência / Atraso por mês
      const overdueMap = new Map<string, { month: string, pago: number, atrasado: number, pendente: number }>();
      primaryKeys.forEach(k => overdueMap.set(k, { month: monthNames[parseInt(k.split('-')[1])-1], pago: 0, atrasado: 0, pendente: 0 }));
      validRecords.filter(r => r.amount > 0 && primaryKeys.includes(r.dueDate?.slice(0,7) || '')).forEach(r => {
          const key = r.dueDate.slice(0,7);
          const entry = overdueMap.get(key);
          if (!entry) return;
          if (r.status === TransactionStatus.PAID) entry.pago += r.amount;
          else if (r.status === TransactionStatus.OVERDUE) entry.atrasado += r.amount;
          else entry.pendente += r.amount;
      });
      const overdueData = Array.from(overdueMap.values());

      // 3. Top 7 Clientes por Receita
      const clientIncomeMap = new Map<string, number>();
      validRecords.filter(r => r.amount > 0 && r.status === TransactionStatus.PAID && r.companyId && primaryKeys.includes(r.dueDate?.slice(0,7) || '')).forEach(r => {
          clientIncomeMap.set(r.companyId!, (clientIncomeMap.get(r.companyId!) || 0) + r.amount);
      });
      const topClientsData = Array.from(clientIncomeMap.entries())
          .map(([id, value]) => ({ name: companies.find(c => c.id === id)?.name || id, value }))
          .sort((a, b) => b.value - a.value).slice(0, 7);

      // 4. Top 7 Fornecedores por Despesa
      const supplierExpenseMap = new Map<string, number>();
      validRecords.filter(r => r.amount < 0 && r.status === TransactionStatus.PAID && r.companyId && primaryKeys.includes(r.dueDate?.slice(0,7) || '')).forEach(r => {
          supplierExpenseMap.set(r.companyId!, (supplierExpenseMap.get(r.companyId!) || 0) + Math.abs(r.amount));
      });
      const topSuppliersData = Array.from(supplierExpenseMap.entries())
          .map(([id, value]) => ({ name: companies.find(c => c.id === id)?.name || id, value }))
          .sort((a, b) => b.value - a.value).slice(0, 7);

      // 5. Distribuição de Vencimentos Futuros (próximos 60 dias, por semana)
      const today = new Date();
      const in60Days = new Date(today); in60Days.setDate(today.getDate() + 60);
      const weeklyDueMap = new Map<string, { week: string, receita: number, despesa: number }>();
      for (let i = 0; i < 9; i++) {
          const weekStart = new Date(today); weekStart.setDate(today.getDate() + i * 7);
          const label = `${weekStart.toLocaleDateString('pt-BR', {day:'2-digit',month:'2-digit'})}`;
          weeklyDueMap.set(String(i), { week: label, receita: 0, despesa: 0 });
      }
      validRecords.filter(r => r.status === TransactionStatus.PENDING && r.dueDate).forEach(r => {
          const due = new Date(r.dueDate + 'T12:00:00');
          if (due < today || due > in60Days) return;
          const diffDays = Math.floor((due.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
          const weekIdx = String(Math.floor(diffDays / 7));
          const entry = weeklyDueMap.get(weekIdx);
          if (!entry) return;
          if (r.amount >= 0) entry.receita += r.amount;
          else entry.despesa += Math.abs(r.amount);
      });
      const futureDueData = Array.from(weeklyDueMap.values()).filter(d => d.receita > 0 || d.despesa > 0);

      // 6. Margem Líquida por Mês
      const marginMonthlyData = primary.evolutionData.map(d => ({
          month: d.month,
          margem: d.income > 0 ? parseFloat(((d.income - d.expense) / d.income * 100).toFixed(1)) : 0,
          margemCompare: null as number | null,
      })).map((d, i) => ({
          ...d,
          margemCompare: compare ? (compare.evolutionData[i]?.income > 0 ? parseFloat(((compare.evolutionData[i].income - compare.evolutionData[i].expense) / compare.evolutionData[i].income * 100).toFixed(1)) : 0) : null,
      }));

      // 7. Receita Acumulada no Ano (todos os meses do ano do período principal)
      const yearMonths = [1,2,3,4,5,6,7,8,9,10,11,12];
      let accIncome = 0;
      const accumulatedIncomeData = yearMonths.map(m => {
          const key = `${dashboardPrimaryPeriod.year}-${String(m).padStart(2,'0')}`;
          const monthIncome = validRecords.filter(r => r.amount > 0 && r.status === TransactionStatus.PAID && r.dueDate?.startsWith(key)).reduce((s, r) => s + r.amount, 0);
          accIncome += monthIncome;
          return { month: monthNames[m-1], acumulado: accIncome, mensal: monthIncome };
      });

      return {
          ...primary,
          evolutionData: combinedEvolutionData,
          compare,
          deltaIncome: delta(primary.totalIncome, compare?.totalIncome ?? null),
          deltaExpense: delta(primary.totalExpense, compare?.totalExpense ?? null),
          deltaBalance: delta(primary.balance, compare?.balance ?? null),
          deltaMargin: compare ? (primary.margin - (compare?.margin ?? 0)) : null,
          // novos
          revenueTypeMonthlyData,
          allRevenueTypeNames,
          overdueData,
          topClientsData,
          topSuppliersData,
          futureDueData,
          marginMonthlyData,
          accumulatedIncomeData,
      };
  }, [validRecords, dashboardPrimaryPeriod, dashboardComparePeriod, isDashboardCompareEnabled, revenueTypes, companies]);

  const buildHierarchy = () => {
      const primaryKeys = primaryPeriod.months.map(m => `${primaryPeriod.year}-${String(m).padStart(2, '0')}`);
      const compareKeys = isCompareEnabled ? comparePeriod.months.map(m => `${comparePeriod.year}-${String(m).padStart(2, '0')}`) : [];
      /**
       * As renovações previstas entram sempre: sem a receita das assinaturas, os
       * meses à frente do último lote do Asaas pareciam uma queda de faturamento
       * que não existe.
       */
      const baseRecords = paraDRE([...validRecords, ...projectedRecords], idsAcordo);
      const hierarchy: any[] = []; const netResult: Record<string, number> = {}; const prevNetResult: Record<string, number> = {};
      
      /**
       * Quanto deste lançamento pertence às rubricas do nó. Com rateio, só a
       * fatia de cada rubrica conta — sem isso o valor cheio entraria na
       * rubrica principal e o DRE mostraria o dobro do que existe.
       */
      const amountForRubrics = (r: FinancialRecord, rubricIds: string[]): number => {
        if (r.split_rubrics?.length) {
          return r.split_rubrics
            .filter(sp => rubricIds.includes(sp.rubric_id || ''))
            .reduce((acc, sp) => acc + (Number(sp.amount) || 0), 0);
        }
        return rubricIds.includes(r.rubricId || '') ? r.amount : 0;
      };
      const touchesRubrics = (r: FinancialRecord, rubricIds: string[]): boolean =>
        r.split_rubrics?.length
          ? r.split_rubrics.some(sp => rubricIds.includes(sp.rubric_id || ''))
          : rubricIds.includes(r.rubricId || '');

      const calculateValueForNode = (rubricIds: string[], keys: string[], isExpense: boolean) => { 
        const vals: Record<string, number> = {}; 
        keys.forEach(key => { 
            vals[key] = baseRecords
              .filter(r => touchesRubrics(r, rubricIds) && dataDoLancamento(r).startsWith(key))
              .reduce((acc, r) => acc + amountForRubrics(r, rubricIds), 0);
        }); 
        return vals; 
      };

      const valoresMensageria = (keys: string[]) => {
        const vals: Record<string, number> = {};
        keys.forEach(key => { vals[key] = itensMensageria.filter(i => i.mes === key).reduce((acc, i) => acc + i.valor, 0); });
        return vals;
      };
      
      /**
       * Por qual dimensão a receita abre.
       *
       * Produto é o cadastro novo, mas quem entrou antes dele classifica a
       * receita por Tipo de Receita — na Clínica Huk são as clínicas/dentistas
       * (Clínica Daniel, Clínica Camila...). Agrupar sempre por produto jogava
       * essas empresas inteiras numa linha "Sem produto". Sem nenhum dos dois,
       * a receita abre pelo plano de contas, igual à despesa.
       */
      const revenueDim: 'PRODUCT' | 'REVENUE_TYPE' | 'COA' =
        products.some(p => p.active) ? 'PRODUCT'
        : revenueTypes.length > 0 ? 'REVENUE_TYPE'
        : 'COA';

      /** Os "produtos" da linha de receita, conforme a dimensão em uso. */
      const revenueBuckets: { id: string | null, name: string }[] =
        revenueDim === 'PRODUCT'
          ? [...products.filter(p => p.active).map(p => ({ id: p.id as string | null, name: p.name })),
             { id: null, name: 'Sem produto' }]
          : [...revenueTypes.map(rt => ({ id: rt.id as string | null, name: rt.name })),
             { id: null, name: 'Sem tipo de receita' }];

      /** Quanto do lançamento pertence ao balde, respeitando o rateio. */
      const revenueShare = (record: FinancialRecord, bucketId: string | null): number => {
        const splits = record.split_revenue;
        if (splits && splits.length > 0) {
          // O rateio antigo grava revenue_type_id; o novo, product_id.
          return splits
            .filter(sp => ((revenueDim === 'PRODUCT' ? sp.product_id : sp.revenue_type_id) ?? null) === bucketId)
            .reduce((sum, sp) => sum + sp.amount, 0);
        }
        const own = revenueDim === 'PRODUCT' ? (record.product_id ?? null) : (record.revenueTypeId ?? null);
        return own === bucketId ? record.amount : 0;
      };

      const calculateValueForRevenueType = (productId: string | null, keys: string[]) => {
          const vals: Record<string, number> = {};
          keys.forEach(key => {
              let totalForMonth = 0;

              const monthRecords = baseRecords.filter(r => {
                  if (r.amount <= 0 || abateDespesa(r, rubricasDespesa)) return false; // Só receita: o resto abate a despesa
                  return dataDoLancamento(r).startsWith(key);
              });

              monthRecords.forEach(record => { totalForMonth += revenueShare(record, productId); });

              vals[key] = totalForMonth;
          });
          return vals;
      };

      // Uma linha por classificação real (código + nome). Agrupar só pelo
      // código fundia CUSTO FIXO, CUSTO VARIÁVEL, INVESTIMENTOS e
      // NÃO-OPERACIONAIS num bloco único, com o nome do primeiro deles.
      let classifications = uniqueClassifications.map(c => ({ ...c }));
      if (!classifications.some(c => c.code === '1')) {
        classifications = [{ key: '1|RECEITA OPERACIONAL', code: '1', name: 'RECEITA OPERACIONAL' }, ...classifications];
      }
      classifications.forEach(cls => {
          const clsCode = cls.code;
          const clsName = cls.name || `GRUPO ${clsCode}`;
          // `code` continua sendo o código real — é o que diz se a linha é
          // despesa. A chave composta vai à parte, para React e drill-down.
          const clsNode: any = { code: clsCode, key: cls.key, name: clsName, type: 'CLASSIFICATION', values: {}, prevValues: {}, children: [] };
          const isExpense = clsCode !== '1';
          
          if (clsCode === '1' && revenueDim !== 'COA') { // Receita por Produto ou Tipo de Receita
              revenueBuckets.forEach(pb => {
                  const rtNode = { code: pb.id || 'SEM_PRODUTO', name: pb.name, type: 'RUBRIC', values: calculateValueForRevenueType(pb.id, primaryKeys), prevValues: calculateValueForRevenueType(pb.id, compareKeys) };
                  clsNode.children.push(rtNode);
              });
          } else { // Despesas — e receitas de quem não usa produto — pelo plano de contas
              const centers = uniqueCenters.filter(c => c.classificationKey === cls.key).map(c => c.code).sort();
              centers.forEach(centerCode => { 
                  const centerName = chartOfAccounts.find(c => c.centerCode === centerCode)?.centerName || 'Geral'; 
                  const centerNode: any = { code: centerCode, name: centerName, type: 'CENTER', values: {}, prevValues: {}, children: [] };
                  const rubrics = chartOfAccounts.filter(c => c.centerCode === centerCode).sort((a,b) => a.rubricCode.localeCompare(b.rubricCode, undefined, { numeric: true }));
                  rubrics.forEach(rubric => { 
                      // A entrada de mensageria some como linha: ela já está
                      // descontada na de saída, que mostra só o gasto da Mirai.
                      if (rubric.id === RUBRICA_ENTRADA) return;
                      // Repasse ao credor também some: o acordo já entra só com os 20% da Mirai.
                      if (rubric.id === RUBRICA_REPASSE_CREDOR) return;
                      if (rubric.id === RUBRICA_SAIDA) {
                          centerNode.children.push({ code: rubric.rubricCode, name: 'MENSAGERIA E ADS', type: 'RUBRIC', mensageria: true,
                            values: valoresMensageria(primaryKeys), prevValues: valoresMensageria(compareKeys) });
                          return;
                      }
                      const rubricNode = { code: rubric.rubricCode, name: rubric.rubricName, type: 'RUBRIC', values: calculateValueForNode([rubric.id], primaryKeys, isExpense), prevValues: calculateValueForNode([rubric.id], compareKeys, isExpense) }; 
                      centerNode.children.push(rubricNode);
                  });
                  primaryKeys.forEach(k => { centerNode.values[k] = centerNode.children.reduce((acc, child) => acc + (child.values[k] || 0), 0); });
                  compareKeys.forEach(k => { centerNode.prevValues[k] = centerNode.children.reduce((acc, child) => acc + (child.prevValues[k] || 0), 0); });
                  clsNode.children.push(centerNode);
              });
          }

          primaryKeys.forEach(k => { clsNode.values[k] = clsNode.children.reduce((acc, child) => acc + (child.values[k] || 0), 0); });
          compareKeys.forEach(k => { clsNode.prevValues[k] = clsNode.children.reduce((acc, child) => acc + (child.prevValues[k] || 0), 0); });
          hierarchy.push(clsNode);
      });
      primaryKeys.forEach(k => { netResult[k] = hierarchy.reduce((acc, cls) => acc + (cls.values[k] || 0), 0); });
      compareKeys.forEach(k => { prevNetResult[k] = hierarchy.reduce((acc, cls) => acc + (cls.prevValues[k] || 0), 0); });
      return { hierarchy, primaryKeys, compareKeys, netResult, prevNetResult };
  };

  const handleGenerateInsight = async () => { setLoadingInsight(true); const result = await generateFinancialInsight(validRecords); setInsight(result); setLoadingInsight(false); };

  const renderTransactionTable = (customRecords?: FinancialRecord[], isValidationMode: boolean = false) => {
    const recordsToShow = customRecords || (isValidationMode ? pendingValidationRecords : validRecords);
    const allSelected = recordsToShow.length > 0 && selectedRecordIds.size === recordsToShow.length;
    return (
        <div className="space-y-4 animate-in fade-in">
           {isValidationMode && (
               <>
                   <div className="bg-yellow-50 border border-yellow-100 p-4 rounded-lg flex items-start mb-4"><AlertCircle className="text-yellow-600 mr-3 flex-shrink-0 mt-0.5" size={20} /><div><h4 className="font-bold text-yellow-800 text-sm">Atenção Necessária</h4><p className="text-sm text-yellow-700 mt-1">Estas transações foram importadas ou geradas automaticamente e precisam de categorização ou confirmação.</p></div></div>
                   {selectedRecordIds.size > 0 && (<div className="flex items-center justify-between bg-white p-3 rounded-lg border border-gray-100 shadow-sm animate-in slide-in-from-top-2"><div className="flex items-center space-x-3"><div className="bg-mcsystem-500 text-white px-3 py-1.5 rounded-md text-sm font-bold flex items-center shadow-sm"><CheckSquare size={16} className="mr-2"/> {selectedRecordIds.size} Selecionados</div><button onClick={() => setSelectedRecordIds(new Set())} className="text-gray-500 hover:text-gray-700 text-sm flex items-center"><X size={14} className="mr-1"/> Cancelar</button></div><div className="flex items-center space-x-2"><button onClick={handleBulkValidate} className="bg-green-100 text-green-700 hover:bg-green-200 px-3 py-1.5 rounded text-xs font-bold transition-colors flex items-center border border-green-200"><CheckCircle2 size={14} className="mr-1"/> Validar Todos</button><button onClick={handleBulkDelete} className="bg-red-50 text-red-600 hover:bg-red-100 px-3 py-1.5 rounded text-xs font-bold transition-colors flex items-center border border-red-200"><Trash2 size={14} className="mr-1"/> Excluir Todos</button></div></div>)}
               </>
           )}
            <div className="bg-white rounded-lg shadow-sm border border-gray-100 overflow-hidden">
                <table className="w-full text-left text-sm text-gray-600">
                    <thead className="bg-gray-50 text-gray-700 font-bold border-b border-gray-200 uppercase text-xs tracking-wider">
                        <tr>{isValidationMode && (<th className="p-4 w-10 text-center"><div onClick={() => handleSelectAll(recordsToShow)} className="cursor-pointer text-gray-400 hover:text-mcsystem-500 transition-colors">{allSelected ? <CheckSquare size={18} className="text-mcsystem-500" /> : <Square size={18} />}</div></th>)}<th className="p-4">Descrição</th><th className="p-4">Data</th><th className="p-4">Valor</th><th className="p-4">Tipo</th><th className="p-4">Categoria / Rubrica</th><th className="p-4 text-center">Ações</th></tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                        {recordsToShow.map(r => {
                            const realValue = r.amount; const isPositiveFlow = realValue >= 0; const isSelected = selectedRecordIds.has(r.id);
                            return (
                            <tr key={r.id} className={`hover:bg-gray-50 group transition-colors ${isSelected ? 'bg-blue-50/50' : ''}`}>
                                {isValidationMode && (<td className="p-4 text-center"><div onClick={() => handleSelectOne(r.id)} className="cursor-pointer text-gray-300 hover:text-mcsystem-500 transition-colors">{isSelected ? <CheckSquare size={18} className="text-mcsystem-500" /> : <Square size={18} />}</div></td>)}
                                <td className="p-4 font-medium text-gray-800">{r.description}{r.companyId && (<div className="flex items-center mt-1 text-[10px] text-gray-500 font-normal"><Building size={10} className="mr-1" />{companies.find(c => c.id === r.companyId)?.name}</div>)}</td>
                                <td className="p-4">{new Date(dataDoLancamento(r)).toLocaleDateString('pt-BR', {timeZone: 'UTC'})}</td>
                                <td className={`p-4 font-bold ${isPositiveFlow ? 'text-green-600' : 'text-red-500'}`}>{isPositiveFlow ? '+' : ''} R$ {(realValue || 0).toLocaleString('pt-BR')}</td>
                                <td className="p-4"><span className={`px-2 py-1 rounded text-xs font-bold ${r.type === TransactionType.INCOME ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>{r.type}</span></td>
                                <td className="p-4">{r.rubricId ? (<span className="bg-blue-50 text-blue-700 px-2 py-1 rounded text-xs border border-blue-100">{chartOfAccounts.find(c => c.id === r.rubricId)?.rubricName || r.category}</span>) : (r.revenueTypeId ? (<span className="bg-emerald-50 text-emerald-700 px-2 py-1 rounded text-xs border border-emerald-100">{revenueTypes.find(rt => rt.id === r.revenueTypeId)?.name || 'Receita'}</span>) : (<span className="bg-yellow-100 text-yellow-700 px-2 py-1 rounded text-xs border border-yellow-200 flex items-center w-fit"><AlertCircle size={10} className="mr-1"/> Definir Categoria</span>))}</td>
                                <td className="p-4 text-center">{isProjected(r) ? (<span title="Renovação da assinatura que o Asaas ainda não emitiu" className="inline-flex items-center px-2.5 py-1 bg-blue-50 text-blue-700 rounded text-xs font-medium"><CalendarClock size={12} className="mr-1"/> Previsto</span>) : (<div className="flex justify-center space-x-2"><button onClick={(e) => handleEditTransaction(e, r)} className="flex items-center px-3 py-1 bg-mcsystem-500 text-white rounded text-xs hover:bg-mcsystem-600 transition-colors shadow-sm"><Pencil size={12} className="mr-1"/> {isValidationMode ? 'Validar' : 'Editar'}</button><button type="button" onClick={(e) => { e.stopPropagation(); handleDeleteTransaction(e, r.id); }} className="p-1.5 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded transition-colors relative z-10"><Trash2 size={16} className="pointer-events-none"/></button></div>)}</td>
                            </tr>
                        )})}
                        {recordsToShow.length === 0 && (<tr><td colSpan={isValidationMode ? 7 : 6} className="p-8 text-center text-gray-400">{isValidationMode ? 'Tudo certo! Nenhuma pendência.' : 'Nenhuma transação encontrada.'}</td></tr>)}
                    </tbody>
                </table>
            </div>
        </div>
    );
  };

  const renderUnifiedTransactions = () => {
      // Pendente de validação fica fora da lista e do DRE; quem cuida dele é a Conciliação.
      const base = validRecords;
      let filtered = base.filter(r => {
          const matchesType = reconFilterType === 'ALL' || r.type === reconFilterType;
          const matchesStatus = reconFilterStatus === 'ALL' || r.status === reconFilterStatus;
          const matchesBank = reconFilterBank === 'ALL' || r.bankId === reconFilterBank;
          if (!inRange(dataDoLancamento(r), reconRange)) return false;
          const matchesSearch = r.description.toLowerCase().includes(reconSearch.toLowerCase()) || (chartOfAccounts.find(c=>c.id===r.rubricId)?.rubricName || r.category ||'').toLowerCase().includes(reconSearch.toLowerCase()) || r.amount.toString().includes(reconSearch);
          return matchesType && matchesStatus && matchesSearch && matchesBank;
      });

      if (sortConfig.key) {
        filtered.sort((a, b) => {
            let aValue: any;
            let bValue: any;

            if (sortConfig.key === 'category') {
                aValue = chartOfAccounts.find(c => c.id === a.rubricId)?.rubricName || (a.revenueTypeId ? revenueTypes.find(rt => rt.id === a.revenueTypeId)?.name : a.category) || '';
                bValue = chartOfAccounts.find(c => c.id === b.rubricId)?.rubricName || (b.revenueTypeId ? revenueTypes.find(rt => rt.id === b.revenueTypeId)?.name : b.category) || '';
            } else if (sortConfig.key === 'amount') {
                aValue = a.amount;
                bValue = b.amount;
            } else if (sortConfig.key === 'dueDate') {
                aValue = dataDoLancamento(a);
                bValue = dataDoLancamento(b);
            } else {
                aValue = a[sortConfig.key as keyof FinancialRecord];
                bValue = b[sortConfig.key as keyof FinancialRecord];
            }

            const valA = aValue;
            const valB = bValue;

            const isANull = valA === null || valA === undefined || valA === '';
            const isBNull = valB === null || valB === undefined || valB === '';
            if (isANull && isBNull) return 0;
            if (isANull) return 1;
            if (isBNull) return -1;
            
            let comparison = 0;
            if (typeof valA === 'number' && typeof valB === 'number') {
                comparison = valA - valB;
            } else if (sortConfig.key === 'dueDate') {
                const dateA = new Date(valA).getTime();
                const dateB = new Date(valB).getTime();
                comparison = dateA - dateB;
            } else {
                comparison = String(valA).localeCompare(String(valB), 'pt-BR', { sensitivity: 'base' });
            }
            
            return sortConfig.direction === 'ascending' ? comparison : -comparison;
        });
      }

      // Saldo acumulado: acumula sobre a MESMA lista que a tabela mostra, só que
      // sempre no sentido cronológico (de baixo pra cima quando a ordenação é do
      // mais novo pro mais antigo). Antes ele acumulava numa ordem própria
      // (data + id): como quase todo dia tem mais de um lançamento, o
      // desempate não batia com o da tela e a coluna não fechava de uma linha
      // para a seguinte — a diferença entre duas linhas vizinhas era o valor de
      // outra linha, o que dava a impressão de valor somado com o sinal errado.
      const runningBalance = new Map<string, number>();
      const chronological = sortConfig.key === 'dueDate'
        ? (sortConfig.direction === 'descending' ? [...filtered].reverse() : filtered)
        // Ordenada por outra coluna, a leitura linha a linha não existe: cai no
        // saldo por data mesmo, preservando a ordem da tela dentro do mesmo dia.
        : [...filtered].sort((a, b) => dataDoLancamento(a).localeCompare(dataDoLancamento(b)));
      // O saldo parte do saldo real da conta no início do período: saldo
      // inicial dela mais tudo que foi pago nela antes. Sem banco escolhido, é a
      // conta Asaas, a única em uso. A conta é a mesma do sync, que ancora o
      // saldo inicial no saldo do Asaas na virada para novembro.
      const contaSaldo = reconFilterBank === 'ALL'
        ? banks.find(b => (b.name || '').trim().toLowerCase() === 'asaas')
        : banks.find(b => b.id === reconFilterBank);
      const saldoInicial = contaSaldo
        ? (Number(contaSaldo.initialBalance) || 0) + records
            .filter(r => r.bankId === contaSaldo.id && r.status === TransactionStatus.PAID
              && !!reconRange.from && (r.paymentDate || r.dueDate || '') < reconRange.from)
            .reduce((a, r) => a + (r.amount || 0), 0)
        : 0;
      let acc = saldoInicial;
      chronological.forEach(r => { acc += (r.amount || 0); runningBalance.set(r.id, acc); });
      const chronoPos = new Map(chronological.map((r, i) => [r.id, i]));
      const finalBalance = acc;
      const totalPeriodo = acc - saldoInicial;

      // Saldo realizado: só o que já está na conta, no dia em que caiu (data do
      // pagamento, que nas cobranças é a do crédito no Asaas). Pendente e
      // atrasado ficam no previsto. Linha de data futura mostra o saldo de hoje.
      const hojeISO = new Date().toISOString().slice(0, 10);
      const movConta = contaSaldo
        ? records
            .filter(r => r.bankId === contaSaldo.id && r.status === TransactionStatus.PAID)
            .map(r => ({ d: (r.paymentDate || r.dueDate || '').slice(0, 10), v: r.amount || 0 }))
            .filter(m => m.d && (!reconRange.from || m.d >= reconRange.from))
            .sort((a, b) => a.d.localeCompare(b.d))
        : [];
      const acumConta: { d: string; s: number }[] = [];
      let somaConta = saldoInicial;
      movConta.forEach(m => { somaConta += m.v; acumConta.push({ d: m.d, s: somaConta }); });
      const saldoRealizadoAte = (dia: string) => {
        const ate = dia || hojeISO;
        let lo = 0, hi = acumConta.length - 1, achado = saldoInicial;
        while (lo <= hi) {
          const meio = (lo + hi) >> 1;
          if (acumConta[meio].d <= ate) { achado = acumConta[meio].s; lo = meio + 1; } else hi = meio - 1;
        }
        return achado;
      };
      // O que ainda não foi pago se divide pela data. Daqui para a frente soma e
      // subtrai no Saldo, como previsão do caixa. Com data passada, é atraso:
      // fica fora do Saldo e vai para a coluna Em atraso.
      const naoPagos = filtered
        .filter(r => r.status !== TransactionStatus.PAID)
        .map(r => ({ d: dataDoLancamento(r).slice(0, 10), v: r.amount || 0 }))
        .filter(m => m.d)
        .sort((a, b) => a.d.localeCompare(b.d));
      const acumular = (lista: { d: string; v: number }[]) => {
        let soma = 0;
        return lista.map(m => ({ d: m.d, s: (soma += m.v) }));
      };
      const futuros = acumular(naoPagos.filter(m => m.d >= hojeISO));
      const atrasados = acumular(naoPagos.filter(m => m.d < hojeISO));
      const somaAte = (lista: { d: string; s: number }[], dia: string) => {
        let lo = 0, hi = lista.length - 1, achado = 0;
        while (lo <= hi) {
          const meio = (lo + hi) >> 1;
          if (lista[meio].d <= dia) { achado = lista[meio].s; lo = meio + 1; } else hi = meio - 1;
        }
        return achado;
      };
      const saldoAte = (dia: string) => saldoRealizadoAte(dia) + somaAte(futuros, dia);
      const atrasoAte = (dia: string) => somaAte(atrasados, dia);
      const fimPeriodo = reconRange.to || (naoPagos.length ? naoPagos[naoPagos.length - 1].d : hojeISO);
      const saldoRealizadoFinal = saldoAte(fimPeriodo > hojeISO ? fimPeriodo : hojeISO);
      const atrasoFinal = atrasoAte(fimPeriodo);
      const colunas = 9 + (mostrarPrevisto ? 1 : 0);

      const allSelected = filtered.length > 0 && selectedRecordIds.size === filtered.length;

      /**
       * Ordenada por data, a lista anda dia a dia: cabeçalho com o saldo do fim
       * do dia e, dentro dele, entradas, saídas e as taxas do Asaas numa linha
       * só (regras em lib/listaDoDia). Por outra coluna, segue a ordem pedida.
       */
      const porDia = sortConfig.key === 'dueDate';
      const displayRows = montarLista(filtered, {
        porDia,
        agruparReceitas: groupIncomeByProduct,
        nomeProduto: (id) => products.find(pr => pr.id === id)?.name || 'Produto',
      });

      /** Uma linha de lançamento (e o detalhe dela, se aberto). */
      const renderRow = (r: FinancialRecord, idx: number, inGroup = false) => {
                              const sobDia = porDia;
                              const realValue = r.amount; const isPositiveFlow = realValue >= 0; const isSelected = selectedRecordIds.has(r.id);
                              const saldo = runningBalance.get(r.id) ?? 0;
                              const fmt = (v: number) => Math.abs(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                              const parte = suppliers?.find(sp => sp.id === r.supplier_id)?.name || companies.find(c => c.id === r.companyId)?.name || '';
                              const categoria = chartOfAccounts.find(c => c.id === r.rubricId)?.rubricName || (r.revenueTypeId ? revenueTypes.find(rt => rt.id === r.revenueTypeId)?.name : r.category) || '';

                              const isExpanded = expandedRecordId === r.id;
                              const rubricasDoLancamento = r.split_rubrics?.length
                                ? r.split_rubrics
                                : (r.rubricId ? [{ rubric_id: r.rubricId, description: undefined, amount: r.amount }] : []);
                              return (
                              <React.Fragment key={r.id}>
                              <tr onClick={() => setExpandedRecordId(isExpanded ? null : r.id)}
                                  className={`group cursor-pointer [&>td]:border-b [&>td]:border-r [&>td]:border-gray-200 [&>td]:px-2.5 [&>td]:py-1.5 [&>td]:whitespace-nowrap ${isSelected ? 'bg-blue-50' : isExpanded ? 'bg-mcsystem-50/60' : inGroup ? 'bg-mcsystem-50/40 hover:bg-yellow-50/60' : idx % 2 ? 'bg-gray-50/60 hover:bg-yellow-50/60' : 'bg-white hover:bg-yellow-50/60'}`}>
                                  <td className="text-center" onClick={e => e.stopPropagation()}><div onClick={() => handleSelectOne(r.id)} className="cursor-pointer text-gray-300 hover:text-mcsystem-500 inline-flex">{isSelected ? <CheckSquare size={15} className="text-mcsystem-500" /> : <Square size={15} />}</div></td>
                                  <td className="tabular-nums">{sobDia ? '' : new Date(dataDoLancamento(r)).toLocaleDateString('pt-BR', {timeZone: 'UTC'})}</td>
                                  <td className="overflow-hidden"><div className={`truncate text-gray-900 ${inGroup ? 'pl-4' : ''}`} title={r.description}>{r.description}</div></td>
                                  <td className="max-w-[200px]"><div className="truncate text-gray-600" title={parte}>{parte || <span className="text-gray-300">—</span>}</div></td>
                                  <td className="max-w-[170px]"><div className="truncate text-gray-600" title={categoria}>{categoria}{(r.split_rubrics?.length || 0) > 1 && (<span className="ml-1 text-[11px] font-bold text-mcsystem-700" title={r.split_rubrics!.map(sp => `${chartOfAccounts.find(c => c.id === sp.rubric_id)?.rubricName || 'Rubrica'}: ${sp.description || ''} ${sp.amount}`).join('\n')}>+{r.split_rubrics!.length - 1}</span>)}</div></td>
                                  <td onClick={e => e.stopPropagation()}><div className="relative inline-flex items-center"><span className={`absolute left-1.5 h-2 w-2 rounded-full pointer-events-none ${r.status === TransactionStatus.PAID ? 'bg-green-500' : r.status === TransactionStatus.OVERDUE ? 'bg-red-500' : 'bg-yellow-400'}`} /><select value={r.status} onChange={(e) => handleStatusChange(r.id, e.target.value as TransactionStatus)} className="appearance-none bg-transparent pl-5 pr-5 py-0.5 rounded text-[13px] cursor-pointer outline-none hover:bg-gray-100 focus:ring-1 focus:ring-mcsystem-500"><option value={TransactionStatus.PENDING}>Pendente</option><option value={TransactionStatus.PAID}>Pago</option><option value={TransactionStatus.OVERDUE}>Atrasado</option></select><ChevronDown size={11} className="absolute right-1 pointer-events-none text-gray-400" /></div></td>
                                  {/* Saída mantém o sinal: sem ele, entrada e saída ficariam idênticas fora a cor. */}
                                  <td className={`text-right tabular-nums font-semibold ${isPositiveFlow ? 'text-green-700' : 'text-red-600'}`}>{isPositiveFlow ? '' : '−'}{fmt(realValue)}</td>
                                  {sobDia ? <td /> : (() => { const real = saldoAte(dataDoLancamento(r).slice(0, 10)); return (
                                  <td className={`text-right tabular-nums font-medium ${real < 0 ? 'text-red-600' : 'text-gray-800'}`}>{real < 0 ? '−' : ''}{fmt(real)}</td>); })()}
                                  {mostrarPrevisto && (sobDia ? <td /> : (() => { const atr = atrasoAte(dataDoLancamento(r).slice(0, 10)); return <td className={`text-right tabular-nums ${atr < 0 ? 'text-red-500' : atr > 0 ? 'text-amber-600' : 'text-gray-300'}`}>{atr ? `${atr < 0 ? '−' : ''}${fmt(atr)}` : '—'}</td>; })())}
                                  <td className="text-center" onClick={e => e.stopPropagation()}><div className="flex justify-center items-center gap-0.5">{r.amount < 0 && r.status !== TransactionStatus.PAID && !r.asaas_bill_id && !r.asaas_transfer_id && isAsaasEnabled(currentUser?.tenant_id) && (<button type="button" onClick={() => setBillTarget(r)} title="Pagar pelo Asaas (boleto, PIX ou TED)" className="p-1 text-green-600 hover:bg-green-50 rounded"><Barcode size={14}/></button>)}{r.asaas_bill_id && (<span title="Boleto enviado ao Asaas" className="p-1 text-blue-600"><Barcode size={14}/></span>)}<button onClick={(e) => handleEditTransaction(e, r)} title="Editar" className="p-1 text-gray-400 hover:text-mcsystem-600 hover:bg-mcsystem-50 rounded"><Pencil size={14}/></button><button type="button" onClick={(e) => handleDeleteTransaction(e, r.id)} title="Excluir" className="p-1 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded"><Trash2 size={14} className="pointer-events-none" /></button></div></td>
                              </tr>

                              {isExpanded && (
                                <tr>
                                  <td colSpan={colunas} className="bg-mcsystem-50/30 border-b border-mcsystem-100 px-6 py-4">
                                    <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 text-sm">
                                      <div className="space-y-1.5">
                                        <p className="text-[11px] font-bold uppercase tracking-wider text-gray-400">Lançamento</p>
                                        <p className="font-semibold text-gray-900">{r.description}</p>
                                        <p className="text-gray-500">{new Date(dataDoLancamento(r)).toLocaleDateString('pt-BR', { timeZone: 'UTC' })}
                                          {r.paymentDate && ` · pago em ${new Date(r.paymentDate).toLocaleDateString('pt-BR', { timeZone: 'UTC' })}`}
                                        </p>
                                        <p className={`text-lg font-bold tabular-nums ${r.amount >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                                          {r.amount < 0 ? '− ' : ''}R$ {Math.abs(r.amount).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                                        </p>
                                        {(companies.find(c => c.id === r.companyId) || suppliers?.find(sp => sp.id === r.supplier_id)) && (
                                          <p className="text-gray-500 flex items-center gap-1.5">
                                            <Building size={12} />
                                            {suppliers?.find(sp => sp.id === r.supplier_id)?.name || companies.find(c => c.id === r.companyId)?.name}
                                            <span className="text-gray-400">{r.supplier_id ? '· fornecedor' : '· cliente'}</span>
                                          </p>
                                        )}
                                        {banks.find(b => b.id === r.bankId) && (
                                          <p className="text-gray-500 flex items-center gap-1.5"><Landmark size={12} /> {banks.find(b => b.id === r.bankId)?.name}</p>
                                        )}
                                      </div>

                                      <div className="space-y-1.5">
                                        <p className="text-[11px] font-bold uppercase tracking-wider text-gray-400">
                                          {rubricasDoLancamento.length > 1 ? `Rateio em ${rubricasDoLancamento.length} rubricas` : 'Rubrica'}
                                        </p>
                                        {rubricasDoLancamento.length === 0 && <p className="text-gray-400">Sem rubrica definida.</p>}
                                        <ul className="space-y-1">
                                          {rubricasDoLancamento.map((sp, k) => (
                                            <li key={k} className="flex items-baseline gap-2">
                                              <span className="text-gray-700">{chartOfAccounts.find(c => c.id === sp.rubric_id)?.rubricName || r.category}</span>
                                              {sp.description && <span className="text-gray-400 text-xs truncate">{sp.description}</span>}
                                              <span className="ml-auto tabular-nums text-gray-600 whitespace-nowrap">
                                                R$ {Math.abs(Number(sp.amount) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                                              </span>
                                            </li>
                                          ))}
                                        </ul>
                                      </div>

                                      <div className="space-y-2">
                                        <p className="text-[11px] font-bold uppercase tracking-wider text-gray-400">Pagamento</p>
                                        {r.payment_account?.type ? (
                                          <p className="text-gray-600">
                                            {r.payment_account.type === 'PIX' ? `PIX · ${r.payment_account.pixKey || 'sem chave'}`
                                              : r.payment_account.type === 'BOLETO' ? `Boleto · ${r.payment_account.barcode ? 'código informado' : 'código pendente'}`
                                                : `Conta · ${r.payment_account.bank || ''} ${r.payment_account.agency || ''} ${r.payment_account.account || ''}`}
                                          </p>
                                        ) : <p className="text-gray-400">Não informado.</p>}
                                        {r.asaas_bill_id && <p className="text-blue-700 text-xs">Boleto enviado ao Asaas</p>}
                                        {r.asaas_transfer_id && <p className="text-blue-700 text-xs">Pagamento enviado ao Asaas</p>}
                                        {r.seriesId && <p className="text-gray-400 text-xs">Faz parte de um parcelamento</p>}
                                        <div className="flex gap-2 pt-1">
                                          <button onClick={(e) => { e.stopPropagation(); handleEditTransaction(e, r); }}
                                            className="px-3 py-1.5 bg-mcsystem-900 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5">
                                            <Pencil size={12} /> Editar
                                          </button>
                                          {/* Só lançamento ainda solto do Asaas: o ligado a PIX, cobrança ou extrato
                                              precisa ser desconciliado antes. */}
                                          {podeReceberMovimento(r) ? (
                                            <button onClick={(e) => { e.stopPropagation(); setCompensacao({ lancamento: r }); }}
                                              title="Parte do valor foi acertada com outra coisa (ex.: recebimentos que alguém recebeu por fora)"
                                              className="px-3 py-1.5 border border-mcsystem-300 text-mcsystem-700 rounded-lg text-xs font-semibold hover:bg-mcsystem-50">
                                              Compensar
                                            </button>
                                          ) : null}
                                          <button onClick={(e) => { e.stopPropagation(); setExpandedRecordId(null); }}
                                            className="px-3 py-1.5 border border-gray-200 rounded-lg text-xs text-gray-600 hover:bg-white">
                                            Fechar
                                          </button>
                                        </div>
                                      </div>
                                    </div>
                                  </td>
                                </tr>
                              )}
                              </React.Fragment>
      );
      };

      return (
          <div className="space-y-4 animate-in fade-in">
              {/* Evolução do caixa — contexto de saldo acima dos lançamentos */}
              <div className="bg-white rounded-lg border border-gray-100 shadow-sm overflow-hidden">
                  <button
                    onClick={() => setShowCashEvolution(v => !v)}
                    className="w-full px-4 py-3 flex items-center justify-between hover:bg-gray-50 transition-colors"
                  >
                      <div className="flex items-center gap-2">
                          <Landmark size={17} className="text-mcsystem-500" />
                          <span className="font-bold text-gray-800 text-sm">Evolução do caixa</span>
                          <span className="text-xs text-gray-400">saldo por conta ao longo do tempo</span>
                      </div>
                      <ChevronDown size={16} className={`text-gray-400 transition-transform ${showCashEvolution ? 'rotate-180' : ''}`} />
                  </button>
                  {showCashEvolution && (
                      <div className="px-4 pb-4 pt-1 border-t border-gray-100 animate-in fade-in">
                          <CashEvolutionByBank records={records} banks={banks} />
                      </div>
                  )}
              </div>

              <div className="flex flex-col md:flex-row justify-between gap-4 bg-white p-4 rounded-lg border border-gray-100 shadow-sm transition-all">{selectedRecordIds.size > 0 ? (<div className="flex items-center justify-between w-full animate-in slide-in-from-top-2"><div className="flex items-center space-x-4"><div className="bg-mcsystem-500 text-white px-3 py-1.5 rounded-md text-sm font-bold flex items-center shadow-sm"><CheckSquare size={16} className="mr-2"/> {selectedRecordIds.size} Selecionados</div><button onClick={() => setSelectedRecordIds(new Set())} className="text-gray-500 hover:text-gray-700 text-sm flex items-center"><X size={14} className="mr-1"/> Cancelar</button></div><div className="flex items-center space-x-2"><button onClick={() => handleBulkStatusChange(TransactionStatus.PAID)} className="bg-green-100 text-green-700 hover:bg-green-200 px-3 py-1.5 rounded text-xs font-bold transition-colors flex items-center"><CheckCircle2 size={14} className="mr-1"/> Marcar Pago</button><button onClick={() => handleBulkStatusChange(TransactionStatus.PENDING)} className="bg-yellow-100 text-yellow-700 hover:bg-yellow-200 px-3 py-1.5 rounded text-xs font-bold transition-colors flex items-center"><Clock size={14} className="mr-1"/> Marcar Pendente</button><div className="h-4 w-px bg-gray-300 mx-2"></div><button onClick={handleBulkDuplicate} className="text-blue-600 hover:bg-blue-50 px-3 py-1.5 rounded text-xs font-bold transition-colors flex items-center"><Copy size={14} className="mr-1"/> Duplicar</button><button onClick={handleBulkDelete} className="text-red-600 hover:bg-red-50 px-3 py-1.5 rounded text-xs font-bold transition-colors flex items-center"><Trash2 size={14} className="mr-1"/> Excluir</button></div></div>) : (
<div className="w-full space-y-3">
  {/* Linha 1: período, busca, Asaas e as duas ações. */}
  <div className="flex flex-wrap items-center gap-3">
    <DateRangeFilter value={reconRange} onChange={setReconRange} />
    <div className="relative flex-1 min-w-[220px]"><Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={18} /><input type="text" placeholder="Buscar lançamentos..." className="w-full pl-10 pr-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-mcsystem-500" value={reconSearch} onChange={e => setReconSearch(e.target.value)} /></div>
    {asaasAtivo && (() => {
      const lidoEm = contaAsaas(banks)?.asaas_balance_at;
      const aConciliar = pendingValidationRecords.length;
      return (
        <>
          <button onClick={buscarAsaas} disabled={buscandoAsaas}
            title={erroBuscaAsaas || 'O extrato do Asaas entra sozinho a cada 5 minutos. Clique para buscar agora.'}
            className={`px-3 py-2 rounded-lg text-sm border flex items-center gap-2 whitespace-nowrap ${erroBuscaAsaas ? 'border-red-200 text-red-600 bg-red-50' : 'border-gray-200 text-gray-500 bg-white hover:bg-gray-50'}`}>
            <RefreshCw size={14} className={buscandoAsaas ? 'animate-spin' : ''} />
            {buscandoAsaas ? 'Buscando no Asaas…' : erroBuscaAsaas ? 'Asaas: erro ao buscar' : `Asaas ${haQuanto(lidoEm)}`}
          </button>
          <button onClick={() => setConciliacaoAberta(true)}
            title="Movimentos do Asaas que o sistema não ligou sozinho a um lançamento"
            className={`px-3 py-2 rounded-lg text-sm font-semibold border flex items-center gap-2 whitespace-nowrap transition-colors ${aConciliar > 0 ? 'bg-yellow-50 border-yellow-300 text-yellow-800 hover:bg-yellow-100' : 'bg-white border-gray-200 text-gray-500 hover:bg-gray-50'}`}>
            <ArrowRightLeft size={15} /> Conciliar
            {aConciliar > 0 && <span className="text-[11px] font-bold px-1.5 rounded-full bg-yellow-400 text-yellow-950">{aConciliar}</span>}
          </button>
        </>
      );
    })()}
    <button onClick={() => { resetTransactionForm(); setIsModalOpen(true); }} className="bg-mcsystem-500 hover:bg-mcsystem-400 text-white px-4 py-2 rounded-lg font-bold flex items-center shadow-sm whitespace-nowrap"><Plus size={18} className="mr-2" /> Novo Lançamento</button>
  </div>
  {/* Linha 2: filtros e modo de exibição, menores. */}
  <div className="flex flex-wrap items-center gap-2 text-sm">
    <select className="border border-gray-200 rounded-lg px-2.5 py-1.5 text-sm bg-white text-gray-600" value={reconFilterType} onChange={e => setReconFilterType(e.target.value as any)}><option value="ALL">Entradas e saídas</option><option value={TransactionType.INCOME}>Só entradas</option><option value={TransactionType.EXPENSE}>Só saídas</option></select>
    <select className="border border-gray-200 rounded-lg px-2.5 py-1.5 text-sm bg-white text-gray-600" value={reconFilterStatus} onChange={e => setReconFilterStatus(e.target.value as any)}><option value="ALL">Todos os status</option><option value={TransactionStatus.PAID}>Pagos</option><option value={TransactionStatus.PENDING}>Pendentes</option><option value={TransactionStatus.OVERDUE}>Atrasados</option></select>
    {banks.length > 1 && <select className="border border-gray-200 rounded-lg px-2.5 py-1.5 text-sm bg-white text-gray-600" value={reconFilterBank} onChange={e => setReconFilterBank(e.target.value as any)}><option value="ALL">Todas as contas</option>{banks.map(b => (<option key={b.id} value={b.id}>{b.name}</option>))}</select>}
    <span className="mx-1 h-5 w-px bg-gray-200" />
    <button onClick={toggleGroupIncome} title="Junta numa linha só as receitas do mesmo produto no mesmo dia; clique na linha para abrir" className={`px-2.5 py-1.5 rounded-lg border flex items-center gap-1.5 whitespace-nowrap transition-colors ${groupIncomeByProduct ? 'bg-mcsystem-50 border-mcsystem-300 text-mcsystem-700' : 'bg-white border-gray-200 text-gray-500 hover:bg-gray-50'}`}><Package size={14} /> Agrupar receitas por produto</button>
    <button onClick={toggleMostrarPrevisto} title={mostrarPrevisto ? 'Ocultar a coluna Em atraso' : 'Mostrar a coluna Em atraso (vencidos e não pagos)'} className={`px-2.5 py-1.5 rounded-lg border flex items-center gap-1.5 whitespace-nowrap transition-colors ${mostrarPrevisto ? 'bg-mcsystem-50 border-mcsystem-300 text-mcsystem-700' : 'bg-white border-gray-200 text-gray-500 hover:bg-gray-50'}`}>{mostrarPrevisto ? <Eye size={14} /> : <EyeOff size={14} />} Coluna Em atraso</button>
  </div>
</div>
)}</div>
              {/* Tabela no jeito de planilha: grade, uma linha por lançamento, cabeçalho
                  fixo ao rolar e totais no rodapé. O clique na linha abre o detalhe. */}
              <div className="bg-white rounded-lg border border-gray-300 shadow-sm overflow-auto max-h-[72vh]">
                  {/* Larguras fixas: sem elas o navegador encolhia a Descrição até
                      sobrar uma letra, enquanto Cliente e Categoria ficavam largas.
                      A Descrição fica com todo o espaço que sobra. */}
                  <table className="w-full table-fixed text-left text-[13px] text-gray-700 min-w-[1100px] border-collapse">
                      <colgroup>
                        <col style={{ width: 36 }} />
                        <col style={{ width: 92 }} />
                        <col />
                        <col style={{ width: 170 }} />
                        <col style={{ width: 140 }} />
                        <col style={{ width: 106 }} />
                        <col style={{ width: 108 }} />
                        <col style={{ width: 112 }} />
                        {mostrarPrevisto && <col style={{ width: 112 }} />}
                        <col style={{ width: 84 }} />
                      </colgroup>
                      <thead className="sticky top-0 z-10 bg-gray-100 text-gray-600 text-[12px] font-semibold">
                          <tr className="[&>th]:border-b [&>th]:border-r [&>th]:border-gray-300 [&>th]:px-2.5 [&>th]:py-2 [&>th]:whitespace-nowrap">
                            <th className="w-9 text-center"><div onClick={() => handleSelectAll(filtered)} className="cursor-pointer text-gray-400 hover:text-mcsystem-500 inline-flex">{allSelected ? <CheckSquare size={15} className="text-mcsystem-500" /> : <Square size={15} />}</div></th>
                            {([
                              ['dueDate', 'Data', 'w-[104px]'],
                              ['description', 'Descrição', ''],
                              ['company', 'Cliente / Fornecedor', 'w-[200px]'],
                              ['category', 'Categoria', 'w-[170px]'],
                              ['status', 'Status', 'w-[112px]'],
                              ['amount', 'Valor (R$)', 'w-[120px] text-right'],
                            ] as const).map(([key, label, cls]) => (
                              <th key={key} className={`${cls} ${key === 'company' ? '' : 'cursor-pointer hover:bg-gray-200'} group`}
                                onClick={key === 'company' ? undefined : () => requestSort(key)}>
                                <div className={`flex items-center gap-1 ${cls.includes('text-right') ? 'justify-end' : ''}`}>
                                  {label}
                                  {key !== 'company' && (sortConfig.key === key
                                    ? (sortConfig.direction === 'ascending' ? <ArrowUp size={11} className="text-mcsystem-500"/> : <ArrowDown size={11} className="text-mcsystem-500"/>)
                                    : <ArrowUpDown size={11} className="text-gray-400 opacity-0 group-hover:opacity-100"/>)}
                                </div>
                              </th>
                            ))}
                            <th className="w-[120px] text-right" title="Saldo da conta (Asaas, se nenhum banco estiver escolhido): até hoje, o que já caiu nela; daqui para a frente, soma e subtrai o que está para entrar e sair. Atrasados não entram.">Saldo (R$)</th>
                            {mostrarPrevisto && <th className="w-[120px] text-right text-gray-500" title="Soma do que venceu e não foi pago (atrasados e pendentes com data passada) até aquele dia. Fica fora do Saldo.">Em atraso</th>}
                            <th className="w-[96px] text-center">Ações</th>
                          </tr>
                      </thead>
                      <tbody>
                          {displayRows.map((item, gi) => {
                              if (item.kind === 'row') return renderRow(item.r, gi);
                              if (item.kind === 'dia') {
                                const doDia = item.rows;
                                const entra = doDia.filter(r => r.amount >= 0).reduce((a, r) => a + r.amount, 0);
                                const sai = doDia.filter(r => r.amount < 0).reduce((a, r) => a + r.amount, 0);
                                const liquido = entra + sai;
                                const fmtD = (v: number) => Math.abs(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                                const real = saldoAte(item.dia);
                                const atr = atrasoAte(item.dia);
                                const rotulo = new Date(item.dia + 'T12:00:00Z').toLocaleDateString('pt-BR', { timeZone: 'UTC', weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
                                return (
                                  <tr key={'d:' + item.dia} className="bg-gray-100/90 text-[12px] [&>td]:border-b [&>td]:border-r [&>td]:border-gray-300 [&>td]:px-2.5 [&>td]:py-1.5 [&>td]:whitespace-nowrap">
                                    <td />
                                    <td colSpan={5} className="font-semibold text-gray-800 capitalize">
                                      {rotulo}
                                      <span className="ml-3 font-normal normal-case text-gray-500">
                                        {doDia.length} lançamento{doDia.length === 1 ? '' : 's'}
                                        {entra > 0 && <> · entrou <b className="text-green-700 tabular-nums">{fmtD(entra)}</b></>}
                                        {sai < 0 && <> · saiu <b className="text-red-600 tabular-nums">{fmtD(sai)}</b></>}
                                      </span>
                                    </td>
                                    <td className={`text-right tabular-nums font-semibold ${liquido < 0 ? 'text-red-600' : 'text-green-700'}`}>{liquido < 0 ? '−' : ''}{fmtD(liquido)}</td>
                                    <td className={`text-right tabular-nums font-bold ${real < 0 ? 'text-red-600' : 'text-gray-900'}`} title="Saldo no fim do dia">{real < 0 ? '−' : ''}{fmtD(real)}</td>
                                    {mostrarPrevisto && <td className={`text-right tabular-nums ${atr < 0 ? 'text-red-500' : atr > 0 ? 'text-amber-600' : 'text-gray-300'}`}>{atr ? `${atr < 0 ? '−' : ''}${fmtD(atr)}` : '—'}</td>}
                                    <td />
                                  </tr>
                                );
                              }
                              const g = item;
                              const aberto = openIncomeGroups.has(g.key);
                              const total = g.rows.reduce((a, r) => a + (r.amount || 0), 0);
                              const datas = g.rows.map(r => dataDoLancamento(r)).filter(Boolean).sort();
                              const dt = (d?: string) => d ? new Date(d).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : '';
                              const pagos = g.rows.filter(r => r.status === TransactionStatus.PAID).length;
                              const clientes = new Set(g.rows.map(r => r.companyId).filter(Boolean)).size;
                              const todosSel = g.rows.every(r => selectedRecordIds.has(r.id));
                              const todosPagos = pagos === g.rows.length;
                              const ultima = g.rows.reduce((a, r) => ((chronoPos.get(r.id) ?? -1) > (chronoPos.get(a.id) ?? -1) ? r : a), g.rows[0]);
                              const saldoGrupo = runningBalance.get(ultima.id) ?? 0;
                              const fmtG = (v: number) => Math.abs(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                              const alternar = () => setOpenIncomeGroups(prev => { const n = new Set(prev); n.has(g.key) ? n.delete(g.key) : n.add(g.key); return n; });
                              return (
                                <React.Fragment key={'g:' + g.key}>
                                  <tr onClick={alternar}
                                    className={`group cursor-pointer [&>td]:border-b [&>td]:border-r [&>td]:border-gray-200 [&>td]:px-2.5 [&>td]:py-1.5 [&>td]:whitespace-nowrap ${aberto ? 'bg-mcsystem-50/80' : gi % 2 ? 'bg-gray-50/60 hover:bg-yellow-50/60' : 'bg-white hover:bg-yellow-50/60'}`}>
                                    <td className="text-center" onClick={e => e.stopPropagation()}>
                                      <div onClick={() => setSelectedRecordIds(prev => { const n = new Set(prev); g.rows.forEach(r => todosSel ? n.delete(r.id) : n.add(r.id)); return n; })}
                                        className="cursor-pointer text-gray-300 hover:text-mcsystem-500 inline-flex" title="Selecionar os lançamentos deste grupo">
                                        {todosSel ? <CheckSquare size={15} className="text-mcsystem-500" /> : <Square size={15} />}
                                      </div>
                                    </td>
                                    <td className="tabular-nums">{porDia ? '' : dt(datas[0])}</td>
                                    <td className="overflow-hidden">
                                      <div className="flex items-center gap-2 min-w-0">
                                        <span className="flex-shrink-0 inline-flex items-center justify-center min-w-[22px] h-5 px-1.5 rounded-full bg-mcsystem-100 text-mcsystem-700 text-[11px] font-bold tabular-nums">{g.rows.length}</span>
                                        <span className={`font-semibold text-gray-900 ${g.tarifa ? 'flex-shrink-0' : 'truncate'}`} title={g.nome}>{g.nome}</span>
                                        {g.tarifa && (
                                          <span className="text-gray-500 truncate" title={resumoTarifas(g.rows).map(t => `${t.tipo}: ${t.n} (${fmtG(t.total)})`).join('\n')}>
                                            {resumoTarifas(g.rows).map(t => `${t.tipo} ${t.n}`).join(' · ')}
                                          </span>
                                        )}
                                      </div>
                                    </td>
                                    <td className="overflow-hidden"><div className="truncate text-gray-600">{g.tarifa ? 'Asaas' : `${clientes} cliente${clientes === 1 ? '' : 's'}`}</div></td>
                                    <td className="overflow-hidden"><div className="truncate text-gray-600">{(() => {
                                      const cats = new Set(g.rows.map(r => chartOfAccounts.find(c => c.id === r.rubricId)?.rubricName || r.category || ''));
                                      return cats.size === 1 ? [...cats][0] : `${cats.size} categorias`;
                                    })()}</div></td>
                                    <td>
                                      <span className="inline-flex items-center gap-1.5 text-[13px]">
                                        <span className={`h-2 w-2 rounded-full ${todosPagos ? 'bg-green-500' : 'bg-yellow-400'}`} />
                                        {todosPagos ? 'Pagas' : `${pagos} de ${g.rows.length} pagas`}
                                      </span>
                                    </td>
                                    <td className={`text-right tabular-nums font-semibold ${total < 0 ? 'text-red-600' : 'text-green-700'}`}>{total < 0 ? '−' : ''}{fmtG(total)}</td>
                                    {porDia ? <td /> : (() => { const real = saldoAte(datas[datas.length - 1] || ''); return (
                                    <td className={`text-right tabular-nums font-medium ${real < 0 ? 'text-red-600' : 'text-gray-800'}`}>{real < 0 ? '−' : ''}{fmtG(real)}</td>); })()}
                                    {mostrarPrevisto && (porDia ? <td /> : (() => { const atr = atrasoAte(datas[datas.length - 1] || ''); return <td className={`text-right tabular-nums ${atr < 0 ? 'text-red-500' : atr > 0 ? 'text-amber-600' : 'text-gray-300'}`}>{atr ? `${atr < 0 ? '−' : ''}${fmtG(atr)}` : '—'}</td>; })())}
                                    <td className="text-center" onClick={e => e.stopPropagation()}>
                                      <button type="button" onClick={alternar} aria-label={aberto ? 'Fechar grupo' : 'Abrir grupo'} title={aberto ? 'Fechar' : g.tarifa ? 'Ver as taxas' : 'Ver as receitas'}
                                        className="p-1 rounded text-gray-500 hover:text-mcsystem-700 hover:bg-mcsystem-50">
                                        <ChevronDown size={16} className={`transition-transform ${aberto ? 'rotate-180' : ''}`} />
                                      </button>
                                    </td>
                                  </tr>
                                  {aberto && g.rows.map((r, j) => renderRow(r, j, true))}
                                </React.Fragment>
                              );
                          })}
                          {filtered.length === 0 && <tr><td colSpan={colunas} className="p-8 text-center text-gray-400">Nenhum lançamento encontrado com os filtros atuais.</td></tr>}
                      </tbody>
                      {filtered.length > 0 && (() => {
                        const entradas = filtered.filter(r => r.amount >= 0).reduce((a, r) => a + r.amount, 0);
                        const saidas = filtered.filter(r => r.amount < 0).reduce((a, r) => a + r.amount, 0);
                        const f = (v: number) => Math.abs(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                        return (
                          <tfoot className="sticky bottom-0 bg-gray-100 font-semibold text-[13px]">
                            <tr className="[&>td]:border-t-2 [&>td]:border-r [&>td]:border-gray-300 [&>td]:px-2.5 [&>td]:py-2 [&>td]:whitespace-nowrap">
                              <td colSpan={6} className="text-gray-600">
                                {filtered.length} lançamento(s)
                                <span className="ml-4 font-normal text-gray-500">Entradas <b className="text-green-700 tabular-nums">{f(entradas)}</b></span>
                                <span className="ml-4 font-normal text-gray-500">Saídas <b className="text-red-600 tabular-nums">−{f(saidas)}</b></span>
                              </td>
                              <td className={`text-right tabular-nums ${totalPeriodo < 0 ? 'text-red-600' : 'text-green-700'}`}>{totalPeriodo < 0 ? '−' : ''}{f(totalPeriodo)}</td>
                              <td className={`text-right tabular-nums ${saldoRealizadoFinal < 0 ? 'text-red-600' : 'text-gray-800'}`}>{saldoRealizadoFinal < 0 ? '−' : ''}{f(saldoRealizadoFinal)}</td>
                              {mostrarPrevisto && <td className={`text-right tabular-nums ${atrasoFinal < 0 ? 'text-red-500' : atrasoFinal > 0 ? 'text-amber-600' : 'text-gray-400'}`}>{atrasoFinal < 0 ? '−' : ''}{f(atrasoFinal)}</td>}
                              <td></td>
                            </tr>
                          </tfoot>
                        );
                      })()}
                  </table>
              </div>
          </div>
      );
  };

  const renderHierarchicalReport = () => {
      const { hierarchy, primaryKeys, compareKeys, netResult, prevNetResult } = buildHierarchy();
      const calculateRowTotal = (values: Record<string, number>, keys: string[]) => keys.reduce((acc, m) => acc + (values[m] || 0), 0);
      /** "out/2026" para uma coluna, "set/2026 a dez/2026" para a coluna TOTAL. */
      const rotuloPeriodo = (keys: string[]) => {
        if (keys.length === 1) return `${monthNames[Number(keys[0].split('-')[1]) - 1].toLowerCase()}/${keys[0].split('-')[0]}`;
        const ordenadas = [...keys].sort();
        const nome = (k: string) => `${monthNames[Number(k.split('-')[1]) - 1].toLowerCase()}/${k.split('-')[0]}`;
        return `${nome(ordenadas[0])} a ${nome(ordenadas[ordenadas.length - 1])}`;
      };
      /** Props de uma célula clicável — o mesmo comportamento em todo nível. */
      const celulaDetalhe = (node: any, keys: string[]) => ({
        onClick: () => handleCellClick(node, keys, rotuloPeriodo(keys)),
        title: 'Ver os lançamentos deste valor',
        className: 'cursor-pointer',
      });
      const netTotal = primaryKeys.reduce((acc, m) => acc + (netResult[m] || 0), 0);
      const prevNetTotal = isCompareEnabled ? compareKeys.reduce((acc, m) => acc + (prevNetResult[m] || 0), 0) : 0;

      const renderCellWithComparison = (curr: number | undefined, prev: number | undefined, isExpense: boolean) => {
          const safeCurr = curr ?? 0;
          const safePrev = prev ?? 0;
          const valueClass = safeCurr < 0 ? 'text-red-600' : (safeCurr > 0 ? 'text-green-600' : 'text-gray-800'); 
          const displayValue = safeCurr !== 0 ? safeCurr.toLocaleString('pt-BR', {minimumFractionDigits: 0, maximumFractionDigits: 0}) : '-';

          if (!isCompareEnabled || safeCurr === 0) {
              return <span className={valueClass}>{displayValue}</span>;
          }

          const delta = safeCurr - safePrev;
          const percent = safePrev !== 0 ? (delta / Math.abs(safePrev)) * 100 : 0;
          let compareColorClass = 'text-gray-400';
          let Icon = Minus;
          if (delta > 0) { Icon = ArrowUpRight; compareColorClass = 'text-green-500'; } 
          else if (delta < 0) { Icon = ArrowDownRight; compareColorClass = 'text-red-500'; }

          return (
              <div className="flex flex-col items-end">
                  <span className={valueClass}>{displayValue}</span>
                  <div className={`text-[9px] flex items-center mt-0.5 font-medium ${compareColorClass} opacity-90`}>
                      <Icon size={8} className="mr-0.5" />
                      {Math.abs(percent).toFixed(0)}%
                      <span className="text-gray-400 ml-1 font-normal">({safePrev.toLocaleString('pt-BR', { notation: "compact" })})</span>
                  </div>
              </div>
          );
      };

      if (reportViewMode === 'SUMMARY') {
          return (
              <div className="bg-white rounded-lg shadow-sm border border-gray-100 max-w-4xl mx-auto p-8 animate-in fade-in">
                  <div className="flex justify-between items-center mb-6"><h3 className="text-xl font-bold text-gray-800">DRE Gerencial ({primaryPeriod.year})</h3><button onClick={() => setReportViewMode('DETAILED')} className="text-sm text-mcsystem-500 hover:underline flex items-center"><List size={14} className="mr-1"/> Ver Detalhado (Matriz)</button></div>
                  <div className="space-y-1">{hierarchy.map(cls => { const ytdTotal = calculateRowTotal(cls.values, primaryKeys); const isPositive = ytdTotal >= 0; return (<div key={cls.code} className="flex justify-between py-3 border-b border-gray-50 last:border-0 hover:bg-gray-50"><span className="font-semibold text-gray-700">{cls.name}</span><span className={`font-bold ${isPositive ? 'text-green-600' : 'text-red-500'}`}>R$ {ytdTotal.toLocaleString('pt-BR')}</span></div>); })}<div className="pt-4 mt-4 border-t border-gray-200"><div className="flex justify-between items-center bg-gray-50 p-4 rounded-lg"><span className="text-lg font-bold text-gray-900 uppercase">Resultado Acumulado</span><span className={`text-xl font-bold ${netTotal >= 0 ? 'text-green-700' : 'text-red-700'}`}>R$ {netTotal.toLocaleString('pt-BR')}</span></div></div></div>
              </div>
          );
      }

      const filterNodes = (nodes: any[]): any[] => { if (!hideEmptyRows) return nodes; return nodes.map(node => { if (node.children && node.children.length > 0) { const filteredChildren = filterNodes(node.children); const totalVal = primaryKeys.reduce((acc, m) => acc + Math.abs(node.values[m] || 0), 0); if (filteredChildren.length > 0 || totalVal > 0.01) { return { ...node, children: filteredChildren }; } return null; } else { const totalVal = primaryKeys.reduce((acc, m) => acc + Math.abs(node.values[m] || 0), 0); return totalVal > 0.01 ? node : null; } }).filter(Boolean); };
      const displayedHierarchy = filterNodes(hierarchy); const bottomLineLabel = 'RESULTADO LÍQUIDO';
      /** A linha de resultado não vem da hierarquia — vira um nó só para o detalhe. */
      const linhaResultado = { code: 'NET', name: bottomLineLabel, type: 'ROOT', values: netResult };

      const handleExportExcel = () => {
        const rows: any[][] = [];
        const header = ['Item', ...primaryKeys.map(k => `${monthNames[parseInt(k.split('-')[1]) - 1]} ${k.split('-')[0]}`), 'TOTAL'];
        rows.push(header);
        const addNode = (node: any, indent: number) => {
          const total = primaryKeys.reduce((acc, k) => acc + (node.values[k] || 0), 0);
          const row = [' '.repeat(indent * 2) + node.name, ...primaryKeys.map(k => node.values[k] || 0), total];
          rows.push(row);
          if (node.children) node.children.forEach((c: any) => addNode(c, indent + 1));
        };
        displayedHierarchy.forEach((cls: any) => addNode(cls, 0));
        const netRow = [bottomLineLabel, ...primaryKeys.map(k => netResult[k] || 0), primaryKeys.reduce((acc, k) => acc + (netResult[k] || 0), 0)];
        rows.push(netRow);
        const ws = XLSX.utils.aoa_to_sheet(rows);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'DRE');
        XLSX.writeFile(wb, `DRE_${primaryPeriod.year}.xlsx`);
      };

      return (
          <div className="space-y-4 animate-in fade-in">
              <div className="flex flex-col md:flex-row justify-between items-center gap-4"><h3 className="font-bold text-gray-800 text-lg">DRE Matriz</h3><div className="flex flex-wrap gap-2 items-center"><div className="relative" ref={periodMenuRef}><button onClick={() => setIsPeriodMenuOpen(!isPeriodMenuOpen)} className="px-3 py-2 text-sm border border-gray-200 bg-white rounded-lg font-medium flex items-center shadow-sm hover:bg-gray-50 text-gray-700"><Calendar size={16} className="mr-2 text-mcsystem-500" /> Configurar Período <ChevronDown size={14} className="ml-2 text-gray-400" /></button>{isPeriodMenuOpen && (<div className="absolute top-full right-0 mt-2 w-[400px] bg-white border border-gray-200 rounded-lg shadow-xl z-30 p-4 animate-in fade-in zoom-in-95"><div className="mb-4"><div className="flex justify-between items-center mb-2"><label className="text-xs font-bold text-gray-500 uppercase">Período Principal</label><select className="text-sm border border-gray-300 rounded px-2 py-1 bg-white focus:outline-none focus:ring-1 focus:ring-mcsystem-500" value={primaryPeriod.year} onChange={e => setPrimaryPeriod({...primaryPeriod, year: Number(e.target.value)})}>{availableYears.map(y => <option key={y} value={y}>{y}</option>)}</select></div><div className="grid grid-cols-6 gap-1 mb-2">{monthNames.map((m, i) => (<button key={i} onClick={() => toggleMonth(i + 1, false)} className={`text-[10px] font-bold py-1.5 rounded transition-colors ${primaryPeriod.months.includes(i + 1) ? 'bg-mcsystem-500 text-white' : 'bg-gray-100 text-gray-500 hover:bg-gray-200'}`}>{m}</button>))}</div><div className="flex justify-between text-xs text-mcsystem-600"><button onClick={() => selectAllMonths(false)} className="hover:underline">Selecionar Todos</button><button onClick={() => clearMonths(false)} className="text-red-500 hover:underline">Limpar</button></div></div><div className="h-px bg-gray-200 my-4"></div><div className="flex items-center justify-between mb-3"><label className="flex items-center cursor-pointer"><input type="checkbox" checked={isCompareEnabled} onChange={() => setIsCompareEnabled(!isCompareEnabled)} className="sr-only peer"/><div className="relative w-9 h-5 bg-gray-200 peer-focus:outline-none peer-focus:ring-2 peer-focus:ring-mcsystem-300 rounded-full peer peer-checked:after:translate-x-full rtl:peer-checked:after:-translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:start-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-mcsystem-500"></div><span className="ms-2 text-sm font-medium text-gray-700">Comparar com outro período</span></label></div>{isCompareEnabled && (<div className="bg-gray-50 p-3 rounded-lg border border-gray-100 animate-in slide-in-from-top-2"><div className="flex justify-between items-center mb-2"><label className="text-xs font-bold text-gray-500 uppercase">Período Comparativo</label><select className="text-sm border border-gray-300 rounded px-2 py-1 bg-white focus:outline-none" value={comparePeriod.year} onChange={e => setComparePeriod({...comparePeriod, year: Number(e.target.value)})}>{availableYears.map(y => <option key={y} value={y}>{y}</option>)}</select></div><div className="grid grid-cols-6 gap-1 mb-2">{monthNames.map((m, i) => (<button key={i} onClick={() => toggleMonth(i + 1, true)} className={`text-[10px] font-bold py-1.5 rounded transition-colors ${comparePeriod.months.includes(i + 1) ? 'bg-purple-500 text-white' : 'bg-white border border-gray-200 text-gray-400 hover:bg-gray-100'}`}>{m}</button>))}</div><div className="flex justify-between text-xs"><button onClick={copyPrimaryToCompare} className="text-purple-600 hover:underline flex items-center"><Copy size={10} className="mr-1"/> Copiar Principal</button><div className="space-x-2"><button onClick={() => selectAllMonths(true)} className="text-purple-600 hover:underline">Todos</button><button onClick={() => clearMonths(true)} className="text-red-500 hover:underline">Limpar</button></div></div></div>)}</div>)}</div><div className="h-6 w-px bg-gray-300 mx-2 hidden md:block"></div><button onClick={() => setHideEmptyRows(!hideEmptyRows)} className={`px-3 py-2 text-sm border rounded-lg font-medium flex items-center transition-colors ${!hideEmptyRows ? 'bg-blue-50 border-blue-200 text-blue-700' : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'}`}>{hideEmptyRows ? <Eye size={16} className="mr-2"/> : <EyeOff size={16} className="mr-2"/>}{hideEmptyRows ? 'Mostrar Vazios' : 'Ocultar Vazios'}</button><button onClick={() => setReportViewMode('SUMMARY')} className="px-4 py-2 text-sm bg-white border border-gray-200 rounded-lg hover:bg-gray-50 text-gray-600 font-medium">Voltar</button><button onClick={handleExportExcel} className="px-4 py-2 text-sm bg-mcsystem-500 text-white rounded-lg flex items-center font-medium shadow-sm hover:bg-mcsystem-400"><Download size={14} className="mr-2"/> Excel</button></div></div>
              <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-x-auto">
                  <table className="w-full text-xs text-gray-600 whitespace-nowrap table-fixed min-w-[1400px]">
                      <thead className="bg-gray-100 text-gray-600 font-bold uppercase tracking-wider text-[10px]">
                          <tr><th className="p-3 text-left w-64 border-b border-r border-gray-200 sticky left-0 bg-gray-100 z-20">Item</th>{primaryKeys.map(mk => (<th key={mk} className="p-3 text-right border-b border-gray-200 w-24">{monthNames[parseInt(mk.split('-')[1]) - 1]}<span className="block text-[9px] text-gray-400 font-normal">{mk.split('-')[0]}</span></th>))}<th className="p-3 text-right border-b border-gray-200 w-28 bg-gray-200 text-gray-800 border-l border-gray-300">TOTAL</th></tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                          {displayedHierarchy.map((cls: any) => {
                              const clsTotal = calculateRowTotal(cls.values, primaryKeys);
                              const prevClsTotal = calculateRowTotal(cls.prevValues, compareKeys);
                              const isExpense = cls.code !== '1';
                              return (
                              <React.Fragment key={cls.key || cls.code}>
                                  <tr className="bg-slate-50 border-b border-gray-200 font-bold text-gray-900 uppercase">
                                      <td {...celulaDetalhe(cls, primaryKeys)} className="p-3 border-r border-gray-200 sticky left-0 bg-slate-50 z-10 cursor-pointer hover:text-mcsystem-600">{cls.name}</td>
                                      {primaryKeys.map((mk, i) => (<td key={mk} {...celulaDetalhe(cls, [mk])} className="p-3 text-right cursor-pointer hover:bg-gray-200 transition-colors">{renderCellWithComparison(cls.values[mk], isCompareEnabled && compareKeys[i] ? cls.prevValues[compareKeys[i]] : 0, isExpense)}</td>))}
                                      <td {...celulaDetalhe(cls, primaryKeys)} className="p-3 text-right font-bold border-l border-gray-300 bg-gray-200 cursor-pointer hover:bg-gray-300 transition-colors">{renderCellWithComparison(clsTotal, prevClsTotal, isExpense)}</td>
                                  </tr>
                                  {cls.children.map((center: any) => {
                                      const centerTotal = calculateRowTotal(center.values, primaryKeys);
                                      const prevCenterTotal = calculateRowTotal(center.prevValues, compareKeys);
                                      const cIsExpense = isExpense;
                                      return (
                                      <React.Fragment key={center.code}>
                                          {center.type === 'CENTER' && (
                                              <tr className="font-semibold text-gray-800 bg-white hover:bg-gray-50 border-b border-gray-100">
                                                  <td {...celulaDetalhe(center, primaryKeys)} className="p-3 pl-6 border-r border-gray-200 sticky left-0 bg-white z-10 flex items-center cursor-pointer hover:text-mcsystem-600">{center.name}</td>
                                                  {primaryKeys.map((mk, i) => (<td key={mk} {...celulaDetalhe(center, [mk])} className="p-3 text-right cursor-pointer hover:bg-gray-100 transition-colors">{renderCellWithComparison(center.values[mk], isCompareEnabled && compareKeys[i] ? center.prevValues[compareKeys[i]] : 0, cIsExpense)}</td>))}
                                                  <td {...celulaDetalhe(center, primaryKeys)} className="p-3 text-right font-bold border-l border-gray-200 bg-gray-50 cursor-pointer hover:bg-gray-100 transition-colors">{renderCellWithComparison(centerTotal, prevCenterTotal, cIsExpense)}</td>
                                              </tr>
                                          )}
                                          {(center.type === 'RUBRIC' ? [center] : center.children).map((rubric: any) => {
                                              const rubricTotal = calculateRowTotal(rubric.values, primaryKeys);
                                              const prevRubricTotal = calculateRowTotal(rubric.prevValues, compareKeys);
                                              const rIsExpense = cIsExpense;
                                              return (
                                              <tr key={rubric.code} className="text-gray-500 hover:bg-blue-50/20 text-[11px] border-b border-gray-50">
                                                  <td {...celulaDetalhe(rubric, primaryKeys)} className={`p-2 border-r border-gray-100 sticky left-0 bg-white z-10 truncate cursor-pointer hover:text-mcsystem-600 ${center.type === 'RUBRIC' ? 'pl-6 font-medium text-gray-700' : 'pl-10'}`}>{rubric.name}</td>
                                                  {primaryKeys.map((mk, i) => (<td key={mk} {...celulaDetalhe(rubric, [mk])} className="p-2 text-right cursor-pointer hover:bg-blue-100/50 transition-colors">{renderCellWithComparison(rubric.values[mk], isCompareEnabled && compareKeys[i] ? rubric.prevValues[compareKeys[i]] : 0, rIsExpense)}</td>))}
                                                  <td {...celulaDetalhe(rubric, primaryKeys)} className="p-2 text-right border-l border-gray-100 bg-gray-50/50 cursor-pointer hover:bg-gray-100 transition-colors">{renderCellWithComparison(rubricTotal, prevRubricTotal, rIsExpense)}</td>
                                              </tr>
                                          )})}
                                      </React.Fragment>
                                  )})}
                              </React.Fragment>
                          )})}
                          <tr className="bg-mcsystem-50 font-bold text-gray-900 border-t-2 border-mcsystem-100">
                              <td className="p-4 border-r border-mcsystem-100 sticky left-0 bg-mcsystem-50 z-10 uppercase">{bottomLineLabel}</td>
                              {primaryKeys.map((mk, i) => (<td key={mk} {...celulaDetalhe(linhaResultado, [mk])} className="p-4 text-right cursor-pointer hover:bg-mcsystem-100 transition-colors">{renderCellWithComparison(netResult[mk], isCompareEnabled && compareKeys[i] ? prevNetResult[compareKeys[i]] : 0, netResult[mk] < 0)}</td>))}
                              <td {...celulaDetalhe(linhaResultado, primaryKeys)} className="p-4 text-right font-black border-l border-mcsystem-200 bg-mcsystem-100 cursor-pointer hover:bg-mcsystem-200 transition-colors">{renderCellWithComparison(netTotal, prevNetTotal, netTotal < 0)}</td>
                          </tr>
                      </tbody>
                  </table>
              </div>
          </div>
      );
  };

  const renderCOA = () => (
      <div className="space-y-4 animate-in fade-in">
          <input type="file" ref={coaFileInputRef} onChange={handleCOAFileUpload} accept=".csv,.txt" className="hidden" />
          <div className="bg-blue-50 p-4 rounded-lg border border-blue-100 flex flex-col md:flex-row justify-between items-center gap-4">
              <div className="flex items-center text-blue-800">
                  <Tags size={20} className="mr-2" />
                  <span className="font-bold text-sm">Gerenciamento de Rubricas</span>
              </div>
              <div className="flex flex-wrap gap-2 items-center">
                  
                  {selectedCOAIds.size > 0 ? (
                      <div className="flex items-center gap-2 animate-in slide-in-from-right-4 duration-300">
                          <span className="text-sm font-bold text-blue-800 bg-blue-100 px-3 py-1 rounded-full">{selectedCOAIds.size} selecionadas</span>
                          <button onClick={handleBulkDeleteCOA} className="bg-red-500 text-white px-3 py-1 rounded text-sm font-bold hover:bg-red-600 flex items-center shadow-sm">
                              <Trash2 size={14} className="mr-1"/> Excluir Selecionadas
                          </button>
                          <button onClick={() => setSelectedCOAIds(new Set())} className="text-gray-500 hover:text-gray-700 p-1"><X size={18}/></button>
                      </div>
                  ) : (
                      <>
                        <button onClick={handleLoadStandardModel} className="bg-indigo-600 text-white px-3 py-1 rounded text-sm font-bold hover:bg-indigo-500 flex items-center shadow-sm transition-transform hover:scale-105" title="Carregar plano de contas completo automaticamente">
                            <BookOpen size={14} className="mr-1"/> Carregar Padrão
                        </button>
                        <button onClick={handleDownloadCOATemplate} className="bg-white border border-blue-200 text-blue-600 px-3 py-1 rounded text-sm font-bold hover:bg-blue-50 flex items-center shadow-sm">
                            <Download size={14} className="mr-1"/> Baixar Modelo
                        </button>
                        <button onClick={handleImportCOAClick} className="bg-white border border-blue-200 text-blue-700 px-3 py-1 rounded text-sm font-bold hover:bg-blue-50 flex items-center shadow-sm">
                            <Upload size={14} className="mr-1"/> Importar
                        </button>
                        <button onClick={toggleBulkEditCOA} className={`px-3 py-1 rounded text-sm font-bold flex items-center shadow-sm transition-colors ${isBulkEditingCOA ? 'bg-orange-100 text-orange-700 border border-orange-200' : 'bg-white border border-blue-200 text-blue-700 hover:bg-blue-50'}`}>
                            {isBulkEditingCOA ? <X size={14} className="mr-1"/> : <Edit3 size={14} className="mr-1"/>}
                            {isBulkEditingCOA ? 'Cancelar Edição' : 'Edição em Massa'}
                        </button>
                         <div className="h-6 w-px bg-blue-200 mx-2 hidden md:block"></div>
                        <button onClick={() => { setCoaFormType('classification'); setCoaFormData({}); setIsCOAModalOpen(true); }} className="bg-mcsystem-500 text-white px-3 py-1 rounded text-sm font-bold hover:bg-mcsystem-400 flex items-center shadow-sm">
                            <Plus size={14} className="mr-1"/> Novo Item
                        </button>
                      </>
                  )}
                  
                  {isBulkEditingCOA && (
                      <button onClick={saveBulkCOA} className="bg-green-600 text-white px-3 py-1 rounded text-sm font-bold hover:bg-green-50 flex items-center shadow-sm">
                          <Save size={14} className="mr-1"/> Salvar Alterações
                      </button>
                  )}
              </div>
          </div>
          <div className="bg-white rounded-lg shadow-sm border border-gray-100 overflow-hidden">
              <table className="w-full text-left text-sm text-gray-600">
                  <thead className="bg-gray-50 text-gray-700 font-medium border-b border-gray-200">
                      <tr>
                          <th className="p-3 w-10 text-center">
                              <div onClick={handleSelectAllCOA} className="cursor-pointer text-gray-400 hover:text-mcsystem-500 transition-colors">
                                  {selectedCOAIds.size === chartOfAccounts.length && chartOfAccounts.length > 0 ? <CheckSquare size={18} className="text-mcsystem-500" /> : <Square size={18} />}
                              </div>
                          </th>
                          <th className="p-3">Classificação</th>
                          <th className="p-3">Grupo</th>
                          <th className="p-3">Rubrica</th>
                          {!isBulkEditingCOA && <th className="p-3 text-center">Ações</th>}
                      </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                      {(isBulkEditingCOA ? bulkCOAData : chartOfAccounts).sort((a, b) => (a.classificationCode || '').localeCompare(b.classificationCode || '', undefined, { numeric: true }) || (a.centerCode || '').localeCompare(b.centerCode || '', undefined, { numeric: true }) || (a.rubricCode || '').localeCompare(b.rubricCode || '', undefined, { numeric: true })).map((account, idx) => (
                          <tr key={account.id} className={`hover:bg-gray-50 group ${editingRubricId === account.id ? 'bg-blue-50' : ''} ${selectedCOAIds.has(account.id) ? 'bg-blue-50/50' : ''}`}>
                              <td className="p-3 text-center">
                                  <div onClick={() => handleSelectOneCOA(account.id)} className="cursor-pointer text-gray-300 hover:text-mcsystem-500 transition-colors">
                                      {selectedCOAIds.has(account.id) ? <CheckSquare size={18} className="text-mcsystem-500" /> : <Square size={18} />}
                                  </div>
                              </td>
                              <td className="p-3">
                                  {isBulkEditingCOA ? (
                                      <input 
                                        value={account.classificationName} 
                                        onChange={(e) => handleBulkChange(idx, 'classificationName', e.target.value)}
                                        className="w-full border border-gray-200 rounded px-1 text-xs"
                                      />
                                  ) : account.classificationName}
                              </td>
                              <td className="p-3">
                                  {isBulkEditingCOA ? (
                                      <input 
                                        value={account.centerName} 
                                        onChange={(e) => handleBulkChange(idx, 'centerName', e.target.value)}
                                        className="w-full border border-gray-200 rounded px-1 text-xs"
                                      />
                                  ) : account.centerName}
                              </td>
                              <td className="p-3 font-bold text-gray-800">
                                  {isBulkEditingCOA ? (
                                      <input 
                                        value={account.rubricName} 
                                        onChange={(e) => handleBulkChange(idx, 'rubricName', e.target.value)}
                                        className="w-full border border-blue-300 rounded px-1 text-xs font-bold text-gray-800 focus:ring-1 focus:ring-blue-500 outline-none"
                                      />
                                  ) : account.rubricName}
                              </td>
                              {!isBulkEditingCOA && (
                                  <td className="p-3 text-center">
                                      <div className="flex justify-center space-x-2 opacity-0 group-hover:opacity-100 transition-opacity">
                                          <button onClick={(e) => handleEditRubric(e, account)} className="p-1 text-gray-400 hover:text-blue-500"><Pencil size={14}/></button>
                                          <button onClick={(e) => handleDeleteRubric(e, account.id)} className="p-1 text-gray-400 hover:text-red-500"><Trash2 size={14}/></button>
                                      </div>
                                  </td>
                              )}
                          </tr>
                      ))}
                  </tbody>
              </table>
          </div>
      </div>
  );

  return (
    <div className="space-y-6">
        <div className="flex flex-col xl:flex-row justify-between xl:items-center gap-4">
            <div className={`${hideTabs ? 'hidden' : 'flex'} bg-gray-100 p-1 rounded-lg overflow-x-auto max-w-full no-scrollbar shadow-inner`}>{[{ id: 'RECONCILIATION', label: 'Conciliação', icon: ArrowRightLeft }, { id: 'DRE', label: 'DRE Gerencial', icon: FileText }, { id: 'COA', label: 'Plano de Contas', icon: Tags }, { id: 'VALIDATION', label: 'Validação', icon: FileCheck, badge: pendingValidationRecords.length }].map(tab => (<button key={tab.id} onClick={() => { setActiveTab(tab.id as any); setReportViewMode('SUMMARY'); }} className={`flex items-center px-4 py-2 rounded-md text-sm font-medium transition-all whitespace-nowrap ${activeTab === tab.id ? 'bg-white text-mcsystem-600 shadow-sm font-bold' : 'text-gray-500 hover:text-gray-700 hover:bg-gray-200/50'}`}><tab.icon size={16} className={`mr-2 ${activeTab === tab.id ? 'text-mcsystem-500' : ''}`} />{tab.label}{tab.badge ? <span className="ml-2 bg-red-500 text-white text-[10px] px-1.5 rounded-full shadow-sm">{tab.badge}</span> : null}</button>))}</div>
            <div className="flex items-center gap-2"><input type="file" ref={fileInputRef} onChange={handleFileUpload} accept=".csv,.txt" className="hidden" /><div className="relative" ref={importMenuRef}><button onClick={() => setIsImportMenuOpen(!isImportMenuOpen)} className="bg-white border border-gray-300 hover:bg-gray-50 text-gray-700 px-4 py-2 rounded-md text-sm font-medium flex items-center shadow-sm transition-colors"><Upload size={16} className="mr-2" /> Importar <ChevronDown size={14} className="ml-2 text-gray-400" /></button>{isImportMenuOpen && (<div className="absolute top-full right-0 mt-2 w-48 bg-white rounded-md shadow-lg border border-gray-100 z-10 py-1 animate-in fade-in zoom-in-95 duration-200"><button onClick={handleDownloadTemplate} className="w-full text-left px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 flex items-center"><Download size={14} className="mr-2 text-gray-400"/> Baixar Modelo</button><button onClick={handleImportClick} className="w-full text-left px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 flex items-center"><FileText size={14} className="mr-2 text-gray-400"/> Selecionar Arquivo</button></div>)}</div></div>
        </div>
        

        {activeTab === 'RECONCILIATION' && renderUnifiedTransactions()}
        {activeTab === 'DRE' && renderHierarchicalReport()}
        {activeTab === 'COA' && renderCOA()}
        {activeTab === 'VALIDATION' && renderTransactionTable(undefined, true)}

        {conciliacaoAberta && (
          <ConciliacaoAsaas
            onFechar={() => setConciliacaoAberta(false)}
            records={records}
            setRecords={setRecords}
            chartOfAccounts={chartOfAccounts}
            banks={banks}
            suppliers={suppliers}
            companies={companies}
            onBuscar={buscarAsaas}
            buscando={buscandoAsaas}
            erroBusca={erroBuscaAsaas}
            abrirCompensacao={args => setCompensacao(args)}
          />
        )}
        {compensacao && (
          <CompensacaoModal
            lancamento={compensacao.lancamento}
            valorSugerido={compensacao.valor}
            dataSugerida={compensacao.data}
            records={records}
            setRecords={setRecords}
            banks={banks}
            setBanks={setBanks}
            companies={companies}
            products={products}
            chartOfAccounts={chartOfAccounts}
            onFechar={() => setCompensacao(null)}
            onConcluido={compensacao.depois}
          />
        )}
        {billTarget && (
          <PayRecordModal
            record={billTarget}
            onClose={() => setBillTarget(null)}
            onPaid={(patch) => {
              setRecords(list => list.map(x => x.id === billTarget.id ? { ...x, ...patch } : x));
            }}
          />
        )}

        {dialogoExclusao}

        <RecordsDrillModal
          onEditProduct={handleDrillProductChange}
          onEditRecord={r => (r.seriesId ? setEditChoiceModal({ isOpen: true, record: r }) : openSingleRecordEditor(r))}
          open={isDrillDownOpen}
          onClose={() => setIsDrillDownOpen(false)}
          title={drillDownTitle}
          subtitle={drillDownSubtitle}
          records={drillDownRecords}
          expectedTotal={drillDownExpected}
          focusRubricIds={drillDownRubricIds}
          focusProductIds={drillDownProductIds}
          focusRevenueTypeIds={drillDownRevTypeIds}
          companies={companies}
          suppliers={suppliers}
          products={products}
          chartOfAccounts={chartOfAccounts}
          revenueTypes={revenueTypes}
        />
        
        
        {editChoiceModal.isOpen && (
            <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[110] p-4 backdrop-blur-sm">
                <div className="bg-white rounded-xl shadow-xl w-full max-w-sm animate-in zoom-in-95">
                    <div className="p-6 text-center">
                        <h3 className="font-bold text-lg text-gray-800">Editar Lançamento Parcelado</h3>
                        <p className="text-sm text-gray-500 mt-2">Esta transação faz parte de uma série. Como você deseja editá-la?</p>
                    </div>
                    <div className="p-6 bg-gray-50 space-y-3 rounded-b-xl">
                        <button onClick={handleEditSingleInstallment} className="w-full text-center p-4 rounded-lg bg-white border border-gray-200 hover:bg-gray-50 font-semibold text-mcsystem-700">
                            Editar somente esta parcela
                        </button>
                        <button onClick={handleEditSeries} className="w-full text-center p-4 rounded-lg bg-white border border-gray-200 hover:bg-gray-50 font-semibold text-mcsystem-700">
                            Editar a série inteira (recriar parcelas)
                        </button>
                        <button onClick={() => setEditChoiceModal({ isOpen: false, record: null })} className="w-full text-center mt-2 p-2 text-sm text-gray-500 hover:underline">
                            Cancelar
                        </button>
                    </div>
                </div>
            </div>
        )}
        
        {/* --- MODAIS PRINCIPAIS E AUXILIARES --- */}
        {isModalOpen && (
            <div className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-[100] p-4 backdrop-blur-sm">
                <div className="bg-white rounded-2xl shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col animate-in zoom-in-95 duration-200">
                    {/* Header */}
                    <div className="p-6 border-b border-gray-100 flex justify-between items-center bg-gray-50/50 rounded-t-2xl">
                        <h3 className="font-bold text-lg text-gray-800 flex items-center">
                            <CreditCard size={20} className="mr-3 text-mcsystem-500"/>
                            {editingTransactionId ? 'Editar Lançamento' : 'Novo Lançamento'}
                        </h3>
                        <button onClick={() => setIsModalOpen(false)} className="text-gray-400 hover:text-gray-600 p-1 rounded-full hover:bg-gray-200 transition-colors"><X size={20}/></button>
                    </div>
                    
                    {/* Form */}
                    <form onSubmit={handleSaveTransaction} className="flex-1 flex flex-col overflow-hidden">
                        <div className="flex-1 p-6 grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-6 overflow-y-auto">
                            {/* Left Column */}
                            <div className="space-y-6">
                                <div><label className="block text-xs font-bold text-gray-500 uppercase tracking-wide mb-1.5">Descrição</label><input required type="text" placeholder="Ex: Venda de Consultoria" value={newRecord.description} onChange={e => setNewRecord({...newRecord, description: e.target.value})} className="w-full px-3 py-2.5 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-mcsystem-500 outline-none"/></div>
                                <div className="grid grid-cols-2 gap-4">
                                    <div><label className="block text-xs font-bold text-gray-500 uppercase tracking-wide mb-1.5">Valor (R$)</label><input required type="number" step="0.01" placeholder="0,00" readOnly={rubricSplit.length > 0} value={rubricSplit.length > 0 ? (rubricSplitTotal || '') : (newRecord.amount || '')} onChange={e => setNewRecord({...newRecord, amount: Number(e.target.value)})} className={`w-full px-3 py-2.5 border border-gray-200 rounded-lg text-sm ${rubricSplit.length > 0 ? 'bg-gray-100 text-gray-500' : ''}`}/><p className="text-[10px] text-gray-400 mt-1">{rubricSplit.length > 0 ? 'Somado das rubricas ao lado' : 'Positivo = entrada · Negativo = saída'}</p>
                                    {(newRecord.amount || 0) > 0 && (
                                      <label className="flex items-start gap-2 mt-2 text-xs text-gray-600 cursor-pointer">
                                        <input
                                          type="checkbox"
                                          checked={!!newRecord.non_operating}
                                          onChange={e => setNewRecord({ ...newRecord, non_operating: e.target.checked })}
                                          className="mt-0.5 rounded border-gray-300 text-mcsystem-600 focus:ring-mcsystem-500"
                                        />
                                        <span>
                                          Não é receita
                                          <span className="block text-[10px] text-gray-400">
                                            Aporte, empréstimo ou transferência: entra no caixa, fica fora do DRE e do faturamento.
                                          </span>
                                        </span>
                                      </label>
                                    )}</div>
                                    <div><label className="block text-xs font-bold text-gray-500 uppercase tracking-wide mb-1.5">Status</label><select value={newRecord.status} onChange={e => setNewRecord({...newRecord, status: e.target.value as any})} className="w-full px-3 py-2.5 border border-gray-200 rounded-lg text-sm bg-white"><option value={TransactionStatus.PENDING}>Pendente</option><option value={TransactionStatus.PAID}>Pago</option><option value={TransactionStatus.OVERDUE}>Atrasado</option></select></div>
                                </div>

                                <div><label className="block text-xs font-bold text-gray-500 uppercase tracking-wide mb-1.5">Data</label><input required type="date" value={newRecord.dueDate} onChange={e => setNewRecord({...newRecord, dueDate: e.target.value})} className="w-full px-3 py-2.5 border border-gray-200 rounded-lg text-sm"/></div>
                                <div><label className="block text-xs font-bold text-gray-500 uppercase tracking-wide mb-1.5">Cliente / Fornecedor (Opcional)</label><div className="flex gap-2 items-center"><SearchableSelect
                                    options={[
                                      ...companies.map(c => ({ value: `c:${c.id}`, label: `${c.name} · cliente` })),
                                      ...(suppliers || []).map(sp => ({ value: `s:${sp.id}`, label: `${sp.name} · fornecedor` })),
                                    ]}
                                    value={newRecord.supplier_id ? `s:${newRecord.supplier_id}` : (newRecord.companyId ? `c:${newRecord.companyId}` : '')}
                                    onChange={val => {
                                      // Um campo só, dois cadastros: o prefixo diz em qual coluna gravar.
                                      if (!val) return setNewRecord({ ...newRecord, companyId: undefined, supplier_id: undefined });
                                      const [tipo, id] = [val.slice(0, 1), val.slice(2)];
                                      setNewRecord(tipo === 's'
                                        ? { ...newRecord, supplier_id: id, companyId: undefined }
                                        : { ...newRecord, companyId: id, supplier_id: undefined });
                                    }}
                                    placeholder="Vincular a um cliente ou fornecedor..." />{(newRecord.companyId || (newRecord.supplier_id && setSuppliers)) && (<button type="button" onClick={() => {
                                      const fornecedor = newRecord.supplier_id ? (suppliers || []).find(sp => sp.id === newRecord.supplier_id) : undefined;
                                      const cliente = !fornecedor ? companies.find(c => c.id === newRecord.companyId) : undefined;
                                      if (fornecedor) setRenomear({ tipo: 's', id: fornecedor.id, nome: fornecedor.name });
                                      else if (cliente) setRenomear({ tipo: 'c', id: cliente.id, nome: cliente.name });
                                    }} className="p-3 bg-gray-100 hover:bg-gray-200 rounded-lg text-gray-600 border border-gray-200" title="Renomear este cliente ou fornecedor"><Pencil size={16}/></button>)}<button type="button" onClick={() => setIsNewCompanyModalOpen(true)} className="p-3 bg-gray-100 hover:bg-gray-200 rounded-lg text-gray-600 border border-gray-200" title="Novo Cliente"><Plus size={16}/></button></div></div>
                                <div><label className="block text-xs font-bold text-gray-500 uppercase tracking-wide mb-1.5">Conta / Banco</label><div className="flex gap-2 items-center"><SearchableSelect options={banks.map(b => ({ value: b.id, label: b.name }))} value={newRecord.bankId} onChange={val => setNewRecord({...newRecord, bankId: val})} placeholder="Selecionar conta..." /><button type="button" onClick={() => setIsNewBankModalOpen(true)} className="p-3 bg-gray-100 hover:bg-gray-200 rounded-lg text-gray-600 border border-gray-200" title="Nova Conta"><Plus size={16}/></button></div></div>
                            </div>
                            
                            {/* Right Column */}
                            <div className="space-y-6">
                                <div className="p-4 bg-gray-50/70 rounded-xl border border-gray-100">
                                    <label className="block text-xs font-bold text-gray-500 uppercase tracking-wide mb-2.5">Categorização</label>
                                    <div className="space-y-3">
                                        {/* Receita é classificada por Produto; despesa pelo Plano de Contas */}
                                        {newRecord.type === TransactionType.INCOME ? (
                                        <div className="flex items-center gap-2">
                                            <div className="p-1.5 rounded-md bg-white border"><Package size={16} className="text-gray-400"/></div>
                                            <div className="flex-1"><SearchableSelect required options={products.filter(p => p.active).map(p => ({ value: p.id, label: p.name }))} value={newRecord.product_id} onChange={val => setNewRecord({...newRecord, product_id: val})} placeholder="Selecione o Produto" /></div>
                                        </div>
                                        ) : (
                                        rubricSplit.length > 0 ? (
                                        <div className="space-y-2">
                                          {rubricSplit.map((sp, i) => (
                                            <div key={i} className="bg-white rounded-lg border border-gray-200 p-2.5 space-y-2">
                                              <div className="flex items-center gap-2">
                                                <span className="text-[11px] font-bold text-gray-400 w-4">{i + 1}</span>
                                                <div className="flex-1">
                                                  <SearchableSelect
                                                    options={chartOfAccounts.filter(c => c.classificationCode !== '1').map(c => ({ value: c.id, label: `${c.rubricCode} - ${c.rubricName}` }))}
                                                    value={sp.rubric_id}
                                                    onChange={val => setRubricSplit(rubricSplit.map((x, j) => j === i ? { ...x, rubric_id: val } : x))}
                                                    placeholder="Rubrica"
                                                  />
                                                </div>
                                                <button type="button" onClick={() => setRubricSplit(rubricSplit.filter((_, j) => j !== i))}
                                                  className="p-2 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-md" title="Remover">
                                                  <Trash2 size={15} />
                                                </button>
                                              </div>
                                              <div className="flex items-center gap-2">
                                                <input
                                                  type="text" placeholder="Descrição desta parte"
                                                  value={sp.description || ''}
                                                  onChange={e => setRubricSplit(rubricSplit.map((x, j) => j === i ? { ...x, description: e.target.value } : x))}
                                                  className="flex-1 px-2.5 py-2 border border-gray-200 rounded-lg text-sm"
                                                />
                                                <input
                                                  type="number" step="0.01" placeholder="0,00"
                                                  value={sp.amount === 0 ? '' : sp.amount}
                                                  onChange={e => setRubricSplit(rubricSplit.map((x, j) => j === i ? { ...x, amount: parseFloat(e.target.value) || 0 } : x))}
                                                  className="w-28 px-2.5 py-2 border border-gray-200 rounded-lg text-sm text-right tabular-nums"
                                                />
                                              </div>
                                              {/* Sistema desta parte — vale sobre o sistema do lançamento. */}
                                              {newRecord.type !== TransactionType.INCOME && (
                                                <select
                                                  value={sp.product_id || ''}
                                                  onChange={e => setRubricSplit(rubricSplit.map((x, j) => j === i ? { ...x, product_id: e.target.value || undefined } : x))}
                                                  className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg text-xs bg-white text-gray-600"
                                                  title="Sistema a que esta parte pertence"
                                                >
                                                  <option value="">Sistema: o do lançamento</option>
                                                  {products.filter(p => p.active).map(p => <option key={p.id} value={p.id}>Sistema: {p.name}</option>)}
                                                </select>
                                              )}
                                            </div>
                                          ))}

                                          <div className="flex items-center justify-between gap-2 pt-1">
                                            <button type="button"
                                              onClick={() => setRubricSplit([...rubricSplit, { rubric_id: '', description: '', amount: 0 }])}
                                              className="text-xs font-semibold text-mcsystem-700 hover:text-mcsystem-800 flex items-center gap-1">
                                              <Plus size={14} /> Outra rubrica
                                            </button>
                                            <div className="text-right">
                                              <span className="text-[11px] text-gray-400 uppercase tracking-wide">Total do lançamento</span>
                                              <p className={`font-bold tabular-nums ${rubricSplitTotal < 0 ? 'text-red-600' : 'text-green-600'}`}>
                                                R$ {rubricSplitTotal.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                              </p>
                                            </div>
                                          </div>

                                          <button type="button" onClick={() => setRubricSplit([])}
                                            className="text-xs text-gray-400 hover:text-gray-600 underline">
                                            Voltar para uma rubrica só
                                          </button>
                                        </div>
                                        ) : (
                                        <div className="space-y-2">
                                          <div className="flex items-center gap-2">
                                            <div className="p-1.5 rounded-md bg-white border"><Tag size={16} className="text-gray-400"/></div>
                                            <div className="flex-1"><SearchableSelect required options={chartOfAccounts.filter(c => c.classificationCode !== '1').map(c => ({ value: c.id, label: `${c.rubricCode} - ${c.rubricName}`}))} value={newRecord.rubricId} onChange={val => setNewRecord({...newRecord, rubricId: val})} placeholder="Selecione a Rubrica (Plano de Contas)" /></div>
                                            <button type="button" onClick={() => setIsNewRubricModalOpen(true)} className="p-3 bg-white hover:bg-gray-100 rounded-lg border border-gray-200" title="Nova Rubrica"><Plus size={16}/></button>
                                          </div>
                                          <button type="button"
                                            onClick={() => setRubricSplit([
                                              { rubric_id: newRecord.rubricId || '', description: '', amount: Number(newRecord.amount) || 0 },
                                              { rubric_id: '', description: '', amount: 0 },
                                            ])}
                                            className="text-xs font-semibold text-mcsystem-700 hover:text-mcsystem-800 flex items-center gap-1">
                                            <Plus size={14} /> Dividir em várias rubricas
                                          </button>
                                        </div>
                                        ))}
                                        {/* Despesa também pode ser de um sistema: é o que a tela
                                            Sistemas usa para o custo de cada um. Sem sistema, a
                                            despesa é compartilhada. */}
                                        {newRecord.type !== TransactionType.INCOME && (
                                        <div className="flex items-center gap-2">
                                            <div className="p-1.5 rounded-md bg-white border"><Package size={16} className="text-gray-400"/></div>
                                            <select
                                              value={newRecord.product_id || ''}
                                              onChange={e => setNewRecord({ ...newRecord, product_id: (e.target.value || undefined) as any })}
                                              className="flex-1 px-3 py-2.5 border border-gray-200 rounded-lg text-sm bg-white text-gray-700"
                                              title="Sistema a que esta despesa pertence"
                                            >
                                              <option value="">Sistema: compartilhado (nenhum)</option>
                                              {products.filter(p => p.active).map(p => <option key={p.id} value={p.id}>Sistema: {p.name}</option>)}
                                            </select>
                                        </div>
                                        )}
                                    </div>
                                </div>

                                {/* Conta de destino do pagamento — fica no lançamento
                                    para não precisar caçar a chave PIX na hora de pagar. */}
                                <div className="p-4 bg-gray-50/70 rounded-xl border border-gray-100">
                                    <div className="flex items-center justify-between mb-2.5">
                                        <label className="block text-xs font-bold text-gray-500 uppercase tracking-wide">Conta para pagamento</label>
                                        <select
                                            value={newRecord.payment_account?.type || ''}
                                            onChange={e => {
                                                const type = e.target.value as 'PIX' | 'BANK' | 'BOLETO' | '';
                                                setNewRecord({ ...newRecord, payment_account: type ? { ...(newRecord.payment_account || {}), type } : undefined });
                                            }}
                                            className="text-xs px-2 py-1.5 border border-gray-200 rounded-lg bg-white"
                                        >
                                            <option value="">Não informar</option>
                                            <option value="PIX">PIX</option>
                                            <option value="BOLETO">Boleto</option>
                                            <option value="BANK">Conta bancária</option>
                                        </select>
                                    </div>

                                    {newRecord.payment_account?.type === 'BOLETO' && (
                                        <div className="space-y-2">
                                            <input
                                                type="text"
                                                placeholder="Linha digitável (pode deixar em branco e informar na hora de pagar)"
                                                value={newRecord.payment_account?.barcode || ''}
                                                onChange={e => setNewRecord({ ...newRecord, payment_account: { ...newRecord.payment_account, barcode: e.target.value } })}
                                                className="w-full px-3 py-2 text-sm font-mono border border-gray-200 rounded-lg focus:ring-1 focus:ring-mcsystem-500 outline-none"
                                            />
                                            <p className="text-[11px] text-gray-400">
                                                O boleto costuma chegar perto do vencimento — deixe em branco agora e cole o código
                                                depois, aqui ou direto na tela de Contas a Pagar.
                                            </p>
                                        </div>
                                    )}

                                    {newRecord.payment_account?.type === 'PIX' && (
                                        <div className="space-y-2">
                                            <div className="flex gap-2">
                                                <select
                                                    value={newRecord.payment_account?.pixKeyType || 'CNPJ'}
                                                    onChange={e => setNewRecord({ ...newRecord, payment_account: { ...newRecord.payment_account, pixKeyType: e.target.value as any } })}
                                                    className="px-2 py-2 border border-gray-200 rounded-lg text-sm bg-white w-32"
                                                >
                                                    <option value="CNPJ">CNPJ</option>
                                                    <option value="CPF">CPF</option>
                                                    <option value="EMAIL">E-mail</option>
                                                    <option value="PHONE">Telefone</option>
                                                    <option value="RANDOM">Aleatória</option>
                                                </select>
                                                <input
                                                    type="text" placeholder="Chave PIX"
                                                    value={newRecord.payment_account?.pixKey || ''}
                                                    onChange={e => setNewRecord({ ...newRecord, payment_account: { ...newRecord.payment_account, pixKey: e.target.value } })}
                                                    className="flex-1 px-3 py-2 border border-gray-200 rounded-lg text-sm"
                                                />
                                            </div>
                                            <input
                                                type="text" placeholder="Favorecido (opcional)"
                                                value={newRecord.payment_account?.holder || ''}
                                                onChange={e => setNewRecord({ ...newRecord, payment_account: { ...newRecord.payment_account, holder: e.target.value } })}
                                                className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm"
                                            />
                                        </div>
                                    )}

                                    {newRecord.payment_account?.type === 'BANK' && (
                                        <div className="space-y-2">
                                            <input
                                                type="text" placeholder="Banco (ex: 341 - Itaú)"
                                                value={newRecord.payment_account?.bank || ''}
                                                onChange={e => setNewRecord({ ...newRecord, payment_account: { ...newRecord.payment_account, bank: e.target.value } })}
                                                className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm"
                                            />
                                            <div className="grid grid-cols-2 gap-2">
                                                <input
                                                    type="text" placeholder="Agência"
                                                    value={newRecord.payment_account?.agency || ''}
                                                    onChange={e => setNewRecord({ ...newRecord, payment_account: { ...newRecord.payment_account, agency: e.target.value } })}
                                                    className="px-3 py-2 border border-gray-200 rounded-lg text-sm"
                                                />
                                                <input
                                                    type="text" placeholder="Conta c/ dígito"
                                                    value={newRecord.payment_account?.account || ''}
                                                    onChange={e => setNewRecord({ ...newRecord, payment_account: { ...newRecord.payment_account, account: e.target.value } })}
                                                    className="px-3 py-2 border border-gray-200 rounded-lg text-sm"
                                                />
                                            </div>
                                            <div className="grid grid-cols-2 gap-2">
                                                <input
                                                    type="text" placeholder="Favorecido"
                                                    value={newRecord.payment_account?.holder || ''}
                                                    onChange={e => setNewRecord({ ...newRecord, payment_account: { ...newRecord.payment_account, holder: e.target.value } })}
                                                    className="px-3 py-2 border border-gray-200 rounded-lg text-sm"
                                                />
                                                <input
                                                    type="text" placeholder="CPF/CNPJ do favorecido"
                                                    value={newRecord.payment_account?.document || ''}
                                                    onChange={e => setNewRecord({ ...newRecord, payment_account: { ...newRecord.payment_account, document: e.target.value } })}
                                                    className="px-3 py-2 border border-gray-200 rounded-lg text-sm"
                                                />
                                            </div>
                                        </div>
                                    )}
                                </div>

                                {/* RESTORED SPLIT UI */}
                                {newRecord.type === TransactionType.INCOME && (
                                  <div className="p-4 bg-gray-50/70 rounded-xl border border-gray-100 space-y-3">
                                    <div className="flex items-center">
                                      <input
                                        type="checkbox"
                                        id="split-revenue-checkbox"
                                        checked={isSplittingRevenue}
                                        onChange={handleToggleSplit}
                                        className="h-4 w-4 rounded border-gray-300 text-mcsystem-600 focus:ring-mcsystem-500"
                                      />
                                      <label htmlFor="split-revenue-checkbox" className="ml-3 block text-sm font-medium text-gray-700">
                                        Dividir receita por produto
                                      </label>
                                    </div>

                                    {isSplittingRevenue && (
                                      <div className="space-y-4 pt-2 animate-in fade-in duration-300">
                                        {newRecord.split_revenue?.map((split, index) => (
                                          <div key={index} className="flex items-center gap-2">
                                            <div className="flex-1">
                                              <SearchableSelect
                                                options={products.filter(p => p.active).map(p => ({ value: p.id, label: p.name }))}
                                                value={split.product_id}
                                                onChange={val => handleSplitChange(index, 'product_id', val)}
                                                placeholder="Produto"
                                              />
                                            </div>
                                            <div className="relative w-32">
                                              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm">R$</span>
                                              <input
                                                type="number"
                                                step="0.01"
                                                placeholder="0,00"
                                                value={split.amount}
                                                onChange={e => handleSplitChange(index, 'amount', e.target.value)}
                                                className="w-full pl-8 pr-2 py-2.5 border border-gray-200 rounded-lg text-sm text-right font-medium"
                                              />
                                            </div>
                                            <button
                                              type="button"
                                              onClick={() => removeSplit(index)}
                                              className="p-2.5 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition-colors"
                                            >
                                              <Trash2 size={16} />
                                            </button>
                                          </div>
                                        ))}
                                        
                                        <button
                                          type="button"
                                          onClick={addSplit}
                                          className="w-full text-sm font-bold text-mcsystem-600 bg-mcsystem-50 border border-mcsystem-200 rounded-lg py-2 hover:bg-mcsystem-100 transition-colors flex items-center justify-center"
                                        >
                                          <Plus size={14} className="mr-2" /> Adicionar Divisão
                                        </button>

                                        <div className="pt-3 border-t border-gray-200 space-y-2 text-xs font-medium">
                                          <div className="flex justify-between">
                                            <span className="text-gray-500">Total do Lançamento:</span>
                                            <span className="text-gray-800 font-bold">R$ {(newRecord.amount || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</span>
                                          </div>
                                          <div className="flex justify-between">
                                            <span className="text-gray-500">Total Dividido:</span>
                                            <span className="text-gray-800 font-bold">R$ {(newRecord.split_revenue || []).reduce((sum, s) => sum + (Number(s.amount) || 0), 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</span>
                                          </div>
                                          <div className={`flex justify-between p-2 rounded-md ${((newRecord.amount || 0) - (newRecord.split_revenue || []).reduce((sum, s) => sum + (Number(s.amount) || 0), 0)) !== 0 ? 'bg-red-50' : 'bg-green-50'}`}>
                                            <span className={`font-bold ${((newRecord.amount || 0) - (newRecord.split_revenue || []).reduce((sum, s) => sum + (Number(s.amount) || 0), 0)) !== 0 ? 'text-red-700' : 'text-green-700'}`}>Restante a dividir:</span>
                                            <span className={`font-black ${((newRecord.amount || 0) - (newRecord.split_revenue || []).reduce((sum, s) => sum + (Number(s.amount) || 0), 0)) !== 0 ? 'text-red-700' : 'text-green-700'}`}>R$ {((newRecord.amount || 0) - (newRecord.split_revenue || []).reduce((sum, s) => sum + (Number(s.amount) || 0), 0)).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</span>
                                          </div>
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                )}
                                
                                <div className="p-4 bg-gray-50/70 rounded-xl border border-gray-100">
                                    <label className="block text-xs font-bold text-gray-500 uppercase tracking-wide mb-2.5">Parcelamento / Recorrência</label>
                                    <div className="grid grid-cols-2 gap-4">
                                        <div><label className="text-xs font-medium">Nº de Parcelas</label><input type="number" disabled={!!editingTransactionId} min="1" value={installmentCount} onChange={e => setInstallmentCount(Number(e.target.value))} className="w-full mt-1 px-3 py-2 border border-gray-200 rounded-lg text-sm"/></div>
                                        <div><label className="text-xs font-medium">Distribuição do Valor</label><select disabled={!!editingTransactionId} value={amountDistribution} onChange={e => setAmountDistribution(e.target.value as any)} className="w-full mt-1 px-3 py-2 border border-gray-200 rounded-lg text-sm bg-white"><option value="TOTAL">Dividir valor total nas parcelas</option><option value="RECURRING">Repetir valor em cada parcela</option></select></div>
                                    </div>
                                </div>
                                {installmentsPreview.length > 1 && !editingTransactionId && (
                                    <div className="p-4 bg-blue-50/30 rounded-xl border border-blue-100 text-xs">
                                        <h4 className="font-bold text-blue-800 mb-2">Prévia das Parcelas (Editável)</h4>
                                        {/* Headers */}
                                        <div className="grid grid-cols-12 gap-2 text-[10px] font-bold text-gray-500 px-1 pb-1 mb-1 border-b border-blue-100">
                                            <div className="col-span-1">#</div>
                                            <div className="col-span-6">Data</div>
                                            <div className="col-span-5 text-right">Valor</div>
                                        </div>
                                        <div className="max-h-36 overflow-y-auto space-y-2 pr-2">
                                            {installmentsPreview.map((inst, i) => (
                                                <div key={i} className="grid grid-cols-12 gap-2 items-center text-xs">
                                                    <span className="col-span-1 text-center font-mono text-gray-500">{i + 1})</span>
                                                    <div className="col-span-6">
                                                        <input 
                                                            type="date"
                                                            value={inst.dueDate}
                                                            onChange={e => handleUpdateInstallmentPreview(i, 'dueDate', e.target.value)}
                                                            className="w-full border border-gray-200 rounded px-1.5 py-1 text-xs focus:ring-1 focus:ring-blue-500 outline-none"
                                                        />
                                                    </div>
                                                    <div className="col-span-5 relative">
                                                        <span className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400 text-xs">R$</span>
                                                        <input
                                                            type="number"
                                                            step="0.01"
                                                            value={inst.amount}
                                                            onChange={e => handleUpdateInstallmentPreview(i, 'amount', e.target.value)}
                                                            className="w-full border border-gray-200 rounded pl-7 pr-1.5 py-1 text-xs text-right font-bold focus:ring-1 focus:ring-blue-500 outline-none"
                                                        />
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Footer */}
                        <div className="p-6 border-t border-gray-100 flex justify-end gap-3 bg-gray-50/50 rounded-b-2xl">
                            <button type="button" onClick={() => setIsModalOpen(false)} className="px-4 py-2.5 text-gray-600 hover:bg-gray-200 rounded-lg text-sm font-bold">Cancelar</button>
                            <button type="submit" className="px-6 py-2.5 bg-mcsystem-900 text-white rounded-lg hover:bg-mcsystem-800 font-bold flex items-center shadow-lg transition-all transform hover:scale-105"><Save size={18} className="mr-2"/> Salvar Lançamento</button>
                        </div>
                    </form>
                </div>
            </div>
        )}

        {isNewRevenueTypeModalOpen && (<div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[110]"><div className="bg-white rounded-xl shadow-lg w-full max-w-sm p-6"><h3 className="font-bold mb-4">Novo Tipo de Receita</h3><form onSubmit={handleSaveNewRevenueType}><input autoFocus value={newRevenueTypeName} onChange={e => setNewRevenueTypeName(e.target.value)} className="w-full border p-2 rounded mb-4" placeholder="Ex: Venda de Produto"/><div className="flex justify-end gap-2"><button type="button" onClick={() => setIsNewRevenueTypeModalOpen(false)}>Cancelar</button><button type="submit" className="bg-mcsystem-500 text-white px-4 py-2 rounded">Salvar</button></div></form></div></div>)}
        {isNewBankModalOpen && (<div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[110]"><div className="bg-white rounded-xl shadow-lg w-full max-w-sm p-6"><h3 className="font-bold mb-4">Nova Conta Bancária</h3><form onSubmit={handleSaveNewBank} className="space-y-3"><input autoFocus value={newBankData.name} onChange={e => setNewBankData({...newBankData, name: e.target.value})} className="w-full border p-2 rounded" placeholder="Nome do Banco"/><div className="grid grid-cols-2 gap-2"><input value={newBankData.agency} onChange={e => setNewBankData({...newBankData, agency: e.target.value})} className="w-full border p-2 rounded" placeholder="Agência"/><input value={newBankData.account} onChange={e => setNewBankData({...newBankData, account: e.target.value})} className="w-full border p-2 rounded" placeholder="Conta"/></div><div className="flex justify-end gap-2 pt-2"><button type="button" onClick={() => setIsNewBankModalOpen(false)}>Cancelar</button><button type="submit" className="bg-mcsystem-500 text-white px-4 py-2 rounded">Salvar</button></div></form></div></div>)}
        {renomear && (
          <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[110]" onClick={() => setRenomear(null)}>
            <div className="bg-white rounded-xl shadow-lg w-full max-w-md p-6" onClick={e => e.stopPropagation()}>
              <h3 className="font-bold mb-1">Renomear {renomear.tipo === 'c' ? 'cliente' : 'fornecedor'}</h3>
              <p className="text-sm text-gray-500 mb-4">
                Vale para todos os lançamentos {renomear.tipo === 'c' ? 'deste cliente' : 'deste fornecedor'}. O cadastro no Asaas não muda.
              </p>
              <form onSubmit={salvarNovoNome} className="space-y-3">
                <input autoFocus value={renomear.nome} onChange={e => setRenomear({ ...renomear, nome: e.target.value })}
                  className="w-full border border-gray-200 p-2.5 rounded-lg" placeholder="Nome pelo qual vocês conhecem" />
                <div className="flex justify-end gap-2 pt-2">
                  <button type="button" onClick={() => setRenomear(null)} className="px-3 py-2 text-gray-600 hover:bg-gray-100 rounded-lg">Cancelar</button>
                  <button type="submit" className="bg-mcsystem-500 text-white px-4 py-2 rounded-lg font-semibold">Salvar nome</button>
                </div>
              </form>
            </div>
          </div>
        )}
        {isNewCompanyModalOpen && (<div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[110]"><div className="bg-white rounded-xl shadow-lg w-full max-w-sm p-6"><h3 className="font-bold mb-4">Novo Cliente/Fornecedor</h3><form onSubmit={handleSaveNewCompany} className="space-y-3"><input autoFocus value={newCompanyData.name} onChange={e => setNewCompanyData({...newCompanyData, name: e.target.value})} className="w-full border p-2 rounded" placeholder="Nome da Empresa"/><div className="flex justify-end gap-2 pt-2"><button type="button" onClick={() => setIsNewCompanyModalOpen(false)}>Cancelar</button><button type="submit" className="bg-mcsystem-500 text-white px-4 py-2 rounded">Salvar</button></div></form></div></div>)}
        {isNewRubricModalOpen && (<div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[110]"><div className="bg-white rounded-xl shadow-lg w-full max-w-sm p-6"><h3 className="font-bold mb-4">Nova Rubrica (Plano de Contas)</h3><form onSubmit={handleSaveNewRubric} className="space-y-3"><select value={newRubricData.centerCode} onChange={e => setNewRubricData({...newRubricData, centerCode: e.target.value})} className="w-full border p-2 rounded bg-white"><option value="">Selecione o Grupo</option>{uniqueCenters.map(c => <option key={c.code} value={c.code}>{c.name}</option>)}</select><input autoFocus value={newRubricData.rubricName} onChange={e => setNewRubricData({...newRubricData, rubricName: e.target.value})} className="w-full border p-2 rounded" placeholder="Nome da Rubrica"/><div className="flex justify-end gap-2 pt-2"><button type="button" onClick={() => setIsNewRubricModalOpen(false)}>Cancelar</button><button type="submit" className="bg-mcsystem-500 text-white px-4 py-2 rounded">Salvar</button></div></form></div></div>)}

        {isCOAModalOpen && (
            <div className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-[110] p-4 backdrop-blur-sm">
                <div className="bg-white rounded-xl shadow-xl w-full max-w-md animate-in zoom-in-95">
                    <div className="p-4 border-b flex justify-between items-center">
                        <h3 className="font-bold">Novo Item no Plano de Contas</h3>
                        <button onClick={() => { setIsCOAModalOpen(false); setCoaFormData({}); }}><X size={20}/></button>
                    </div>
                    <form onSubmit={handleSaveCOA} className="p-6 space-y-4">
                        <div className="flex bg-gray-100 p-1 rounded-lg">
                            <button type="button" onClick={() => { setCoaFormType('classification'); setCoaFormData({}); }} className={`flex-1 py-1 text-xs font-bold rounded ${coaFormType === 'classification' ? 'bg-white shadow' : ''}`}>Classificação</button>
                            <button type="button" onClick={() => { setCoaFormType('group'); setCoaFormData({}); }} className={`flex-1 py-1 text-xs font-bold rounded ${coaFormType === 'group' ? 'bg-white shadow' : ''}`}>Grupo</button>
                            <button type="button" onClick={() => { setCoaFormType('rubric'); setCoaFormData({}); setSelectedClassificationForCascading(''); }} className={`flex-1 py-1 text-xs font-bold rounded ${coaFormType === 'rubric' ? 'bg-white shadow' : ''}`}>Rubrica</button>
                        </div>
                        
                        {coaFormType === 'classification' && (
                            <div className="space-y-4 animate-in fade-in">
                                <div>
                                    <label className="text-sm font-medium text-gray-700">Nome da Nova Classificação</label>
                                    <input required value={coaFormData.classificationName || ''} onChange={e => setCoaFormData({ ...coaFormData, classificationName: e.target.value })} placeholder="Ex: INVESTIMENTOS" className="w-full border p-2 rounded mt-1"/>
                                </div>
                                <div>
                                    <label className="text-sm font-medium text-gray-700">Nome do Primeiro Grupo <span className="text-gray-400 font-normal">(Opcional)</span></label>
                                    <input value={coaFormData.groupName || ''} onChange={e => setCoaFormData({ ...coaFormData, groupName: e.target.value })} placeholder="Padrão: GERAL" className="w-full border p-2 rounded mt-1"/>
                                </div>
                                <div>
                                    <label className="text-sm font-medium text-gray-700">Nome da Primeira Rubrica <span className="text-gray-400 font-normal">(Opcional)</span></label>
                                    <input value={coaFormData.rubricName || ''} onChange={e => setCoaFormData({ ...coaFormData, rubricName: e.target.value })} placeholder="Padrão: OUTRAS DE..." className="w-full border p-2 rounded mt-1"/>
                                </div>
                            </div>
                        )}
                        {coaFormType === 'group' && (
                            <div className="space-y-4 animate-in fade-in">
                                <div>
                                    <label className="text-sm font-medium text-gray-700">Vincular à Classificação</label>
                                    <select required value={coaFormData.classificationCode || ''} onChange={e => setCoaFormData({ ...coaFormData, classificationCode: e.target.value })} className="w-full border p-2 rounded bg-white mt-1">
                                        <option value="">Selecione a Classificação-Mãe</option>
                                        {uniqueClassifications.map(c => <option key={c.key} value={c.key}>{c.code} - {c.name}</option>)}
                                    </select>
                                </div>
                                <div>
                                    <label className="text-sm font-medium text-gray-700">Nome do Novo Grupo</label>
                                    <input required value={coaFormData.groupName || ''} onChange={e => setCoaFormData({ ...coaFormData, groupName: e.target.value })} placeholder="Ex: MARKETING" className="w-full border p-2 rounded mt-1"/>
                                </div>
                                <div>
                                    <label className="text-sm font-medium text-gray-700">Nome da Primeira Rubrica <span className="text-gray-400 font-normal">(Opcional)</span></label>
                                    <input value={coaFormData.rubricName || ''} onChange={e => setCoaFormData({ ...coaFormData, rubricName: e.target.value })} placeholder="Padrão: OUTRAS DE..." className="w-full border p-2 rounded mt-1"/>
                                </div>
                            </div>
                        )}
                        {coaFormType === 'rubric' && (
                            <div className="space-y-4 animate-in fade-in">
                                <div>
                                    <label className="text-sm font-medium text-gray-700">Classificação</label>
                                    <select required value={selectedClassificationForCascading} onChange={e => { setSelectedClassificationForCascading(e.target.value); setCoaFormData({ ...coaFormData, centerCode: '' }); }} className="w-full border p-2 rounded bg-white mt-1">
                                        <option value="">Selecione a Classificação</option>
                                        {uniqueClassifications.map(c => <option key={c.key} value={c.key}>{c.code} - {c.name}</option>)}
                                    </select>
                                </div>
                                <div>
                                    <label className="text-sm font-medium text-gray-700">Grupo</label>
                                    <select required value={coaFormData.centerCode || ''} onChange={e => setCoaFormData({ ...coaFormData, centerCode: e.target.value })} className="w-full border p-2 rounded bg-white mt-1" disabled={!selectedClassificationForCascading}>
                                        <option value="">Selecione o Grupo</option>
                                        {uniqueCenters.filter(c => c.classificationKey === selectedClassificationForCascading).map(c => <option key={c.code} value={c.code}>{c.code} - {c.name}</option>)}
                                    </select>
                                </div>
                                <div>
                                    <label className="text-sm font-medium text-gray-700">Nome da Nova Rubrica</label>
                                    <input required value={coaFormData.rubricName || ''} onChange={e => setCoaFormData({ ...coaFormData, rubricName: e.target.value })} placeholder="Ex: ANÚNCIOS ONLINE" className="w-full border p-2 rounded mt-1"/>
                                </div>
                            </div>
                        )}
                        
                        <div className="flex justify-end gap-2 pt-2">
                            <button type="button" onClick={() => setIsCOAModalOpen(false)} className="px-4 py-2 text-gray-600 hover:bg-gray-100 rounded">Cancelar</button>
                            <button type="submit" className="bg-mcsystem-500 hover:bg-mcsystem-400 text-white px-4 py-2 rounded font-bold">Salvar Item</button>
                        </div>
                    </form>
                </div>
            </div>
        )}
    </div>
  );
};