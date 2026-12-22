import { ChartOfAccount, FinancialRecord, Product, RevenueType } from '../types';
import { abateDespesa, rubricasDeDespesa } from './abateDespesa';
import { RUBRICA_REPASSE_CREDOR, paraDRE } from './acordoDRE';
import { dataDoLancamento } from './dataLancamento';
import { ItemMensageria, RUBRICA_ENTRADA, RUBRICA_SAIDA } from './mensageria';

/**
 * O DRE Gerencial, como função pura: a tela do DRE e o Fechamento do mês usam
 * esta mesma conta, para os números nunca divergirem.
 */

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
export const chaveClassificacao = (code: string, name: string) => `${code}|${name}`;

export interface Classificacao { key: string; code: string; name: string }
export interface Centro {
  code: string; name: string;
  classificationCode: string; classificationName: string; classificationKey: string;
}

export function classificacoesDoPlano(contas: ChartOfAccount[]): Classificacao[] {
  const map = new Map<string, { code: string; name: string }>();
  contas.forEach(c => {
    const k = chaveClassificacao(c.classificationCode, c.classificationName);
    if (!map.has(k)) map.set(k, { code: c.classificationCode, name: c.classificationName });
  });
  return Array.from(map.entries())
    .map(([key, v]) => ({ key, code: v.code, name: v.name }))
    .sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }) || a.name.localeCompare(b.name, 'pt-BR'));
}

export function centrosDoPlano(contas: ChartOfAccount[]): Centro[] {
  const map = new Map<string, { name: string; classificationCode: string; classificationName: string }>();
  contas.forEach(c => {
    if (!map.has(c.centerCode)) {
      map.set(c.centerCode, { name: c.centerName, classificationCode: c.classificationCode, classificationName: c.classificationName });
    }
  });
  return Array.from(map.entries())
    .map(([code, d]) => ({
      code, name: d.name,
      classificationCode: d.classificationCode,
      classificationName: d.classificationName,
      classificationKey: chaveClassificacao(d.classificationCode, d.classificationName),
    }))
    .sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }));
}

/** Produto Acordo: no DRE entra só a parte da Mirai (lib/acordoDRE). */
export const idsDoAcordo = (products: Product[]) =>
  new Set(products.filter(p => (p.name || '').trim().toLowerCase() === 'acordo').map(p => p.id));

export interface NoDRE {
  code: string;
  key?: string;
  name: string;
  type: 'CLASSIFICATION' | 'CENTER' | 'RUBRIC';
  mensageria?: boolean;
  values: Record<string, number>;
  prevValues: Record<string, number>;
  children?: NoDRE[];
}

export interface DRE {
  hierarchy: NoDRE[];
  primaryKeys: string[];
  compareKeys: string[];
  netResult: Record<string, number>;
  prevNetResult: Record<string, number>;
}

export interface EntradaDRE {
  /** Lançamentos já validados, com as renovações previstas (sem acordo nem repasse tratados). */
  records: FinancialRecord[];
  chartOfAccounts: ChartOfAccount[];
  products: Product[];
  revenueTypes: RevenueType[];
  itensMensageria: ItemMensageria[];
  /** Meses 'YYYY-MM' do período principal e do comparativo. */
  primaryKeys: string[];
  compareKeys?: string[];
}

