import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AskChat, ChatOrigin } from '../api/hilo';
import type { MenuItem } from '../components/common/ContextMenu';
import { DESTINATIONS } from '../components/layout/navigation';
import type { Tab } from '../components/layout/TabNav';
import { Terminal, TradeRequest } from '../components/terminal/Terminal';
import { useBook } from '../components/terminal/useBook';
import { PracticePage } from '../components/trade/PracticePage';
import '../components/trade/Desk.css';
import './Trade.css';

export type { TradeRequest };
type Mode = 'practica' | 'paper';
const MODE_KEY = 'galecore:trade:mode';
const readMode = (): Mode => { try { return sessionStorage.getItem(MODE_KEY) === 'practica' ? 'practica' : 'paper'; } catch { return 'paper'; } };

/** GaleCore Trade: la terminal en vivo o la práctica. Ocupa la pantalla; el menú de GaleCore queda en el botón de arriba. */
export function Trade({ subscribeSymbol, unsubscribeSymbol, onAskChat, request, onOpenChat, onNavigate, onSettings, onLogout }: {
  subscribeSymbol: (s: string) => void; unsubscribeSymbol: (s: string) => void; onAskChat?: AskChat; request?: TradeRequest; /** Volver a un chat del Lab. */ onOpenChat?: (o: ChatOrigin) => void;
  onNavigate?: (t: Tab) => void; onSettings?: () => void; onLogout?: () => void;
}) {
  const [mode, setMode] = useState<Mode>(readMode), attended = useRef(0), book = useBook(mode === 'paper');
  useEffect(() => { try { sessionStorage.setItem(MODE_KEY, mode); } catch { /* sin guardado */ } }, [mode]);
  // Lo que se abre desde el chat o el calendario es el mercado en vivo, en esa rueda.
  useEffect(() => { if (request) setMode('paper'); }, [request?.sequence]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { subscribeSymbol('SPY'); return () => unsubscribeSymbol('SPY'); }, [subscribeSymbol, unsubscribeSymbol]);
  const menu = useMemo((): MenuItem[] => [...DESTINATIONS.filter(d => d.id !== 'trade').map((d): MenuItem => ({ label: d.label, onSelect: () => onNavigate?.(d.id) })), 'separator', { label: 'Configuración', onSelect: () => onSettings?.() }, { label: 'Cerrar sesión', onSelect: () => onLogout?.() }], [onNavigate, onSettings, onLogout]);
  const feed = useMemo(() => ({ subscribeSymbol, unsubscribeSymbol }), [subscribeSymbol, unsubscribeSymbol]);
  return mode === 'practica' ? <PracticePage paper={book.paper} paperError={book.syncError} onBack={() => setMode('paper')}/>
    : <Terminal book={book} feed={feed} request={request} attended={attended} menu={menu} onPractice={() => setMode('practica')} onAskChat={onAskChat} onOpenChat={onOpenChat}/>;
}
