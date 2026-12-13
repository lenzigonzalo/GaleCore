import React, { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { ChatMessage } from '../../api/lab';

/**
 * «Qué recibió el modelo» (WS-0129): lo que el Lab le dio al motor en ese turno, por capa y en una línea cada una;
 * cada línea se abre para ver el texto tal cual. Lo fijo (núcleo, proyecto y lo que suma el adaptador del motor, p. ej.
 * las instrucciones de los brókers conectados) va por nombre y tamaño: no se copia en cada
 * mensaje. Sólo lee lo que guardó el Lab; no arma ni calcula nada.
 */
interface Layer { key: string; title: string; text: string; line?: string }

const kb = (n: number) => n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`;

/** Los hechos del momento vienen como bloques «[nombre] …»; se separan para ubicarlos en su capa. */
export function factBlocks(facts: string): { tag: string; text: string }[] {
  const out: { tag: string; text: string }[] = [];
  for (const line of facts.replace(/\r/g, '').split('\n')) {
    const m = /^\[([^\]]+)\]/.exec(line);
    if (m || !out.length) out.push({ tag: m ? m[1] : '', text: line });
    else out[out.length - 1].text += '\n' + line;
  }
  return out.filter(b => b.text.trim());
}

export function receivedLayers(m: ChatMessage): Layer[] {
  const blocks = factBlocks(m.context?.facts || '');
  const pick = (test: (tag: string) => boolean) => blocks.filter(b => test(b.tag)).map(b => b.text).join('\n');
  const tools = (m.refs || []).flatMap(r => (r.tools || []).map(t => `${r.label}: ${t}`)).join('\n');
  const fixed = m.context?.fixed;
  const profile = (t: string) => t === 'espacio' || t.startsWith('espacio del trader');
  return [
    { key: 'refs', title: 'Referencias', text: m.refsText || '', line: (m.refs || []).map(r => r.label).join(' · ') },
    { key: 'ask', title: 'Con tu pedido', text: m.context?.preface || '' },
    { key: 'now', title: 'Del momento', text: pick(t => t !== 'mapa de GaleCore' && !profile(t)) },
    { key: 'profile', title: 'Tu perfil', text: pick(profile) },
    { key: 'search', title: 'Puede buscar', text: [tools, pick(t => t === 'mapa de GaleCore'), m.context?.asked || '',
      fixed ? `Los archivos de la carpeta del proyecto ${fixed.project} (los lee con sus herramientas).` : ''].filter(Boolean).join('\n\n') },
    { key: 'fixed', title: 'Siempre', text: fixed ? [`Núcleo del producto (PRODUCT.md, ${kb(fixed.product)})`,
      `Proyecto ${fixed.project}: carpeta, estrategias e instrucciones del Lab${fixed.projectSize ? ` (${kb(fixed.projectSize)})` : ''}`,
      fixed.resume ? `Final de la conversación anterior (${kb(fixed.resume)})` : '',
      ...(fixed.adapter || []).map(a => `${a.name.charAt(0).toUpperCase() + a.name.slice(1)} (${kb(a.size)})`)].filter(Boolean).join('\n') : '' },
  ].filter(l => l.text.trim());
}

const firstLine = (t: string) => t.replace(/\s+/g, ' ').trim();

export function LabReceived({ message }: { message: ChatMessage }) {
  const [open, setOpen] = useState<string | null>(null);
  const layers = receivedLayers(message);
  if (!layers.length) return <p className="lab-received-empty">Este mensaje no guardó su contexto.</p>;
  return <ul className="lab-received" aria-label="Qué recibió el modelo">
    {layers.map(l => <li key={l.key}>
      <button type="button" aria-expanded={open === l.key} onClick={() => setOpen(open === l.key ? null : l.key)}>
        {open === l.key ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}<b>{l.title}</b><span>{l.line || firstLine(l.text)}</span>
      </button>
      {open === l.key && <pre>{l.text}</pre>}
    </li>)}
  </ul>;
}
