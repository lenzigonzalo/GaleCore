import { day, num } from '../../trade/format';
import { addDays } from '../dates';
import { strikeText } from '../ideas';
import type { Field } from '../outcome';
import { alpha, Box, inside, Ink } from './ink';
import type { ChartLeg, ChartModel } from './model';
import type { Scale } from './scale';

const NX = 88, NY = 120;
type Segment = [number, number][];
/** El mapa ya calculado para una escala: la imagen y los valores de cada celda. */
export interface Heat { key: string; image: HTMLCanvasElement; cells: (number | null)[]; days: number }

export function makeHeat(field: Field, s: Scale, days: number, old: Heat | null): Heat {
  const key = [field.key, s.hi.toFixed(3), s.lo.toFixed(3), days].join('|');
  if (old?.key === key) return old;
  const cells: (number | null)[] = [];
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) cells.push(field.at(s.hi - (j + .5) / NY * (s.hi - s.lo), days * Math.min(.9995, (i + .5) / NX)));
  const known = cells.filter((v): v is number => v != null), best = Math.max(1, ...known), worst = Math.max(1, ...known.map(v => -v));
  const image = document.createElement('canvas'); image.width = NX; image.height = NY;
  const g = image.getContext('2d')!, pixels = g.createImageData(NX, NY);
  cells.forEach((v, k) => {
    if (v == null) return;
    const share = Math.pow(v > 0 ? v / best : -v / worst, .75), [red, green, blue] = v > 0 ? [132, 223, 148] : [255, 90, 105];
    pixels.data.set([red, green, blue, Math.round(255 * (.018 + (v > 0 ? .19 : .13) * share))], k * 4);
  });
  g.putImageData(pixels, 0, 0);
  return { key, image, cells, days };
}

/** La línea donde el resultado vale `value`, interpolada dentro de cada celda. Coordenadas de 0 a 1. */
export function contour(cells: (number | null)[], value: number, nx = NX, ny = NY): Segment {
  const out: Segment = [];
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const k = j * nx + i, corners = [cells[k], cells[k + 1], cells[k + nx], cells[k + nx + 1]];
    if (corners.some(v => v == null)) continue;
    const [a, b, d, f] = corners.map(v => v! - value), points: Segment = [];
    if ((a > 0) !== (b > 0)) points.push([a / (a - b), 0]);
    if ((b > 0) !== (f > 0)) points.push([1, b / (b - f)]);
    if ((d > 0) !== (f > 0)) points.push([d / (d - f), 1]);
    if ((a > 0) !== (d > 0)) points.push([0, a / (a - d)]);
    if (points.length === 4 && (a + b + d + f > 0) !== (a > 0)) points.push(points.shift()!);
    points.forEach(([x, y]) => out.push([(i + x + .5) / nx, (j + y + .5) / ny]));
  }
  return out;
}
const strokeSegments = (ink: Ink, points: Segment, color: string, width: number, dash: number[] = []) => { const { g } = ink; g.beginPath(); points.forEach(([x, y], i) => i % 2 ? g.lineTo(x, y) : g.moveTo(x, y)); g.setLineDash(dash); g.strokeStyle = color; g.lineWidth = width; g.stroke(); g.setLineDash([]); };
const onScreen = (points: Segment, s: Scale, days: number): Segment => { const w = s.x(days) - s.today, h = s.bottom - s.top; return points.map(([x, y]) => [s.today + x * w, s.top + y * h]); };

export function heatMap(ink: Ink, s: Scale, heat: Heat) {
  const { g, c } = ink;
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'; g.drawImage(heat.image, s.today, s.top, s.x(heat.days) - s.today, s.bottom - s.top);
  strokeSegments(ink, onScreen(contour(heat.cells, 0), s, heat.days), alpha(c.t1, .57), 1.15);
}

/** Objetivo y stop: dónde se cumplirían, con el valor de la regla. No se arrastran: hoy son fijos en Paper. */
export function rules(ink: Ink, s: Scale, m: ChartModel, heat: Heat, busy: Box[]) {
  const { g, c } = ink, exitX = s.x(m.exit?.days ?? heat.days);
  ([['Objetivo', m.target, c.pos], ['Stop', m.stop, c.neg]] as const).forEach(([name, value, color]) => {
    if (value == null) return;
    const points = onScreen(contour(heat.cells, value), s, heat.days), before = points.filter(p => p[0] < exitX - 4);
    ink.clip(s.today, s.top, Math.max(0, exitX - s.today), s.bottom - s.top, () => strokeSegments(ink, points, color, 2.2, [7, 4]));
    ink.clip(exitX, s.top, Math.max(0, s.plot - exitX), s.bottom - s.top, () => strokeSegments(ink, points, alpha(color, .3), 1.4, [7, 4]));
    if (!before.length) return;
    const wanted = exitX - 70, near = before.reduce((a, p) => Math.abs(p[0] - wanted) < Math.abs(a[0] - wanted) ? p : a), text = `${name} ${num(value, 0, true)}`, w = ink.width(text) + 14;
    const x = Math.max(s.today + 8, Math.min(near[0] - w / 2, s.plot - w - 90)), y = freeSpot(near[1], x, w, busy, s);
    if (y == null) return;
    if (Math.abs(y - near[1]) > 10) { ink.line(near[0], near[1], Math.max(x + 8, Math.min(x + w - 8, near[0])), y, color, 1.4); g.fillStyle = color; g.beginPath(); g.arc(near[0], near[1], 3, 0, 7); g.fill(); }
    busy.push(ink.pill(text, x, y, c.surface, color, 'left', color));
  });
}
/** La altura libre más cercana para un rótulo. */
function freeSpot(y: number, x: number, w: number, busy: Box[], s: Scale): number | null {
  let best: number | null = null;
  for (let at = s.top + 13; at < s.bottom - 11; at += 2) {
    if (busy.some(b => at + 13 > b.y && at - 13 < b.y + b.h && x < b.x + b.w + 4 && x + w > b.x - 4)) continue;
    if (best == null || Math.abs(at - y) < Math.abs(best - y)) best = at;
  }
  return best;
}

