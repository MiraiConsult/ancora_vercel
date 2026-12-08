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
