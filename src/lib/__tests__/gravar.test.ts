import { describe, expect, it, vi } from 'vitest';
import { gravar } from '../gravar';

describe('gravar — falha do banco não passa em silêncio', () => {
  it('devolve true e não avisa quando o banco aceitou', async () => {
    const avisar = vi.fn();
    expect(await gravar(Promise.resolve({ error: null }), 'salvar o lançamento', avisar)).toBe(true);
    expect(avisar).not.toHaveBeenCalled();
  });

  it('devolve false e avisa quando o banco recusou — o supabase não lança exceção', async () => {
    const avisar = vi.fn();
    const erro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ok = await gravar(Promise.resolve({ error: { message: 'new row violates row-level security policy' } }), 'salvar o lançamento', avisar);
    expect(ok).toBe(false);
    expect(avisar).toHaveBeenCalledOnce();
    expect(avisar.mock.calls[0][0]).toContain('Não foi possível salvar o lançamento');
    expect(avisar.mock.calls[0][0]).toContain('row-level security');
    erro.mockRestore();
  });

  it('devolve false e avisa quando a rede cai', async () => {
    const avisar = vi.fn();
    const erro = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await gravar(Promise.reject(new Error('Failed to fetch')), 'excluir o cliente', avisar)).toBe(false);
    expect(avisar.mock.calls[0][0]).toContain('Failed to fetch');
    erro.mockRestore();
  });
});
