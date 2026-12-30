import { useCallback, useState } from 'react';

export type WindowId = 'hoy' | 'jugadas' | 'plantillas' | 'cadena' | 'resultado' | 'escenarios' | 'volatilidad' | 'libro' | 'consultar' | 'rueda' | 'capital' | 'metodo' | 'datos' | 'decidir' | 'impacto';
export interface Rect { x: number; y: number; w: number; h: number }
/** `place` null: todavía donde la puso la terminal. */
export interface WindowPlace { id: WindowId; place: Rect | null }

export const SIZE: Record<WindowId, [w: number, h: number]> = { hoy: [810, 560], jugadas: [800, 620], plantillas: [600, 380], cadena: [600, 520], resultado: [600, 600], escenarios: [640, 600], volatilidad: [660, 290], libro: [1020, 620], consultar: [450, 460], rueda: [340, 420], capital: [900, 600], metodo: [900, 600], datos: [1100, 620], decidir: [460, 330], impacto: [620, 460] };
const EDGE = 8, SNAP = 16;
export const fit = (r: Rect, W: number, H: number): Rect => { const w = Math.min(r.w, W), h = Math.min(r.h, H); return { w, h, x: Math.max(0, Math.min(W - w, r.x)), y: Math.max(0, Math.min(H - h, r.y)) }; };
/** Los bordes cercanos se pegan, para que las ventanas queden alineadas sin medir. */
export function snap(r: Rect, others: Rect[], W: number, H: number): Rect {
  const near = (v: number, stops: number[]) => stops.find(s => Math.abs(s - v) < SNAP) ?? v;
  return { ...r, x: near(r.x, [0, W - r.w, ...others.flatMap(o => [o.x, o.x + o.w, o.x - r.w, o.x + o.w - r.w])]), y: near(r.y, [0, H - r.h, ...others.flatMap(o => [o.y, o.y + o.h, o.y - r.h, o.y + o.h - r.h])]) };
}
/** Dónde va una ventana nueva: arriba a la izquierda, y si ese lugar está tomado, al lado, debajo o corrida. */
export function freePlace(id: WindowId, taken: Rect[], W: number, H: number): Rect {
  const [w0, h0] = SIZE[id], w = Math.min(w0, W - EDGE), h = Math.min(h0, H - EDGE), clash = (r: Rect) => taken.some(o => r.x < o.x + o.w && r.x + r.w > o.x && r.y < o.y + o.h && r.y + r.h > o.y);
  const right = Math.max(0, ...taken.map(o => o.x + o.w)), below = Math.max(0, ...taken.map(o => o.y + o.h));
  const spots = [{ x: 0, y: 0 }, { x: right + EDGE, y: 0 }, { x: 0, y: below + EDGE }, { x: W - w, y: H - h }].filter(p => p.x + w <= W && p.y + h <= H).map(p => ({ ...p, w, h }));
  return spots.find(r => !clash(r)) ?? fit({ x: 28 * taken.length, y: 28 * taken.length, w, h }, W, H);
}

/** Qué ventanas hay abiertas y en qué orden están apiladas: la última va arriba. */
export function useWindows() {
  const [windows, set] = useState<WindowPlace[]>([]);
  const open = useCallback((id: WindowId) => set(all => [...all.filter(w => w.id !== id), all.find(w => w.id === id) ?? { id, place: null }]), []);
  const close = useCallback((id: WindowId) => set(all => all.filter(w => w.id !== id)), []);
  const place = useCallback((id: WindowId, r: Rect | null) => set(all => all.map(w => w.id === id ? { ...w, place: r } : w)), []);
  const toggle = useCallback((id: WindowId) => set(all => all.some(w => w.id === id) ? all.filter(w => w.id !== id) : [...all, { id, place: null }]), []);
  return { windows, open, close, place, toggle, reset: set };
}
