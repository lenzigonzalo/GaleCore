import React from 'react';
import { Bot, Briefcase, FileText, Gauge, Hash, LayoutDashboard, Layers, Lightbulb, LineChart, MessageSquare, Wallet, X } from 'lucide-react';
import './ui.css';

/**
 * Chip de referencia (guía §6.1): nombra una entidad (cuenta, posición, gráfico, tablero, chat, estrategia, agente,
 * archivo, instrumento, cartera, dato de un tablero) con el ícono de su tipo. Con `onOpen` es un botón que lleva a ella; con `onRemove` se puede
 * quitar (p. ej. del contexto de un chat). El nombre largo se corta con «…» y queda completo en `title` (o lo que diga `hint`).
 */
export type RefKind = 'cuenta' | 'posicion' | 'grafico' | 'tablero' | 'chat' | 'estrategia' | 'agente' | 'archivo' | 'instrumento' | 'cartera' | 'dato';

const ICON: Record<RefKind, React.ComponentType<{ size?: number }>> = {
  cuenta: Wallet, posicion: Layers, grafico: LineChart, tablero: LayoutDashboard, chat: MessageSquare,
  estrategia: Lightbulb, agente: Bot, archivo: FileText, instrumento: Hash, cartera: Briefcase, dato: Gauge,
};

/** Ícono del tipo, para listas que no son chips (p. ej. el menú «+» del chat). */
export function RefIcon({ kind, size = 14 }: { kind: RefKind; size?: number }) { const Icon = ICON[kind]; return <Icon size={size}/>; }

export function RefChip({ kind, label, hint, onOpen, onRemove }: {
  kind: RefKind; label: string; hint?: string; onOpen?: () => void; onRemove?: () => void;
}) {
  const Icon = ICON[kind];
  const body = <><Icon size={14}/><span>{label}</span></>;
  return <span className={'ui-chip' + (onOpen ? ' link' : '')} title={hint ? `${label} · ${hint}` : label}>
    {onOpen ? <button type="button" className="ui-chip-open" onClick={onOpen}>{body}</button> : body}
    {onRemove && <button type="button" className="ui-chip-x" aria-label={'Quitar ' + label} onClick={onRemove}><X size={13}/></button>}
  </span>;
}
