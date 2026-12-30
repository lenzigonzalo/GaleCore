import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { fit, Rect, snap } from './useWindows';

const STEP = 24, MIN_W = 300, MIN_H = 160;
/** Una ventana sobre el gráfico: se mueve desde el título, se agranda desde la esquina y se pega a los bordes. También con el teclado. */
export function FloatingWindow({ id, title, sub, rect, others, area, top, snug, onPlace, onFront, onClose, children }: {
  id: string; title: string; sub?: React.ReactNode; rect: Rect; others: Rect[]; area: { w: number; h: number }; /** Está arriba de todas. */ top: boolean; /** Con poco contenido mide lo que ocupa; `rect` es el máximo. */ snug?: boolean;
  onPlace: (r: Rect | null) => void; onFront: () => void; onClose: () => void; children: React.ReactNode;
}) {
  const box = useRef<HTMLElement>(null), from = useRef<{ x: number; y: number; r: Rect; size: boolean } | null>(null);
  // Se enfoca al abrir, para que Escape y las flechas anden sin buscarla con el mouse. Si adentro ya hay algo enfocado, no se lo saca.
  useEffect(() => { if (!box.current?.contains(document.activeElement)) box.current?.querySelector<HTMLElement>('header')?.focus({ preventScroll: true }); }, []);
  const start = (size: boolean) => (e: React.PointerEvent<HTMLElement>) => { if (e.button || (e.target as HTMLElement).closest('button')) return; e.currentTarget.setPointerCapture?.(e.pointerId); from.current = { x: e.clientX, y: e.clientY, r: rect, size }; };
  const move = (e: React.PointerEvent) => {
    const f = from.current; if (!f) return; const dx = e.clientX - f.x, dy = e.clientY - f.y;
    onPlace(f.size ? { ...f.r, w: Math.max(MIN_W, Math.min(area.w - f.r.x, f.r.w + dx)), h: Math.max(MIN_H, Math.min(area.h - f.r.y, f.r.h + dy)) } : fit(snap({ ...f.r, x: f.r.x + dx, y: f.r.y + dy }, others, area.w, area.h), area.w, area.h));
  };
  const end = () => { from.current = null; };
  const key = (e: React.KeyboardEvent) => {
    const dx = STEP * (Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')), dy = STEP * (Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp')); if (!dx && !dy) return;
    e.preventDefault(); e.stopPropagation();
    onPlace(e.shiftKey ? fit({ ...rect, w: Math.max(MIN_W, rect.w + dx), h: Math.max(MIN_H, rect.h + dy) }, area.w, area.h) : fit({ ...rect, x: rect.x + dx, y: rect.y + dy }, area.w, area.h));
  };
  return <section ref={box} className={'tm-win' + (top ? ' top' : '')} data-win={id} aria-label={title} style={{ left: rect.x, top: rect.y, width: rect.w, [snug ? 'maxHeight' : 'height']: rect.h }} onPointerDownCapture={top ? undefined : onFront}>
    <header tabIndex={0} aria-label={`${title}. Flechas para mover, Mayúsculas y flechas para cambiar el tamaño`} onPointerDown={start(false)} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onDoubleClick={() => onPlace(null)} onKeyDown={e => { if (e.target === e.currentTarget) key(e); }}>
      <b>{title}</b><span>{sub}</span><button type="button" aria-label={`Cerrar ${title}`} onClick={onClose}><X size={16}/></button></header>
    <div className="tm-win-body tr-page">{children}</div>
    <i className="tm-grip" aria-hidden="true" onPointerDown={start(true)} onPointerMove={move} onPointerUp={end} onPointerCancel={end}/>
  </section>;
}
