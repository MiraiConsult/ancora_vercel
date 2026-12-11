import { supabase } from '../lib/supabaseClient';
import { RepassesKaivaa } from '../lib/repassesMdt';

/** Repasses do MDT, lidos do Kaivaa pela função 'kaivaa-repasses' (a chave fica no servidor). */
export async function buscarRepassesMdt(): Promise<RepassesKaivaa> {
  const { data, error } = await supabase.functions.invoke('kaivaa-repasses', { body: {} });
  if (error) {
    let message = error.message || 'Erro ao buscar os repasses no Kaivaa.';
    try {
      const j = await (error as any).context?.json?.();
      if (j?.error) message = j.error;
    } catch { /* ignore */ }
    throw new Error(message);
  }
  if (!data || data.success === false) throw new Error(data?.error || 'Erro ao buscar os repasses no Kaivaa.');
  return data as RepassesKaivaa;
}
