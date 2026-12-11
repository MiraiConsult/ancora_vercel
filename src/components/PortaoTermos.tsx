'use client'
/**
 * Portão dos Termos de Uso da MC Castro — peça única, sem dependência além do React
 * e do cliente Supabase que o sistema já tem. Embrulha a parte logada do sistema:
 *
 *   <PortaoTermos supabase={supabase} schema="hub" userId={user.id} nome={nome}
 *                 sistema="clinicahuk" cor="#2f6fc4">
 *     ...telas logadas...
 *   </PortaoTermos>
 *
 * schema="hub"    → sistema que usa o login do Hub (Supabase evrkowxyujyrtnzwadjf):
 *                   chama hub.termos_situacao / hub.termos_aceitar. O aceite vale para
 *                   todos os sistemas do Hub; admin do Hub é isento.
 * schema="public" → sistema com Supabase próprio, depois de aplicar termos-proprio.sql.
 *
 * Se a consulta falhar (rede, função ausente), deixa entrar: a pergunta volta no
 * próximo acesso. Ninguém fica trancado por erro nosso.
 */
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'

const TERMOS = 'https://hub.mccastro.com.br/termos'
const PRIVACIDADE = 'https://hub.mccastro.com.br/privacidade'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Cliente = any

type Situacao = 'conferindo' | 'aceito' | 'pendente'
const aceitosNestaAba = new Set<string>()

function rpc(supabase: Cliente, schema: 'hub' | 'public', fn: string, args?: Record<string, unknown>) {
  const c = schema === 'public' ? supabase : supabase.schema(schema)
  return c.rpc(fn, args)
}

interface Props {
  supabase: Cliente
  schema: 'hub' | 'public'
  /** null/undefined enquanto não há login: o portão só deixa passar. */
  userId: string | null | undefined
  nome?: string | null
  /** Identifica de onde veio o aceite: 'clinicahuk', 'rr-sistema'... */
  sistema: string
  cor?: string
  children: ReactNode
}

export function PortaoTermos({ supabase, schema, userId, nome, sistema, cor = '#2f6fc4', children }: Props) {
  const [estado, setEstado] = useState<{ de: string; s: Situacao } | null>(null)

  useEffect(() => {
    if (!userId || aceitosNestaAba.has(userId)) return
    let vivo = true
    Promise.resolve(rpc(supabase, schema, 'termos_situacao'))
      .then(({ data, error }: { data: unknown; error: { message: string } | null }) => {
        if (!vivo) return
        if (error || !data) {
          if (error) console.warn('termos_situacao', error.message)
          setEstado({ de: userId, s: 'aceito' })
          return
        }
        const ok = Boolean((data as { aceito?: boolean }).aceito)
        if (ok) aceitosNestaAba.add(userId)
        setEstado({ de: userId, s: ok ? 'aceito' : 'pendente' })
      })
      .catch(() => vivo && setEstado({ de: userId, s: 'aceito' }))
    return () => {
      vivo = false
    }
  }, [supabase, schema, userId])

  const s: Situacao =
    !userId || aceitosNestaAba.has(userId) ? 'aceito' : estado?.de === userId ? estado.s : 'conferindo'

  if (s === 'aceito') return <>{children}</>
  if (s === 'conferindo') return <div style={{ minHeight: '100vh', background: '#f4f6fa' }} />
  return (
    <Formulario
      supabase={supabase}
      schema={schema}
      nome={nome}
      sistema={sistema}
      cor={cor}
      onAceito={() => {
        aceitosNestaAba.add(userId!)
        setEstado({ de: userId!, s: 'aceito' })
      }}
    />
  )
}

