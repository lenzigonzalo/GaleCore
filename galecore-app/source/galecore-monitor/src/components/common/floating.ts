import { RefObject, useEffect, useLayoutEffect, useState } from 'react';

/** Dónde se ancla algo que flota: un punto (clic derecho) o el rectángulo del disparador. */
export type Anchor = { x: number; y: number } | DOMRect;

const MARGIN = 8;

/** Posición fija del flotante: debajo del ancla, dentro de la ventana (se da vuelta o se corre si no entra). */
export function useFloatingPosition(ref: RefObject<HTMLElement | null>, anchor: Anchor | null) {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !anchor) return;
    const place = () => {
      const r = el.getBoundingClientRect(), vw = window.innerWidth, vh = window.innerHeight;
      const isRect = 'width' in anchor;
      const ax = isRect ? anchor.left : anchor.x, ay = isRect ? anchor.bottom + 4 : anchor.y;
      let left = Math.min(ax, vw - r.width - MARGIN), top = ay;
      if (top + r.height > vh - MARGIN) top = Math.max(MARGIN, (isRect ? anchor.top - 4 : ay) - r.height);
      setPos({ left: Math.max(MARGIN, left), top });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [ref, anchor]);
  return pos;
}

/** Se cierra con Escape o con un clic afuera (los elementos de `keep`, p. ej. el disparador, no cuentan como afuera). */
export function useDismiss(open: boolean, onClose: () => void, ...keep: RefObject<HTMLElement | null>[]) {
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    const down = (e: MouseEvent) => { if (!keep.some(k => k.current?.contains(e.target as Node))) onClose(); };
    document.addEventListener('keydown', key, true);
    document.addEventListener('mousedown', down);
    return () => { document.removeEventListener('keydown', key, true); document.removeEventListener('mousedown', down); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, onClose]);
}
