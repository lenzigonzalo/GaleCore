import { num } from '../../trade/format';
import { alpha, FONT, Ink } from './ink';
import type { ChartModel } from './model';
import { COLUMN, Scale } from './scale';
import type { StrikeRow } from '../layers';

const BAR = 74, GAP = 20;

/** GEX e interés abierto contra el eje de precios: cada barra queda a la altura de su strike. */
export function strikeColumns(ink: Ink, s: Scale, m: ChartModel) {
  if (s.plot === s.right) return;
  const { g, c } = ink;
  g.fillStyle = c.canvas; g.fillRect(s.plot, s.top, s.right - s.plot, s.bottom - s.top); ink.line(s.plot, s.top, s.plot, s.bottom, c.line);
  const rows = m.profile.rows.filter(r => r.strike > s.lo && r.strike < s.hi && s.y(r.strike) > s.top + 18), thick = Math.max(1.6, Math.min(7, Math.abs(s.y(0) - s.y(1)) * .8));
  let edge = s.right;
  if (m.on('gex')) { column(ink, s, m, rows, edge, thick, true); edge -= COLUMN; }
  if (m.on('oi')) column(ink, s, m, rows, edge, thick, false);
}

function column(ink: Ink, s: Scale, m: ChartModel, rows: StrikeRow[], edge: number, thick: number, gex: boolean) {
  const { g, c } = ink, size = (r: StrikeRow) => gex ? Math.abs(r.gex ?? 0) : r.calls + r.puts, most = Math.max(1e-9, ...rows.map(size));
  if (!rows.some(r => size(r) > 0)) {
    const why = m.profile.waiting.length ? 'Leyendo' : gex && m.profile.gexMissing ? 'Sin gamma' : 'Sin datos';
    ink.text(why, edge - COLUMN / 2, s.top + 42, c.t2, 'center'); return;
  }
  const named = importantStrikes(rows, gex, size, most, r => s.y(r.strike), s.bottom);
  rows.forEach(r => {
    const w = size(r) / most * BAR, puts = gex ? ((r.gex ?? 0) < 0 ? w : 0) : r.puts / most * BAR, y = s.y(r.strike) - thick / 2, strong = named.includes(r) ? 1 : .53;
    g.fillStyle = alpha(c.put, strong); g.fillRect(edge - puts, y, puts, thick); g.fillStyle = alpha(c.call, strong); g.fillRect(edge - w, y, w - puts, thick);
  });
  named.forEach(r => {
    const color = gex ? ((r.gex ?? 0) < 0 ? c.put : c.call) : c.t1, y = s.y(r.strike);
    ink.line(edge - 76, y, edge - size(r) / most * BAR, y, alpha(color, .45), 1, [2, 3]); ink.text(num(r.strike, 0), edge - 80, y, color, 'right', FONT.price);
  });
}

/** Los dos o tres strikes que conviene nombrar: el mayor de cada lado y, si pesa, uno más. */
function importantStrikes(rows: StrikeRow[], gex: boolean, size: (r: StrikeRow) => number, most: number, y: (r: StrikeRow) => number, bottom: number): StrikeRow[] {
  const named: StrikeRow[] = [], free = (r: StrikeRow) => y(r) < bottom - 9 && named.every(n => Math.abs(y(n) - y(r)) > GAP);
  const sides: ((r: StrikeRow) => number)[] = gex ? [r => r.gex ?? 0, r => -(r.gex ?? 0)] : [r => r.calls, r => r.puts];
  sides.forEach(f => { const top = rows.reduce((a, r) => f(r) > f(a) ? r : a, rows[0]); if (f(top) > 0 && free(top)) named.push(top); });
  for (const r of [...rows].sort((a, b) => size(b) - size(a))) { if (named.length === 3 || size(r) < most * .23) break; if (free(r)) named.push(r); }
  return named;
}
