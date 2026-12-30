import React, { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Eye, EyeOff, Plus, X } from 'lucide-react';
import { useDismiss, useFloatingPosition } from '../common/floating';
import { HelpTip } from '../common/HelpTip';
import type { LayerDef } from './layers';

export interface IdeaChip { id: string; n: string; name: string; on: boolean; /** Sólo una posición: si está oculta en el gráfico. */ hidden?: boolean }
/** Qué se ve sobre el gráfico. Cada capa se oculta tocándola y se saca con la cruz; las ideas van aparte. */
export function LayerStrip({ defs, layers, hidden, onToggle, onHide, ideas, onIdea, onDrop, onEye }: {
  defs: LayerDef[]; layers: string[]; hidden: string[]; onToggle: (id: string) => void; onHide: (id: string) => void; ideas: IdeaChip[]; onIdea: (id: string) => void; onDrop: (id: string) => void; /** Ocultar o volver a mostrar una posición. */ onEye: (id: string) => void;
}) {
  const shown = layers.flatMap(id => defs.filter(d => d.id === id));
  return <div className="tm-strip"><LayerPicker defs={defs} layers={layers} onToggle={onToggle}/>
    <div className="tm-layers">{shown.map(d => <span key={d.id} className={'tm-layer' + (hidden.includes(d.id) ? ' off' : '')}><button type="button" aria-pressed={!hidden.includes(d.id)} title={hidden.includes(d.id) ? 'Mostrar' : 'Ocultar'} onClick={() => onHide(d.id)}><i style={{ background: `var(${d.color})` }}/>{d.name}{(d.missing ?? d.value) && <b>{d.missing ?? d.value}</b>}</button><button type="button" aria-label={`Sacar ${d.name}`} onClick={() => onToggle(d.id)}><X size={13}/></button></span>)}</div>
    {ideas.length > 0 && <div className="tm-ideas" aria-label="Ideas en el gráfico">{ideas.map(i => <span key={i.id} className={'tm-idea' + (i.hidden ? ' off' : '')} data-on={i.on || undefined}><button type="button" aria-pressed={i.on} onClick={() => onIdea(i.id)}><em>{i.n}</em>{i.name}</button>{i.hidden != null && <button type="button" aria-label={`${i.hidden ? 'Mostrar' : 'Ocultar'} ${i.name.toLowerCase()} en el gráfico`} title={i.hidden ? 'Mostrar en el gráfico' : 'Ocultar del gráfico'} onClick={() => onEye(i.id)}>{i.hidden ? <EyeOff size={14}/> : <Eye size={14}/>}</button>}{i.n !== '●' && <button type="button" aria-label={`Sacar ${i.name}`} onClick={() => onDrop(i.id)}><X size={13}/></button>}</span>)}</div>}</div>;
}

function LayerPicker({ defs, layers, onToggle }: { defs: LayerDef[]; layers: string[]; onToggle: (id: string) => void }) {
  const btn = useRef<HTMLButtonElement>(null), pop = useRef<HTMLDivElement>(null), [anchor, setAnchor] = useState<DOMRect | null>(null), pos = useFloatingPosition(pop, anchor), close = () => { setAnchor(null); btn.current?.focus(); };
  useDismiss(!!anchor, close, pop, btn);
  const groups = Array.from(new Set(defs.map(d => d.group)));
  return <><button ref={btn} type="button" className="tm-add" aria-haspopup="dialog" aria-expanded={!!anchor} onClick={() => setAnchor(anchor ? null : btn.current!.getBoundingClientRect())}><Plus size={14}/>Capa</button>
    {anchor && createPortal(<div ref={pop} className="tm-picker" role="dialog" aria-label="Capas" style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}>{groups.map(g => <section key={g}><h2>{g}</h2>{defs.filter(d => d.group === g).map(d => <div key={d.id}><button type="button" aria-pressed={layers.includes(d.id)} disabled={!!d.missing && !layers.includes(d.id)} onClick={() => onToggle(d.id)}><i style={{ background: `var(${d.color})` }}/><span>{d.name}</span><em>{d.missing ?? d.value}</em>{layers.includes(d.id) ? <Check size={14}/> : <u/>}</button>{d.about && <HelpTip term={d.name}><p>{d.about}</p></HelpTip>}</div>)}</section>)}</div>, document.body)}</>;
}
