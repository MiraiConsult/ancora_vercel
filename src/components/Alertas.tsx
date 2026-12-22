/**
 * Sino de alertas do cabeçalho.
 *
 * Os alertas diários (contas vencidas, cobranças em atraso, recebimentos de
 * hoje) e o aviso de sincronização parada eram gravados na tabela
 * notifications, mas nenhuma tela os mostrava. Aqui eles aparecem; abrir o
 * sino marca como lidos.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Bell, Info, XCircle } from 'lucide-react';
import { SystemNotification } from '../types';
import { supabase } from '../lib/supabaseClient';

interface Props {
  notifications: SystemNotification[];
  setNotifications: React.Dispatch<React.SetStateAction<SystemNotification[]>>;
}

/** Quantos dias de alertas o sino mostra. */
const DIAS = 7;

const quando = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
};

export const Alertas: React.FC<Props> = ({ notifications, setNotifications }) => {
  const [aberto, setAberto] = useState(false);
  const caixa = useRef<HTMLDivElement>(null);

  const recentes = useMemo(() => {
    const desde = new Date(Date.now() - DIAS * 86400000).toISOString();
    return notifications
      .filter(n => (n.createdAt || '') >= desde)
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
      .slice(0, 40);
  }, [notifications]);
  const naoLidos = recentes.filter(n => !n.read);

  useEffect(() => {
    if (!aberto) return;
    const fora = (e: MouseEvent) => {
      if (caixa.current && !caixa.current.contains(e.target as Node)) setAberto(false);
    };
    document.addEventListener('mousedown', fora);
    return () => document.removeEventListener('mousedown', fora);
  }, [aberto]);

  const abrir = async () => {
    const vaiAbrir = !aberto;
    setAberto(vaiAbrir);
    if (!vaiAbrir || naoLidos.length === 0) return;
    const ids = naoLidos.map(n => n.id);
    const { error } = await supabase.from('notifications').update({ read: true }).in('id', ids);
    if (error) { console.warn('alertas:', error.message); return; }
    // A lista aberta ainda mostra o que era novo; o contador zera.
    setNotifications(prev => prev.map(n => (ids.includes(n.id) ? { ...n, read: true } : n)));
  };

  const icone = (tipo?: string) =>
    tipo === 'Error' ? <XCircle size={16} className="text-red-500 flex-shrink-0 mt-0.5" />
      : tipo === 'Warning' ? <AlertTriangle size={16} className="text-amber-500 flex-shrink-0 mt-0.5" />
        : <Info size={16} className="text-mcsystem-500 flex-shrink-0 mt-0.5" />;

  return (
    <div className="relative" ref={caixa}>
      <button onClick={abrir} title="Alertas"
        className="relative p-2 rounded-full text-gray-500 hover:bg-gray-100 hover:text-gray-700 transition-colors">
        <Bell size={20} />
        {naoLidos.length > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center">
            {naoLidos.length}
          </span>
        )}
      </button>

      {aberto && (
        <div className="absolute right-0 mt-2 w-[340px] max-w-[90vw] bg-white rounded-xl shadow-2xl border border-gray-200 z-[80] overflow-hidden">
          <div className="px-4 py-3 border-b border-gray-100 flex items-center justify-between">
            <p className="font-bold text-sm text-gray-800">Alertas</p>
            <p className="text-[11px] text-gray-400">últimos {DIAS} dias</p>
          </div>
          <div className="max-h-[420px] overflow-y-auto divide-y divide-gray-100">
            {recentes.length === 0 && (
              <p className="px-4 py-8 text-sm text-gray-400 text-center">Nenhum alerta nos últimos {DIAS} dias.</p>
            )}
            {recentes.map(n => (
              <div key={n.id} className="px-4 py-3 flex gap-2.5">
                {icone(n.type)}
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-gray-800 leading-snug">{n.title}</p>
                  <p className="text-xs text-gray-600 leading-snug mt-0.5">{n.message}</p>
                  <p className="text-[10px] text-gray-400 mt-1">{quando(n.createdAt)}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