export function montarDRE({
  records, chartOfAccounts, products, revenueTypes, itensMensageria, primaryKeys, compareKeys = [],
}: EntradaDRE): DRE {
  const rubricasDespesa = rubricasDeDespesa(chartOfAccounts);
  // Aporte, empréstimo, transferência entre contas e transferência devolvida
  // entram no caixa, não no resultado.
  const baseRecords = paraDRE(records.filter(r => !r.non_operating), idsDoAcordo(products));
  const hierarchy: NoDRE[] = []; const netResult: Record<string, number> = {}; const prevNetResult: Record<string, number> = {};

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

  const calculateValueForNode = (rubricIds: string[], keys: string[]) => {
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
  const revenueBuckets: { id: string | null; name: string }[] =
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
      vals[key] = baseRecords
        // Só receita: entrada em rubrica de despesa abate a despesa.
        .filter(r => r.amount > 0 && !abateDespesa(r, rubricasDespesa) && dataDoLancamento(r).startsWith(key))
        .reduce((acc, record) => acc + revenueShare(record, productId), 0);
    });
    return vals;
  };

  const centros = centrosDoPlano(chartOfAccounts);
  // Uma linha por classificação real (código + nome). Agrupar só pelo
  // código fundia CUSTO FIXO, CUSTO VARIÁVEL, INVESTIMENTOS e
  // NÃO-OPERACIONAIS num bloco único, com o nome do primeiro deles.
  let classifications = classificacoesDoPlano(chartOfAccounts);
  if (!classifications.some(c => c.code === '1')) {
    classifications = [{ key: '1|RECEITA OPERACIONAL', code: '1', name: 'RECEITA OPERACIONAL' }, ...classifications];
  }
  classifications.forEach(cls => {
    const clsCode = cls.code;
    const clsName = cls.name || `GRUPO ${clsCode}`;
    // `code` continua sendo o código real — é o que diz se a linha é
    // despesa. A chave composta vai à parte, para React e drill-down.
    const clsNode: NoDRE = { code: clsCode, key: cls.key, name: clsName, type: 'CLASSIFICATION', values: {}, prevValues: {}, children: [] };

    if (clsCode === '1' && revenueDim !== 'COA') { // Receita por Produto ou Tipo de Receita
      revenueBuckets.forEach(pb => {
        clsNode.children!.push({
          code: pb.id || 'SEM_PRODUTO', name: pb.name, type: 'RUBRIC',
          values: calculateValueForRevenueType(pb.id, primaryKeys), prevValues: calculateValueForRevenueType(pb.id, compareKeys),
        });
      });
    } else { // Despesas — e receitas de quem não usa produto — pelo plano de contas
      const centers = centros.filter(c => c.classificationKey === cls.key).map(c => c.code).sort();
      centers.forEach(centerCode => {
        const centerName = chartOfAccounts.find(c => c.centerCode === centerCode)?.centerName || 'Geral';
        const centerNode: NoDRE = { code: centerCode, name: centerName, type: 'CENTER', values: {}, prevValues: {}, children: [] };
        const rubrics = chartOfAccounts.filter(c => c.centerCode === centerCode)
          .sort((a, b) => a.rubricCode.localeCompare(b.rubricCode, undefined, { numeric: true }));
        rubrics.forEach(rubric => {
          // A entrada de mensageria some como linha: ela já está
          // descontada na de saída, que mostra só o gasto da Mirai.
          if (rubric.id === RUBRICA_ENTRADA) return;
          // Repasse ao credor também some: o acordo já entra só com os 20% da Mirai.
          if (rubric.id === RUBRICA_REPASSE_CREDOR) return;
          if (rubric.id === RUBRICA_SAIDA) {
            centerNode.children!.push({ code: rubric.rubricCode, name: 'MENSAGERIA E ADS', type: 'RUBRIC', mensageria: true,
              values: valoresMensageria(primaryKeys), prevValues: valoresMensageria(compareKeys) });
            return;
          }
          centerNode.children!.push({
            code: rubric.rubricCode, name: rubric.rubricName, type: 'RUBRIC',
            values: calculateValueForNode([rubric.id], primaryKeys), prevValues: calculateValueForNode([rubric.id], compareKeys),
          });
        });
        primaryKeys.forEach(k => { centerNode.values[k] = centerNode.children!.reduce((acc, child) => acc + (child.values[k] || 0), 0); });
        compareKeys.forEach(k => { centerNode.prevValues[k] = centerNode.children!.reduce((acc, child) => acc + (child.prevValues[k] || 0), 0); });
        clsNode.children!.push(centerNode);
      });
    }

    primaryKeys.forEach(k => { clsNode.values[k] = clsNode.children!.reduce((acc, child) => acc + (child.values[k] || 0), 0); });
    compareKeys.forEach(k => { clsNode.prevValues[k] = clsNode.children!.reduce((acc, child) => acc + (child.prevValues[k] || 0), 0); });
    hierarchy.push(clsNode);
  });
  primaryKeys.forEach(k => { netResult[k] = hierarchy.reduce((acc, cls) => acc + (cls.values[k] || 0), 0); });
  compareKeys.forEach(k => { prevNetResult[k] = hierarchy.reduce((acc, cls) => acc + (cls.prevValues[k] || 0), 0); });
  return { hierarchy, primaryKeys, compareKeys, netResult, prevNetResult };
}
