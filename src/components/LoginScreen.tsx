
import React, { useState } from 'react';
import { User } from '../types';
import { ArrowRight, Loader2, WifiOff, AlertTriangle, Database, CheckCircle, LogIn, ArrowLeft, Building } from 'lucide-react';
import { supabase } from '../lib/supabaseClient';

interface LoginScreenProps {
  onLogin: (user: User) => void;
  onBack?: () => void;
  connectionStatus?: 'pending' | 'connected' | 'error' | 'missing_tables';
}

export const LoginScreen: React.FC<LoginScreenProps> = ({ onLogin, onBack, connectionStatus = 'pending' }) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  // Só entra quem já tem usuário: o cadastro aberto criava uma empresa nova
  // para qualquer pessoa. Usuário novo é convidado em Configurações.
  const handleAuthAction = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw error;
    } catch (err: any) {
      console.error("Erro auth:", err);
      let msg = err.message || err.error_description || '';
      if (msg === 'Invalid login credentials') msg = 'E-mail ou senha incorretos.';
      if (msg.includes('Email not confirmed')) msg = 'E-mail pendente de confirmação. Verifique sua caixa de entrada.';
      setError(msg || 'Erro ao processar. Tente novamente.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-100 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-4xl flex overflow-hidden animate-in zoom-in-95 duration-500">
        
        {/* LEFT PANEL */}
        <div className="hidden md:flex w-1/2 bg-mcsystem-900 text-white p-12 flex-col justify-between relative overflow-hidden">
          <div className="absolute top-0 right-0 -mr-24 -mt-24 w-64 h-64 bg-mcsystem-800 rounded-full opacity-50 blur-2xl"></div>
          <div className="absolute bottom-0 left-0 -ml-24 -mb-24 w-64 h-64 bg-mcsystem-500 rounded-full opacity-30 blur-2xl"></div>

          <div className="relative z-10">
            {onBack && <button onClick={onBack} className="flex items-center text-sm text-mcsystem-300 hover:text-white mb-8 transition-colors"><ArrowLeft size={16} className="mr-2"/> Voltar ao Site</button>}
            <div>
              <img src="/logo-white.png" alt="MirAI" className="h-10 w-auto" />
              <p className="font-display text-xs font-semibold text-mirai-lime mt-2 tracking-[0.2em] uppercase">Finance</p>
            </div>
            <h2 className="text-3xl font-bold mt-12 leading-tight">Solidez para o seu Crescimento.</h2>
            <p className="text-mcsystem-100 mt-4 opacity-80">Cobranças, pagamentos, caixa e resultado da MirAI num lugar só.</p>
          </div>
          <div className="relative z-10">
            <p className="text-xs text-mcsystem-300 opacity-60">&copy; {new Date().getFullYear()} MirAI Consult.</p>
          </div>
        </div>

        {/* RIGHT PANEL (FORM) */}
        <div className="w-full md:w-1/2 p-8 sm:p-12 flex flex-col justify-center">
            <h2 className="text-3xl font-bold text-mcsystem-900 mb-2">Acessar Plataforma</h2>
            <p className="text-gray-500 mb-8">Bem-vindo(a) de volta!</p>

            <form onSubmit={handleAuthAction} className="space-y-6">
                <div className="relative">
                  <label className="block text-xs font-bold text-gray-500 uppercase tracking-wide mb-1.5">E-mail de Acesso</label>
                  <input required type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="contato@suaempresa.com" className="w-full px-4 py-3 border border-gray-200 rounded-lg focus:ring-2 focus:ring-mcsystem-500 outline-none transition-all" />
                </div>
                <div className="relative">
                  <label className="block text-xs font-bold text-gray-500 uppercase tracking-wide mb-1.5">Senha</label>
                  <input required type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="••••••••" className="w-full px-4 py-3 border border-gray-200 rounded-lg focus:ring-2 focus:ring-mcsystem-500 outline-none transition-all" />
                </div>

                {error && <div className="bg-red-50 text-red-700 p-3 rounded-lg text-sm flex items-center"><AlertTriangle size={16} className="mr-2"/>{error}</div>}

                <button type="submit" disabled={loading} className="w-full bg-mcsystem-900 text-white py-4 rounded-lg font-bold text-lg hover:bg-mcsystem-800 transition-all shadow-xl shadow-mcsystem-900/20 flex items-center justify-center disabled:opacity-50">
                  {loading ? <Loader2 className="animate-spin" /> : 'Entrar'}
                  {!loading && <LogIn className="ml-2" size={20} />}
                </button>
            </form>

            <div className="mt-8 pt-6 border-t border-gray-100">
                <div className={`flex items-center justify-center space-x-2 px-3 py-2 rounded-full border shadow-sm ${connectionStatus === 'connected' ? 'bg-green-50 border-green-200' : connectionStatus === 'missing_tables' ? 'bg-yellow-50 border-yellow-200' : 'bg-red-50 border-red-200'}`} title="Status da Conexão">
                    {connectionStatus === 'connected' && <CheckCircle size={14} className="text-green-500" />}
                    {connectionStatus === 'missing_tables' && <AlertTriangle size={14} className="text-yellow-500" />}
                    {connectionStatus === 'error' && <WifiOff size={14} className="text-red-500" />}
                    <Database size={14} className="text-gray-400"/>
                    <span className={`text-xs font-medium ${connectionStatus === 'connected' ? 'text-green-700' : connectionStatus === 'missing_tables' ? 'text-yellow-700' : 'text-red-700'}`}>{connectionStatus === 'connected' ? 'Servidor Online' : connectionStatus === 'missing_tables' ? 'Setup Pendente' : 'Desconectado'}</span>
                </div>
            </div>
        </div>
      </div>
    </div>
  );
};