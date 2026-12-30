import React from 'react';
import type { WindowId } from './useWindows';

export const DOCK: { id: WindowId; name: string; key: string }[] = [
  { id: 'hoy', name: 'Hoy', key: 'H' }, { id: 'jugadas', name: 'Jugadas', key: 'J' }, { id: 'plantillas', name: 'Plantillas', key: 'T' }, { id: 'cadena', name: 'Cadena', key: 'C' }, { id: 'resultado', name: 'Resultado', key: 'R' },
  { id: 'escenarios', name: 'Escenarios', key: 'S' }, { id: 'volatilidad', name: 'Volatilidad', key: 'V' }, { id: 'libro', name: 'Libro', key: 'L' },
];
/** Las ventanas, siempre en el mismo lugar. La letra las abre y las cierra. */
export function Dock({ open, onToggle, badges = {}, analysisOnly }: { analysisOnly?: boolean; open: WindowId[]; onToggle: (id: WindowId) => void; badges?: Partial<Record<WindowId, number>> }) {
  return <footer className="tm-dock" aria-label="Ventanas">{DOCK.filter(w => !analysisOnly || w.id !== 'libro').map(w => <button key={w.id} type="button" aria-pressed={open.includes(w.id)} onClick={() => onToggle(w.id)}>{w.name}{badges[w.id] ? <span className="tm-badge">{badges[w.id]}</span> : null}<kbd>{w.key}</kbd></button>)}</footer>;
}
