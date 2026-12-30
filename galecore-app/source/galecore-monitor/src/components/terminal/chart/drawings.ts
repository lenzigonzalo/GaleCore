import { num } from '../../trade/format';
import { alpha, FONT, Ink } from './ink';
import type { Drawing, Spot } from './model';
import type { Scale } from './scale';

const FIBO = [0, .236, .382, .5, .618, .786, 1], NEAR = 7;
/** De dónde se agarra un dibujo: entero, una punta o el ancho del canal. */
export type Part = 'todo' | 'a' | 'b' | 'ancho';
export interface Point { x: number; y: number }
export interface Grab { d: Drawing; part: Part }

/** Cuánto sube en pantalla la paralela del canal. */
const lift = (s: Scale, d: Drawing) => s.y(0) - s.y(d.width ?? 0);
const ends = (s: Scale, d: Drawing) => { const a = s.place(d.a); return [a, d.b ? s.place(d.b) : a] as const; };
const levels = (d: Drawing) => FIBO.map(f => ({ f, price: d.b!.price + (d.a.price - d.b!.price) * f }));

/** Lo que se dibuja a mano. Queda atado a la fecha y al precio, no a la pantalla. */
export function drawing(ink: Ink, s: Scale, d: Drawing, picked = false) {
  const { g, c } = ink, [a, b] = ends(s, d), left = Math.min(a.x, b.x), top = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y), bold = picked ? 1 : 0;
  if (d.kind === 'linea') ink.line(a.x, a.y, b.x, b.y, c.info, 2 + bold);
  if (d.kind === 'canal') {
    const up = lift(s, d); g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.lineTo(b.x, b.y - up); g.lineTo(a.x, a.y - up); g.closePath(); g.fillStyle = alpha(c.info, .1); g.fill();
    ink.line(a.x, a.y, b.x, b.y, c.info, 2 + bold); ink.line(a.x, a.y - up, b.x, b.y - up, c.info, 2 + bold); ink.line(a.x, a.y - up / 2, b.x, b.y - up / 2, alpha(c.info, .6), 1, [5, 5]);
  }
  if (d.kind === 'nivel') { ink.line(0, a.y, s.plot, a.y, c.info, 1.6 + bold); ink.pill(num(d.a.price), 70, a.y, c.elevated, c.info); }
  if (d.kind === 'zona') { g.fillStyle = alpha(c.info, .14); g.fillRect(left, top, w, h); g.strokeStyle = alpha(c.info, picked ? 1 : .7); g.lineWidth = 1 + bold; g.strokeRect(left, top, w, h); }
  if (d.kind === 'fibo' && d.b) levels(d).forEach(({ f, price }) => { const y = s.y(price); ink.line(left, y, left + w + 60, y, alpha(c.s3, .85), 1.2 + bold); ink.text(`${num(f * 100, 1)} %  ${num(price)}`, left + w + 64, y, c.s3, 'left', FONT.axis); });
  if (d.kind === 'medir' && d.b) {
    const move = d.b.price - d.a.price, color = move >= 0 ? c.pos : c.neg;
    g.fillStyle = alpha(color, .13); g.fillRect(left, top, w, h); ink.pill(`${num(move, 2, true)}  ·  ${num(move / d.a.price * 100, 2, true)} %`, left + w / 2, top - 14, c.elevated, color, 'center');
  }
  if (picked) handles(s, d).forEach(p => { g.beginPath(); g.arc(p.x, p.y, 5, 0, Math.PI * 2); g.fillStyle = c.canvas; g.fill(); g.strokeStyle = c.act; g.lineWidth = 2; g.stroke(); });
}

/** Las puntas que se pueden correr. */
export function handles(s: Scale, d: Drawing): (Point & { part: Part })[] {
  if (!d.b) return [];
  const [a, b] = ends(s, d), all: (Point & { part: Part })[] = [{ ...a, part: 'a' }, { ...b, part: 'b' }];
  if (d.kind === 'canal') all.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 - lift(s, d), part: 'ancho' });
  return all;
}

