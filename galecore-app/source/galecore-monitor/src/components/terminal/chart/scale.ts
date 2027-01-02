import { addDays, daysBetween } from '../dates';
import type { ChartModel, ChartView, Spot } from './model';

export const AXIS = 62, HEAD = 36, LANE = 32, FOOT = 24, COLUMN = 116;

/** Pasa de ruedas, días y precios a píxeles, y vuelve. A la izquierda de hoy manda la rueda; a la derecha, el día corrido. */
export interface Scale {
  w: number; h: number; /** Borde derecho del gráfico, donde empieza el eje de precios. */ right: number; /** Donde empiezan las columnas por strike. */ plot: number;
  top: number; /** Fin de la zona de precios. */ bottom: number; /** Fin de los paneles. */ floor: number; paneHeight: number;
  today: number; barWidth: number; dayWidth: number; hi: number; lo: number; from: number; to: number; last: number;
  x: (t: number) => number; t: (x: number) => number; y: (price: number) => number; price: (y: number) => number;
  spot: (x: number, y: number) => Spot; place: (s: Spot) => { x: number; y: number };
}

export function makeScale(w: number, h: number, m: ChartModel, view: ChartView): Scale {
  const right = w - AXIS, panes = m.panes.length, paneHeight = panes ? Math.min(92, h * .42 / panes) : 0, floor = h - FOOT, bottom = floor - panes * paneHeight - LANE;
  const columns = (m.on('gex') ? COLUMN : 0) + (m.on('oi') ? COLUMN : 0), plot = right - columns;
  const base = Math.max(Math.min(662, plot * .7), plot * .59), barWidth = base / (view.bars + 1), dayWidth = (right - base - 86 - columns) / Math.max(1, m.horizon);
  const today = base + view.offset * barWidth, last = m.bars.length - 1;
  const from = Math.max(0, Math.floor(last - view.bars - view.offset - 1)), to = Math.min(last, last - Math.floor(view.offset) + 1);
  const shown = m.bars.slice(from, to + 1), reach = m.on('cono') ? m.band(m.horizon) ?? 0 : 0, strikes = m.legs.map(l => l.strike);
  const high = Math.max(...shown.map(b => b.h), m.spot + reach * 1.12, ...strikes.map(k => k + 4)), low = Math.min(...shown.map(b => b.l), m.spot - reach * 1.12, ...strikes.map(k => k - 4));
  const middle = (high + low) / 2, half = Math.max(1, (high - low) / 2 * view.zoom * 1.05), hi = middle + half, lo = middle - half;
  const x = (t: number) => t <= 0 ? today + t * barWidth : today + t * dayWidth, t = (px: number) => px <= today ? (px - today) / barWidth : (px - today) / dayWidth;
  const y = (p: number) => HEAD + (hi - p) / (hi - lo) * (bottom - HEAD), price = (py: number) => hi - (py - HEAD) / (bottom - HEAD) * (hi - lo);
  const dateAt = (n: number) => n > 0 ? addDays(m.today, Math.round(n)) : m.bars[Math.max(0, Math.min(last, Math.round(last + n)))].t;
  const timeOf = (date: string) => { if (date > m.bars[last].t) return Math.max(0, daysBetween(m.today, date)); const i = m.bars.findIndex(b => b.t >= date); return (i < 0 ? last : i) - last; };
  return { w, h, right, plot, top: HEAD, bottom, floor, paneHeight, today, barWidth, dayWidth, hi, lo, from, to, last, x, t, y, price,
    spot: (px, py) => ({ date: dateAt(t(px)), price: price(py) }), place: s => ({ x: x(timeOf(s.date)), y: y(s.price) }) };
}