export interface LegTag { i: number; box: Box; y: number }
/** Cada pata en su strike, hasta su vencimiento, con el rótulo a la derecha. Los rótulos se corren; las líneas no. */
export function legs(ink: Ink, s: Scale, m: ChartModel, active: number | null): LegTag[] {
  const { c } = ink, shown = m.legs.map((l, i) => ({ l, i })).filter(({ l }) => s.y(l.strike) >= s.top && s.y(l.strike) <= s.bottom).sort((a, b) => b.l.strike - a.l.strike);
  let last = s.top - 12;
  return shown.map(({ l, i }, k) => {
    const y = s.y(l.strike), end = s.x(l.days), color = l.type === 'C' ? c.call : c.put, sold = l.side === 'SELL', edge = s.plot - 6;
    const middle = Math.min(s.bottom - 11 - 23 * (shown.length - 1 - k), Math.max(y, last + 23)); last = middle;
    ink.line(s.today, y, Math.min(end, s.right), y, alpha(color, i === active ? 1 : .74), i === active ? 3 : sold ? 1.6 : 1.2, sold ? [] : [6, 4]);
    if (end < edge - 64) ink.line(end, y, edge - 62, middle, alpha(color, .65));
    return { i, y, box: ink.pill(`${sold ? '−' : '+'}1 ${l.type} ${strikeText(l.strike)}`, edge, middle, sold ? color : c.surface, sold ? c.canvas : color, 'right', color) };
  });
}

/** La salida: una línea que se corre sólo hasta donde Paper la acepta. */
export function exitLine(ink: Ink, s: Scale, m: ChartModel): Box | null {
  if (!m.exit || !m.legs.length) return null;
  const { g, c } = ink, x = s.x(m.exit.days), end = Math.max(...m.legs.map(l => l.days));
  if (x >= s.plot) return null;
  if (s.x(end) > x) { g.fillStyle = alpha(c.canvas, .32); g.fillRect(x, 0, Math.max(0, s.plot - x), s.bottom); }
  ink.line(x, 24, x, s.bottom, c.act, 1.5);
  const label = `${m.exit.movable ? '↔  ' : ''}Salida ${day(addDays(m.today, m.exit.days))}`;
  return ink.pill(label, Math.min(s.plot - 64, Math.max(64, x)), 15, c.act, c.ink, 'center');
}

/** Las otras ideas, chicas y numeradas: se tocan para traerlas al frente. */
export function ghosts(ink: Ink, s: Scale, m: ChartModel): { id: string; box: Box }[] {
  const { g, c } = ink;
  return m.ghosts.map((idea, k) => {
    const ys = idea.legs.map(l => s.y(l.strike)), x = s.today + 16 + k * 22, top = Math.min(...ys), bottom = Math.max(...ys);
    ink.line(x, top, x, bottom, alpha(c.t2, .6), 2);
    idea.legs.forEach((l: ChartLeg) => { const color = l.type === 'C' ? c.call : c.put; g.beginPath(); g.arc(x, s.y(l.strike), 4, 0, 7); g.fillStyle = l.side === 'SELL' ? color : c.surface; g.fill(); g.strokeStyle = color; g.lineWidth = 1.5; g.stroke(); });
    ink.text(String(idea.n), x, top - 12, c.t1, 'center');
    return { id: idea.id, box: { x: x - 9, y: top - 20, w: 18, h: bottom - top + 26 } };
  });
}

/** El resultado en el punto que se señala, al lado del cursor. */
export function hoverResult(ink: Ink, s: Scale, m: ChartModel, x: number, y: number, busy: Box[]) {
  const days = s.t(x);
  if (!m.field || !m.legs.length || days <= 0 || days > m.field.days) return;
  const value = m.field.at(s.price(y), days), at = Math.max(s.top + 12, y - 20), left = Math.min(s.plot - 175, x + 14);
  if (value == null || busy.some(b => inside({ x: b.x - 100, y: b.y - 12, w: b.w + 100, h: b.h + 24 }, left, at))) return;
  const color = value >= 0 ? ink.c.pos : ink.c.neg; ink.pill(`${num(value, 0, true)} USD`, left, at, ink.c.elevated, color, 'left', color);
}
