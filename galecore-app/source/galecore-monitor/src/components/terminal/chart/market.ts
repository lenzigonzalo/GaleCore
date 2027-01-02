import { day, num } from '../../trade/format';
import { alpha, Box, FONT, Ink } from './ink';
import type { ChartModel } from './model';
import type { Scale } from './scale';

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

export function background(ink: Ink, s: Scale, m: ChartModel) {
  const { g, c } = ink;
  if (s.today < s.right) {
    const fade = g.createLinearGradient(s.today, 0, s.right, 0);
    fade.addColorStop(0, alpha(c.call, .055)); fade.addColorStop(1, alpha(c.call, .01));
    g.fillStyle = fade; g.fillRect(s.today, 0, s.right - s.today, s.bottom);
  }
  const wide = Math.min(s.today, s.plot);
  ink.text('SPY', wide * .5, (s.top + s.bottom) / 2, alpha(c.t1, .028), 'center', FONT.mark(Math.min(210, wide * .32)));
  const step = [1, 2, 5, 10, 20, 50].find(k => (s.hi - s.lo) / k < 11) ?? 100;
  for (let p = Math.ceil(s.lo / step) * step; p < s.hi; p += step) {
    const y = s.y(p);
    if (y > s.bottom - 4 || y < s.top) continue;
    ink.line(0, y, s.right, y, alpha(c.line, .55));
    if (Math.abs(y - s.y(m.spot)) > 19) ink.text(num(p, 0), s.right + 9, y, c.t3, 'left', FONT.axis);
  }
}

/** El rango que pagan las opciones, desde hoy. Con el mapa a la vista queda sólo el contorno. */
export function cone(ink: Ink, s: Scale, m: ChartModel, filled: boolean) {
  if (m.band(m.horizon) == null) return;
  const { g, c } = ink, N = 60, side = (sign: number) => Array.from({ length: N + 1 }, (_, i): [number, number] => { const t = m.horizon * i / N; return [s.x(t), s.y(m.spot + sign * m.band(t)!)]; });
  const up = side(1), down = side(-1);
  if (filled) {
    g.beginPath(); [...up, ...down.reverse()].forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.closePath();
    const fade = g.createLinearGradient(s.today, 0, s.x(m.horizon), 0);
    fade.addColorStop(0, alpha(c.act, .3)); fade.addColorStop(1, alpha(c.act, .04)); g.fillStyle = fade; g.fill(); down.reverse();
  }
  ink.path(up, alpha(c.act, .8), 1.4); ink.path(down, alpha(c.act, .8), 1.4);
}
/** Los precios de los bordes del rango y un punto en cada vencimiento, donde el dato es exacto. */
export function coneLabels(ink: Ink, s: Scale, m: ChartModel) {
  const { g, c } = ink, end = s.x(m.horizon), reach = m.band(m.horizon);
  if (reach == null || end > s.plot) return;
  for (const sign of [1, -1]) {
    const p = m.spot + sign * reach, y = s.y(p);
    if (y > s.top && y < s.bottom - 8) { ink.line(end - 5, y, end + 5, y, c.act, 2); if (!m.legs.length) ink.text(num(p), end + 10, y, c.act, 'left', FONT.pill); }
    for (const e of m.expiries) {
      if (e.days <= 0 || e.days >= m.horizon) continue;
      const own = e.label === m.selected?.label; g.beginPath(); g.arc(s.x(e.days), s.y(m.spot + sign * m.band(e.days)!), own ? 4 : m.legs.length ? 1 : 2, 0, Math.PI * 2); g.fillStyle = own ? c.t1 : c.act; g.fill();
    }
  }
}

export function candles(ink: Ink, s: Scale, m: ChartModel) {
  const { g, c } = ink, shown = m.bars.slice(s.from, s.to + 1);
  if (m.on('volumen')) {
    const most = Math.max(1, ...shown.map(b => b.v || 0));
    shown.forEach((b, i) => { const h = (b.v || 0) / most * (s.bottom - s.top) * .13; g.fillStyle = alpha(b.c >= b.o ? c.pos : c.neg, .22); g.fillRect(s.x(s.from + i - s.last) - s.barWidth * .36, s.bottom - h, s.barWidth * .72, h); });
  }
  const mean = (key: string, color: string) => ink.path((m.averages[key] ?? []).flatMap((v, i): [number, number][] => i < s.from || i > s.to || v == null ? [] : [[s.x(i - s.last), s.y(v)]]), color, 1.7);
  if (m.on('medias')) { mean('50', c.s3); mean('200', c.info); }
  if (m.on('m20')) mean('20', c.call);
  shown.forEach((b, i) => {
    const x = s.x(s.from + i - s.last), color = b.c >= b.o ? c.pos : c.neg, w = Math.max(1, s.barWidth * .66), top = s.y(Math.max(b.o, b.c));
    if (b.t === m.pinned) { g.fillStyle = alpha(c.act, .16); g.fillRect(x - Math.max(6, w), s.top, Math.max(12, w * 2), s.bottom - s.top); }
    ink.line(Math.round(x) + .5, s.y(b.h), Math.round(x) + .5, s.y(b.l), color); g.fillStyle = color; g.fillRect(x - w / 2, top, w, Math.max(1.2, s.y(Math.min(b.o, b.c)) - top));
  });
}

