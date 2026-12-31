import React from 'react';
import { AlignJustify, Equal, Eraser, Hand, Minus, Ruler, Slash, Square, Trash2, Undo2 } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Tool } from './chart/model';

const TOOLS: [Tool, string, LucideIcon][] = [['mano', 'Mover y elegir', Hand], ['linea', 'Línea', Slash], ['canal', 'Canal paralelo', Equal], ['nivel', 'Nivel de precio', Minus], ['zona', 'Zona', Square], ['fibo', 'Fibonacci', AlignJustify], ['medir', 'Medir', Ruler], ['borrar', 'Borrar un dibujo', Eraser]];
export function Tools({ tool, onTool, any, onClear, onUndo }: { tool: Tool; onTool: (t: Tool) => void; /** Hay dibujos. */ any: boolean; onClear: () => void; /** Sin nada para deshacer, falta. */ onUndo?: () => void }) {
  return <nav className="tm-tools" aria-label="Herramientas del gráfico">{TOOLS.map(([id, name, Icon]) => <button key={id} type="button" aria-label={name} title={name} aria-pressed={tool === id} onClick={() => onTool(id)}><Icon size={18}/></button>)}
    {onUndo && <button type="button" aria-label="Deshacer el último cambio en los dibujos" title="Deshacer (Ctrl+Z)" onClick={onUndo}><Undo2 size={18}/></button>}
    {any && <button type="button" aria-label="Borrar todos los dibujos" title="Borrar todos los dibujos" onClick={onClear}><Trash2 size={18}/></button>}</nav>;
}
