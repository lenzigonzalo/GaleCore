import React, { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Trash2 } from 'lucide-react';
import { Button } from '../common/Button';
import { useDismiss, useFloatingPosition } from '../common/floating';
import type { Setup } from './setups';

/** Los set ups guardados: cambiar, ajustar el plazo, guardar con otro nombre y borrar. */
export function SetupMenu({ setups, now, dirty, onUse, onRange, onSave, onDelete }: { setups: Setup[]; now: Setup; /** Lo que se ve ya no es lo guardado. */ dirty: boolean; onUse: (s: Setup) => void; onRange: (r: [number, number]) => void; onSave: (name: string) => void; onDelete: (name: string) => void }) {
  const btn = useRef<HTMLButtonElement>(null), pop = useRef<HTMLDivElement>(null), [anchor, setAnchor] = useState<DOMRect | null>(null), [name, setName] = useState(''), [from, setFrom] = useState(''), [to, setTo] = useState(''), pos = useFloatingPosition(pop, anchor);
  const close = () => { setAnchor(null); btn.current?.focus(); }, a = Number(from), b = Number(to), good = /^\d+$/.test(from) && /^\d+$/.test(to) && a >= 0 && b > a && b <= 400; useDismiss(!!anchor, close, pop, btn);
  const open = () => { setFrom(String(now.range[0])); setTo(String(now.range[1])); setName(''); setAnchor(btn.current!.getBoundingClientRect()); };
  return <><button ref={btn} type="button" className="tm-setup" aria-haspopup="dialog" aria-expanded={!!anchor} onClick={() => anchor ? close() : open()}>{now.name}{dirty && <i title="Con cambios sin guardar"/>}<ChevronDown size={14}/></button>
    {anchor && createPortal(<div ref={pop} className="tm-picker tm-setups" role="dialog" aria-label="Set ups" style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}>
      <section><h2>Set ups</h2>{setups.map(s => <div key={s.name}><button type="button" aria-pressed={s.name === now.name} onClick={() => { onUse(s); close(); }}><span>{s.name}</span><em>{s.range[0]} a {s.range[1]} días</em></button>{setups.length > 1 && <button type="button" className="tm-icon" aria-label={`Borrar ${s.name}`} onClick={() => onDelete(s.name)}><Trash2 size={14}/></button>}</div>)}</section>
      <form onSubmit={e => { e.preventDefault(); if (good) onRange([a, b]); }}><h2>Plazo, días al vencimiento</h2><div><input aria-label="Desde" inputMode="numeric" value={from} onChange={e => setFrom(e.target.value)}/><span>a</span><input aria-label="Hasta" inputMode="numeric" value={to} onChange={e => setTo(e.target.value)}/><Button compact type="submit" disabled={!good}>Usar</Button></div></form>
      <form onSubmit={e => { e.preventDefault(); if (name.trim()) { onSave(name.trim()); close(); } }}><h2>Guardar lo que se ve</h2><div><input aria-label="Nombre" maxLength={40} placeholder="Nombre nuevo" value={name} onChange={e => setName(e.target.value)}/><Button compact type="submit" disabled={!name.trim()}>Guardar como</Button><Button compact disabled={!dirty} onClick={() => { onSave(now.name); close(); }}>Guardar cambios</Button></div></form></div>, document.body)}</>;
}
