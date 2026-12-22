/**
 * O supabase-js não lança exceção quando o banco recusa uma gravação: ele
 * devolve `{ error }`. Um `await supabase.from(...).insert(...)` sem ler esse
 * campo — ou dentro de um try/catch — passa reto, a tela mostra o lançamento
 * como salvo e ele some no F5.
 *
 * Toda gravação feita direto pela tela passa por aqui: a falha vira aviso e
 * quem chamou recebe `false` para desfazer o que já tinha mostrado.
 */
type Resultado = { error: { message?: string } | null };

export async function gravar(
  operacao: PromiseLike<Resultado>,
  oQue: string,
  avisar: (mensagem: string) => void = (m) => alert(m),
): Promise<boolean> {
  let detalhe = '';
  try {
    const { error } = await operacao;
    if (!error) return true;
    detalhe = error.message || '';
  } catch (e) {
    // Rede fora do ar e afins: aí sim vem como exceção.
    detalhe = (e as Error)?.message || String(e);
  }
  console.error(`Falha ao ${oQue}:`, detalhe);
  avisar(`Não foi possível ${oQue}. Nada foi gravado.${detalhe ? `\n\nDetalhe: ${detalhe}` : ''}`);
  return false;
}

/** Aviso para a gravação que não deu erro mas também não alterou nenhuma linha. */
export const SEM_LINHA_ALTERADA =
  'O registro não foi encontrado: ele pode ter sido apagado, ou a sessão trocou de empresa. Recarregue a página.';

const comparavel = (v: unknown) => (v === undefined || v === '' ? null : v);

/**
 * O que mudou de `antes` para `depois`, para mandar ao banco só isso.
 *
 * Gravar a linha inteira a partir do que está na tela desfaz o que o sync ou o
 * webhook mudaram enquanto o formulário estava aberto. Campo que veio
 * `undefined` não é mandado (é assim que o JSON já funciona); vazio e nulo são
 * a mesma coisa (o banco guarda vazio como nulo).
 */
export function camposAlterados<T extends Record<string, any>>(antes: Partial<T>, depois: Partial<T>): Partial<T> {
  const mudou: Record<string, unknown> = {};
  for (const [campo, valor] of Object.entries(depois)) {
    if (valor === undefined) continue;
    if (JSON.stringify(comparavel(valor)) !== JSON.stringify(comparavel((antes as any)[campo]))) mudou[campo] = valor;
  }
  return mudou as Partial<T>;
}
