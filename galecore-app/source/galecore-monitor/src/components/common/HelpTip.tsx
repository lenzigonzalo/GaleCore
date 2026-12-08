import React, { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CircleHelp } from 'lucide-react';
import { useDismiss, useFloatingPosition } from './floating';
import './ui.css';

/**
 * Ayuda contextual (guía §6.4): el «?» junto a un concepto financiero o técnico. Se abre con clic, toque o teclado
 * (no depende del hover), cierra con Escape o clic afuera y devuelve el foco. Máximo 320 px; queda dentro de la
 * ventana. Para lo que cambia una decisión no se usa: eso va visible junto a la acción.
 */
export function HelpTip({ term, children }: { term: string; children: React.ReactNode }) {
  const btn = useRef<HTMLButtonElement>(null), pop = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const id = useId();
  const pos = useFloatingPosition(pop, anchor);
  const close = () => { setAnchor(null); btn.current?.focus(); };
  useDismiss(!!anchor, close, pop, btn);
  return <>
    <button ref={btn} type="button" className="ui-help" aria-label={'Ayuda: ' + term} aria-expanded={!!anchor}
      aria-controls={anchor ? id : undefined} onClick={() => setAnchor(anchor ? null : btn.current!.getBoundingClientRect())}>
      <CircleHelp size={14}/>
    </button>
    {anchor && createPortal(
      <div ref={pop} id={id} className="ui-help-pop" role="dialog" aria-label={term}
        style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}>
        <strong>{term}</strong>{children}
      </div>, document.body)}
  </>;
}
