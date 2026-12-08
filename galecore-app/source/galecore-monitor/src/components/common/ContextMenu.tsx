import React, { RefObject, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MoreHorizontal } from 'lucide-react';
import { Anchor, useDismiss, useFloatingPosition } from './floating';
import './ui.css';

/**
 * Menú contextual (guía §6.1, §6.5): acciones poco frecuentes de un objeto, por clic derecho o con el botón «⋯»
 * (`MenuButton`). Ítems de 34 px, separadores entre grupos, la acción destructiva aparte y nombrada con precisión.
 * Flechas, Inicio/Fin, Enter, Escape y clic afuera; el foco vuelve al disparador. Va en un portal, así ningún
 * `overflow` lo recorta, y se reubica para no salirse de la ventana.
 */
export type MenuItem =
  | { label: string; onSelect: () => void; icon?: React.ReactNode; danger?: boolean; disabled?: boolean; shortcut?: string }
  | 'separator';

export function ContextMenu({ anchor, items, onClose, label = 'Acciones', trigger }: {
  anchor: Anchor | null; items: MenuItem[]; onClose: () => void; label?: string;
  /** El disparador: tocarlo con el menú abierto lo cierra (no cuenta como clic afuera). */
  trigger?: RefObject<HTMLElement | null>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const pos = useFloatingPosition(ref, anchor);
  useDismiss(!!anchor, onClose, ref, ...(trigger ? [trigger] : []));
  useEffect(() => { if (anchor) ref.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus(); }, [anchor]);
  if (!anchor) return null;
  const move = (e: React.KeyboardEvent) => {
    const all = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const to = e.key === 'ArrowDown' ? (at + 1) % all.length : e.key === 'ArrowUp' ? (at - 1 + all.length) % all.length
      : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : -1;
    if (to >= 0) { e.preventDefault(); all[to]?.focus(); }
  };
  return createPortal(
    <div ref={ref} className="ui-menu" role="menu" aria-label={label} onKeyDown={move}
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}>
      {items.map((it, i) => it === 'separator'
        ? <div key={'sep' + i} className="ui-menu-sep" role="separator"/>
        : <button key={it.label} type="button" role="menuitem" className={'ui-menu-item' + (it.danger ? ' danger' : '')}
            disabled={it.disabled} onClick={() => { onClose(); it.onSelect(); }}>
            {it.icon}<span>{it.label}</span>{it.shortcut && <kbd>{it.shortcut}</kbd>}
          </button>)}
    </div>, document.body);
}

/** Botón «⋯» que abre el menú debajo de sí; el foco vuelve a él al cerrar. */
export function MenuButton({ items, label }: { items: MenuItem[]; label: string }) {
  const btn = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const close = () => { setAnchor(null); btn.current?.focus(); };
  return <>
    <button ref={btn} type="button" className="ui-icon-btn" aria-label={label} aria-haspopup="menu" aria-expanded={!!anchor}
      onClick={() => setAnchor(anchor ? null : btn.current!.getBoundingClientRect())}><MoreHorizontal size={18}/></button>
    <ContextMenu anchor={anchor} items={items} onClose={close} label={label} trigger={btn}/>
  </>;
}