function Formulario({
  supabase, schema, nome, sistema, cor, onAceito,
}: { supabase: Cliente; schema: 'hub' | 'public'; nome?: string | null; sistema: string; cor: string; onAceito: () => void }) {
  const [nomeDigitado, setNomeDigitado] = useState(nome && !/^admin/i.test(nome) ? nome : '')
  const [li, setLi] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [salvando, setSalvando] = useState(false)

  async function enviar(e: FormEvent) {
    e.preventDefault()
    setErro(null)
    if (nomeDigitado.trim().length < 3) return setErro('Escreva o seu nome completo.')
    if (!li) return setErro('Marque que leu e aceita os Termos de Uso e a Política de Privacidade.')
    setSalvando(true)
    const { error } = await rpc(supabase, schema, 'termos_aceitar', {
      p_nome: nomeDigitado.trim(),
      p_user_agent: navigator.userAgent,
      p_sistema: sistema,
    })
    setSalvando(false)
    if (error) return setErro('Não deu para gravar o aceite. Tente de novo em instantes.')
    onAceito()
  }

  const fonte = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 20, background: 'linear-gradient(160deg,#eaf0f9,#f4f6fa)', fontFamily: fonte, color: '#14213d' }}>
      <form onSubmit={enviar} style={{ width: '100%', maxWidth: 430, background: '#fff', borderRadius: 20, padding: 30, boxShadow: '0 18px 50px rgba(20,33,61,.10)' }}>
        <div style={{ width: 52, height: 52, borderRadius: 14, background: cor + '1a', display: 'grid', placeItems: 'center', marginBottom: 16 }}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke={cor} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg>
        </div>
        <h1 style={{ fontSize: 21, margin: '0 0 8px' }}>Termos de Uso</h1>
        <p style={{ fontSize: 14, lineHeight: 1.6, color: '#5b6478', margin: '0 0 18px' }}>
          Para continuar, leia e aceite os{' '}
          <a href={TERMOS} target="_blank" rel="noopener" style={{ color: cor }}>Termos de Uso</a> e a{' '}
          <a href={PRIVACIDADE} target="_blank" rel="noopener" style={{ color: cor }}>Política de Privacidade</a> dos
          sistemas MC Castro. Os sistemas são de uso exclusivo da sua empresa: é proibido copiar, reproduzir,
          mostrar a terceiros ou fazer engenharia reversa das telas, dos painéis e do código.
        </p>
        <label style={{ display: 'block', fontSize: 12.5, fontWeight: 600, marginBottom: 6 }}>Seu nome completo</label>
        <input
          value={nomeDigitado}
          onChange={(e) => setNomeDigitado(e.target.value)}
          autoComplete="name"
          style={{ width: '100%', boxSizing: 'border-box', height: 44, borderRadius: 12, border: '1px solid #dde2ea', padding: '0 14px', fontSize: 15, fontFamily: fonte, outline: 'none' }}
        />
        <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 13.5, lineHeight: 1.5, margin: '16px 0', cursor: 'pointer' }}>
          <input type="checkbox" checked={li} onChange={(e) => setLi(e.target.checked)} style={{ marginTop: 3 }} />
          <span>Li e aceito os Termos de Uso e a Política de Privacidade, em meu nome e em nome da empresa que represento.</span>
        </label>
        {erro && <div style={{ background: '#fdecec', color: '#a12a2a', borderRadius: 10, padding: '10px 12px', fontSize: 13, marginBottom: 12 }}>{erro}</div>}
        <button type="submit" disabled={salvando} style={{ width: '100%', height: 46, border: 0, borderRadius: 12, background: cor, color: '#fff', fontSize: 15, fontWeight: 700, cursor: 'pointer', opacity: salvando ? 0.7 : 1, fontFamily: fonte }}>
          {salvando ? 'Gravando...' : 'Aceitar e entrar'}
        </button>
        <button type="button" onClick={() => void supabase.auth.signOut()} style={{ display: 'block', margin: '14px auto 0', background: 'none', border: 0, color: '#6b7488', fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: fonte }}>
          Sair
        </button>
      </form>
    </div>
  )
}
