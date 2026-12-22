import { describe, expect, it, vi } from 'vitest';
import { camposAlterados, gravar } from '../gravar';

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

describe('camposAlterados — só vai ao banco o que mudou no formulário', () => {
  const naTela = { id: 'f1', description: 'Aluguel', amount: -100, status: 'Pendente', bankId: null as string | null, split_rubrics: [{ rubricId: 'a', amount: -100 }] };

  it('campo igual não é mandado: o status que o webhook mudou não é desfeito', () => {
    // O formulário foi aberto com "Pendente"; o usuário só trocou a descrição.
    expect(camposAlterados(naTela, { ...naTela, description: 'Aluguel de dezembro' }))
      .toEqual({ description: 'Aluguel de dezembro' });
  });

  it('nada mudou, nada a gravar', () => {
    expect(camposAlterados(naTela, { ...naTela })).toEqual({});
  });

  it('vazio e nulo são a mesma coisa; undefined não é mandado', () => {
    expect(camposAlterados(naTela, { ...naTela, bankId: '', paymentDate: undefined } as any)).toEqual({});
  });

  it('nulo explícito limpa o campo, e rateio é comparado pelo conteúdo', () => {
    expect(camposAlterados({ ...naTela, bankId: 'b1' }, { ...naTela, bankId: null })).toEqual({ bankId: null });
    expect(camposAlterados(naTela, { ...naTela, split_rubrics: [{ rubricId: 'a', amount: -100 }] })).toEqual({});
    expect(camposAlterados(naTela, { ...naTela, split_rubrics: [{ rubricId: 'b', amount: -100 }] }))
      .toEqual({ split_rubrics: [{ rubricId: 'b', amount: -100 }] });
  });
});