const nearLine = (p: Point, a: Point, b: Point) => { const dx = b.x - a.x, dy = b.y - a.y, t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y) <= NEAR; };
/** Si el puntero toca el trazo. El interior de una zona o un canal sólo cuenta si ya está elegido: si no, taparía las velas. */
function touches(s: Scale, d: Drawing, p: Point, picked: boolean): boolean {
  const [a, b] = ends(s, d), up = lift(s, d);
  switch (d.kind) {
    case 'nivel': return Math.abs(a.y - p.y) < NEAR;
    case 'linea': return nearLine(p, a, b);
    case 'canal': { if (nearLine(p, a, b) || nearLine(p, { x: a.x, y: a.y - up }, { x: b.x, y: b.y - up })) return true; if (!picked || a.x === b.x || p.x < Math.min(a.x, b.x) || p.x > Math.max(a.x, b.x)) return false; const y = a.y + (p.x - a.x) / (b.x - a.x) * (b.y - a.y); return p.y >= Math.min(y, y - up) && p.y <= Math.max(y, y - up); }
    case 'fibo': return p.x > Math.min(a.x, b.x) - NEAR && p.x < Math.max(a.x, b.x) + 60 && levels(d).some(l => Math.abs(s.y(l.price) - p.y) < NEAR);
    default: { const l = Math.min(a.x, b.x), r = Math.max(a.x, b.x), t = Math.min(a.y, b.y), f = Math.max(a.y, b.y), inner = p.x > l + NEAR && p.x < r - NEAR && p.y > t + NEAR && p.y < f - NEAR; return p.x > l - NEAR && p.x < r + NEAR && p.y > t - NEAR && p.y < f + NEAR && (picked || !inner); }
  }
}
/** El dibujo elegido, si el puntero está sobre una de sus puntas o sobre él. */
export function grabPicked(s: Scale, all: Drawing[], picked: string | null, p: Point): Grab | null {
  const d = all.find(x => x.id === picked); if (!d) return null;
  const end = handles(s, d).find(q => Math.hypot(q.x - p.x, q.y - p.y) <= 9); return end ? { d, part: end.part } : touches(s, d, p, true) ? { d, part: 'todo' } : null;
}
/** Qué dibujo está bajo el puntero; el último puesto gana. */
export const drawingAt = (s: Scale, all: Drawing[], p: Point): Grab | null => { const d = [...all].reverse().find(x => touches(s, x, p, false)); return d ? { d, part: 'todo' } : null; };

/** El dibujo después de arrastrarlo de un punto a otro. Parte siempre del original: arrastrar no acumula redondeos de fecha. */
export function dragged(s: Scale, { d, part }: Grab, from: Point, to: Point): Drawing {
  const by = (q: Spot): Spot => { const at = s.place(q); return { date: Math.abs(to.x - from.x) < 1 ? q.date : s.spot(at.x + to.x - from.x, 0).date, price: q.price + s.price(to.y) - s.price(from.y) }; };
  if (part === 'ancho') return { ...d, width: (d.width ?? 0) + s.price(to.y) - s.price(from.y) };
  if (part === 'a') return { ...d, a: by(d.a) };
  if (part === 'b') return { ...d, b: by(d.b!) };
  return d.kind === 'nivel' ? { ...d, a: { ...d.a, price: by(d.a).price } } : { ...d, a: by(d.a), ...(d.b ? { b: by(d.b) } : {}) };
}
/** Dónde va el botón que borra el elegido: al lado, sin salirse del gráfico. */
export function besideDrawing(s: Scale, d: Drawing): Point {
  const [a, b] = ends(s, d), up = d.kind === 'canal' ? lift(s, d) : 0, x = d.kind === 'nivel' ? 146 : Math.max(a.x, b.x) + 12, y = Math.min(a.y, b.y, a.y - up, b.y - up) - (d.kind === 'nivel' ? 15 : 34);
  return { x: Math.round(Math.max(4, Math.min(s.plot - 34, x))), y: Math.round(Math.max(s.top, Math.min(s.bottom - 34, y))) };
}
