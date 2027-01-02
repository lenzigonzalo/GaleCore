import { num } from '../../trade/format';
import { cssToken } from '../../../utils/cssToken';
import { alpha, Ink } from './ink';
import type { ChartModel } from './model';
import type { Scale } from './scale';

/** Los paneles de abajo: volatilidad, momento y lo que rodea a SPY, con las mismas ruedas que el precio. */
export function panes(ink: Ink, s: Scale, m: ChartModel) {
  const { g, c } = ink, h = s.paneHeight;
  m.panes.forEach((layer, k) => {
    const y0 = s.floor - (m.panes.length - k) * h, color = cssToken(g.canvas, layer.color, c.info), values = (layer.series ?? []).flatMap((v, i): [number, number][] => i < s.from || i > s.to || v == null ? [] : [[i, v]]);
    ink.line(0, y0, s.w, y0, c.line);
    if (values.length < 2) { ink.text(`${layer.name} · sin datos`, 12, y0 + h / 2, c.t2); return; }
    const oscillator = layer.id === 'rsi', hi = oscillator ? 80 : Math.max(...values.map(v => v[1])), lo = oscillator ? 20 : Math.min(...values.map(v => v[1])), head = Math.min(16, h * .25);
    const y = (v: number) => y0 + head + (hi - v) / (hi - lo || 1) * (h - Math.min(24, h * .42)), points = values.map(([i, v]): [number, number] => [s.x(i - s.last), y(v)]);
    ink.clip(0, y0, s.right, h, () => {
      if (oscillator) [30, 70].forEach(n => ink.line(0, y(n), s.right, y(n), alpha(c.t3, .35), 1, [3, 4]));
      if (lo < 0 && hi > 0) ink.line(0, y(0), s.right, y(0), alpha(c.t3, .35), 1, [3, 4]);
      const fade = g.createLinearGradient(0, y0, 0, y0 + h); fade.addColorStop(0, alpha(color, .18)); fade.addColorStop(1, alpha(color, 0));
      g.beginPath(); points.forEach(([px, py], i) => i ? g.lineTo(px, py) : g.moveTo(px, py)); g.lineTo(points[points.length - 1][0], y0 + h); g.lineTo(points[0][0], y0 + h); g.closePath(); g.fillStyle = fade; g.fill();
      ink.path(points, color, 1.7);
    });
    ink.text(layer.name, Math.min(s.today + 14, s.right - 170), y0 + h / 2, color);
    const now = values[values.length - 1][1]; ink.pill(num(now, layer.digits ?? 2), s.right + 2, Math.max(y0 + 11, Math.min(y0 + h - 11, y(now))), alpha(color, .2), color);
  });
}