/** Lo que se hizo o se decidió esperar, sobre su rueda. */
export function marks(ink: Ink, s: Scale, m: ChartModel) {
  const { g, c } = ink;
  if (!m.on('marcas')) return;
  m.marks.forEach(k => {
    const i = m.bars.findIndex(b => b.t === k.date);
    if (i < s.from || i > s.to || i < 0) return;
    const x = s.x(i - s.last), y = k.kind === 'out' ? s.y(m.bars[i].h) - 14 : s.y(m.bars[i].l) + 14, up = k.kind === 'out' ? 1 : -1;
    g.beginPath();
    if (k.kind === 'wait') g.arc(x, y, 4, 0, Math.PI * 2); else { g.moveTo(x, y + 6 * up); g.lineTo(x - 5, y - 4 * up); g.lineTo(x + 5, y - 4 * up); g.closePath(); }
    g.fillStyle = k.kind === 'wait' ? c.t2 : k.kind === 'in' ? c.act : c.t1; g.fill();
  });
}

export function levels(ink: Ink, s: Scale, m: ChartModel) {
  if (!m.on('niveles')) return;
  let last = -99;
  m.levels.filter(l => l.kind === 'extremo' || l.kind === 'volumen').map(l => ({ ...l, y: s.y(l.price) })).filter(l => l.y > s.top && l.y < s.bottom).sort((a, b) => a.y - b.y).forEach(l => {
    ink.line(0, l.y, Math.min(s.today, s.plot), l.y, alpha(ink.c.info, .55), 1, [6, 4]);
    if (l.y - last > 16) { ink.text(`${l.name} · ${num(l.price)}`, 12, l.y - 8, ink.c.info); last = l.y; }
  });
}

export function eventLines(ink: Ink, s: Scale, m: ChartModel) {
  if (m.on('eventos')) m.events.forEach(e => ink.line(s.x(e.days), s.top, s.x(e.days), s.bottom, alpha(ink.c.warn, .45), 1, [2, 5]));
}
/** Los eventos van en su propio carril, debajo del precio: no tapan velas ni órdenes. */
export function eventLane(ink: Ink, s: Scale, m: ChartModel): { box: Box; text: string }[] {
  if (!m.on('eventos')) return [];
  let last = 0;
  return m.events.flatMap(e => {
    const x = s.x(e.days), half = (ink.width(e.name) + 14) / 2, middle = Math.max(last + half, Math.min(x, s.plot - half));
    if (x > s.plot || middle + half > s.plot + 4) return [];
    ink.line(x, s.bottom, middle, s.bottom + 6, ink.c.warn);
    const box = ink.pill(e.name, middle, s.bottom + 16, ink.c.elevated, ink.c.warn, 'center', alpha(ink.c.warn, .6));
    last = box.x + box.w + 4;
    return [{ box, text: `${e.full} · ${day(e.date)}` }];
  });
}

export function timeAxis(ink: Ink, s: Scale, m: ChartModel) {
  const y = s.floor + 12; let month = '';
  for (let i = s.from; i <= Math.min(s.last, s.to); i++) {
    const t = m.bars[i].t, own = t.slice(0, 7);
    if (own !== month) { const x = s.x(i - s.last); if (month && x > 24 && x < s.today - 40) ink.text(MONTHS[+t.slice(5, 7) - 1] + (t.slice(5, 7) === '01' ? ' ' + t.slice(0, 4) : ''), x, y, ink.c.t3, 'center', FONT.axis); month = own; }
  }
  if (s.today < s.right) ink.text('hoy', s.today, y, ink.c.t1, 'center');
  let free = s.today + 16;
  const ends = m.legs.length ? Array.from(new Set(m.legs.map(l => l.days))).map(days => ({ days, label: m.expiries.find(e => e.days === days)?.label ?? '' })) : m.selected ? [m.selected] : [];
  ends.sort((a, b) => a.days - b.days).forEach(e => {
    const x = s.x(e.days);
    if (x > s.right) return;
    const at = Math.max(x, free + 44); ink.text(`vence ${day(e.label)}`, at, y, ink.c.t2, 'center'); ink.line(x, s.floor, x, s.floor + 5, ink.c.t2, 2); free = at + 38;
  });
}

export function spotTag(ink: Ink, s: Scale, m: ChartModel) {
  const y = s.y(m.spot), { g, c } = ink;
  if (y < s.top || y > s.bottom) return;
  ink.line(0, y, s.right, y, alpha(c.t1, .4), 1, [1, 3]); g.fillStyle = c.t1; ink.round(s.right + 1, y - 11, 60, 22, 4); g.fill();
  ink.text(num(m.spot), s.right + 31, y + .5, c.canvas, 'center', FONT.price);
}
