// Conferência dos pagamentos feitos pelo sistema (PIX, TED, copia-e-cola).
// Usado pelo asaas-webhook e pelo asaas-sync. Só funções puras, para terem
// teste em src/lib/__tests__/pagamentos.test.ts.

const soLetras = (s?: unknown) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const centavos = (v: unknown) => Math.round((Number(v) || 0) * 100);
const dias = (de: string, ate: string) =>
  Math.round((Date.parse(ate.slice(0, 10)) - Date.parse(de.slice(0, 10))) / 86400000);

/**
 * Data sem hora. O Asaas manda a data da transferência como
 * "2026-12-07 09:04:44", e gravada assim ela passa por "depois de hoje" em
 * qualquer comparação de texto com "2026-12-07".
 */
export const soData = (v?: unknown) => String(v ?? '').slice(0, 10);

export interface PedidoPixQr {
  id: string;
  value: number | string;
  created_at?: string | null;
  record_description?: string | null;
  description?: string | null;
  [campo: string]: unknown;
}

export interface TransferenciaAsaas {
  id?: string;
  value?: number | string;
  description?: string | null;
}

const JANELA_RECEM_CRIADA = 15 * 60 * 1000;

/**
 * Qual pedido de PIX copia-e-cola corresponde a esta transferência do Asaas.
 *
 * O copia-e-cola é pago em /pix/qrCodes/pay, que não aceita externalReference
 * e devolve um id que NÃO é o da transferência que o Asaas avisa depois. Sem
 * este casamento a baixa nunca chegava: o lançamento ficava pendente e o
 * débito entrava de novo pelo extrato, como linha a classificar.
 *
 * Casa pelo valor e pela descrição (o Asaas tira a barra: "(4/4)" chega como
 * "(44)"). No aviso de criação, que vem segundos depois do pedido, também
 * vale o pedido de mesmo valor feito nos últimos minutos.
 * `pedidos` são só os que ainda esperam desfecho.
 */
export function casarPedidoPixQr<P extends PedidoPixQr>(
  pedidos: P[],
  transfer: TransferenciaAsaas,
  agora: number,
  recemCriada: boolean,
): P | null {
  const valor = centavos(transfer?.value);
  if (!valor) return null;

  const maisNovoPrimeiro = (a: P, b: P) => Date.parse(b.created_at || '') - Date.parse(a.created_at || '');
  const mesmoValor = pedidos.filter((p) => centavos(p.value) === valor).sort(maisNovoPrimeiro);
  if (!mesmoValor.length) return null;

  const descricao = soLetras(transfer.description);
  const porDescricao = mesmoValor.find((p) => {
    const d = soLetras(p.record_description || p.description);
    if (d.length < 6 || descricao.length < 6) return false;
    return d === descricao || d.startsWith(descricao) || descricao.startsWith(d);
  });
  if (porDescricao) return porDescricao;

  if (!recemCriada) return null;
  return mesmoValor.find((p) => {
    const idade = agora - Date.parse(p.created_at || '');
    return Number.isFinite(idade) && idade >= -60_000 && idade <= JANELA_RECEM_CRIADA;
  }) || null;
}

export interface LinhaExtrato {
  id: string;
  value: number | string;
  date: string;
  type?: string | null;
  description?: string | null;
  transferId?: string | null;
  paymentId?: string | null;
}

export type Devolucao = 'DEBITO' | 'ESTORNO';

/** Categoria dos dois lados de uma transferência devolvida. */
export const CATEGORIA_DEVOLUCAO = 'TRANSFERÊNCIA DEVOLVIDA';

/**
 * Transferências que o Asaas debitou e devolveu (PIX rejeitado depois de sair).
 *
 * O extrato traz duas linhas: o débito e o estorno. A despesa não foi paga,
 * então nenhuma das duas pode dar baixa em lançamento. Antes, o débito era
 * ligado ao lançamento (que voltara a ficar sem transferência) e o estorno
 * entrava solto: quando o pagamento era refeito, o saldo do sistema ficava
 * acima do Asaas no valor da transferência.
 *
 * O débito é reconhecido pelo id de uma transferência que o sistema sabe que
 * falhou. O estorno, pelo mesmo id ou por ser um estorno de mesmo valor até
 * três dias depois de um desses débitos (um para um).
 * Devolve o papel de cada linha, pelo id dela no extrato.
 */
export function devolucoesDoExtrato(
  extrato: LinhaExtrato[],
  transferenciasQueFalharam: Set<string>,
): Map<string, Devolucao> {
  const out = new Map<string, Devolucao>();
  const linhas = (extrato || []).filter((t) => t?.id && !String(t.type || '').includes('FEE'));
  const daFalha = (t: LinhaExtrato) => !!t.transferId && transferenciasQueFalharam.has(t.transferId);
  const porData = (a: LinhaExtrato, b: LinhaExtrato) => String(a.date).localeCompare(String(b.date));

  const debitos = linhas.filter((t) => daFalha(t) && centavos(t.value) < 0).sort(porData);
  for (const d of debitos) out.set(d.id, 'DEBITO');

  const semEstorno = new Set(debitos.map((d) => d.id));
  const ehEstorno = (t: LinhaExtrato) =>
    /estorno|devolu/i.test(String(t.description || '')) || /REFUND|REVERSAL/i.test(String(t.type || ''));
  const creditos = linhas.filter((t) => centavos(t.value) > 0 && !t.paymentId && (daFalha(t) || ehEstorno(t))).sort(porData);

  for (const e of creditos) {
    const par = debitos.find((d) => {
      if (!semEstorno.has(d.id) || centavos(d.value) !== -centavos(e.value)) return false;
      if (e.transferId && d.transferId) return e.transferId === d.transferId;
      const depois = dias(String(d.date), String(e.date));
      return depois >= 0 && depois <= 3;
    });
    if (!par) continue;
    semEstorno.delete(par.id);
    out.set(e.id, 'ESTORNO');
  }
  return out;
}

/** Rubrica dos repasses ao credor dos acordos (plano de contas da MirAI). */
export const RUBRICA_REPASSE_CREDOR = 'coa_repasse_credor';

/**
 * Para quem foi a saída, pela descrição do extrato do Asaas
 * ("Transação via Pix com chave para LUNICA ODONTOLOGIA LTDA" → "lunicaodontologialtda").
 * Vazio quando a descrição não diz o destinatário.
 */
export function destinatarioDoExtrato(descricao?: unknown): string {
  const m = String(descricao ?? '').match(/\spara\s+(.+)$/i);
  const nome = m ? soLetras(m[1]) : '';
  return nome.length >= 3 ? nome : '';
}

/**
 * Credores dos acordos: quem já recebeu um repasse classificado.
 * `descricoes` são as dos lançamentos já na rubrica de repasse ao credor.
 */
export function credoresDosRepasses(descricoes: unknown[]): Set<string> {
  return new Set(descricoes.map(destinatarioDoExtrato).filter(Boolean));
}

/**
 * A saída do extrato é repasse ao credor quando vai para alguém que já
 * recebeu repasse antes. O primeiro repasse a um credor novo é classificado
 * na tela; dali em diante os dele entram classificados.
 */
export function ehRepasseAoCredor(linha: Pick<LinhaExtrato, 'value' | 'description'>, credores: Set<string>): boolean {
  if ((Number(linha.value) || 0) >= 0) return false;
  const destino = destinatarioDoExtrato(linha.description);
  return !!destino && credores.has(destino);
}
