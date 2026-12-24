import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { num } from './format';

/** Mini línea sin ejes: se usa en filas, el gráfico completo se abre al elegir la fila. */
export function Spark({ values, label }: { values: (number | null)[]; label: string }) {
  const v = values.filter((x): x is number => x != null);
  if (v.length < 2) return <span className="tr-muted">—</span>;
  const lo = Math.min(...v), hi = Math.max(...v), w = 120, h = 24, span = hi - lo || 1;
  let d = '', pen = false;
  values.forEach((x, i) => { if (x == null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${(i / (values.length - 1) * w).toFixed(1)} ${(h - 2 - (x - lo) / span * (h - 4)).toFixed(1)}`; pen = true; });
  return <svg className="tr-spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={label}><path d={d}/></svg>;
}

/** Dónde cae el valor dentro del último año: la marca y las dos colas. */
export function PercentileBar({ value }: { value: number | null }) {
  if (value == null) return <span className="tr-muted">—</span>;
  const tail = value >= 97.5 || value <= 2.5;
  return <span className={'tr-pct' + (tail ? ' tail' : '')} title={`Percentil ${num(value, 0)} de las últimas 252 ruedas`}>
    <span className="tr-pct-track" aria-hidden="true"><i style={{ left: `${value}%` }}/></span><b>{num(value, 0)}</b></span>;
}

function useWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const read = () => setW(ref.current?.clientWidth ?? 0);
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const o = new ResizeObserver(read); o.observe(ref.current);
    return () => o.disconnect();
  }, []);
  return [ref, w];
}

export function ticks(lo: number, hi: number, count: number): number[] {
  const raw = (hi - lo) / Math.max(1, count), mag = Math.pow(10, Math.floor(Math.log10(raw || 1)));
  const step = [1, 2, 2.5, 5, 10].map(k => k * mag).find(k => k >= raw) ?? raw;
  const out: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi + step * 1e-6; t += step) out.push(Math.round(t * 1e6) / 1e6);
  return out;
}

export interface XYSeries { name: string; color: string; points: { x: number; y: number | null }[]; dots?: boolean; dash?: boolean }
export interface XMark { x: number; label: string; color?: string }

/**
 * Líneas sobre un eje numérico, con lectura al apuntar. Para curvas (vencimientos, sonrisa, resultado de una estructura); el precio en el
 * tiempo va en `TradeChart`.
 */
export function XYChart({ series, height = 220, xFormat, yFormat, marks = [], zero, bars, label }: {
  series: XYSeries[]; height?: number; xFormat: (x: number) => string; yFormat: (y: number) => string; marks?: XMark[]; zero?: boolean;
  bars?: { name: string; color: string; points: { x: number; y: number }[] }[]; label: string;
}) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const clip = useId();
  const xs = Array.from(new Set([...series.flatMap(s => s.points.map(p => p.x)), ...(bars ?? []).flatMap(b => b.points.map(p => p.x))])).sort((a, b) => a - b);
  const ys = series.flatMap(s => s.points.map(p => p.y)).filter((y): y is number => y != null);
  const barY = (bars ?? []).flatMap(b => b.points.map(p => p.y));
  const L = 56, R = 12, T = 22, B = 26, W = Math.max(0, width - L - R), H = height - T - B;
  const all = [...ys, ...barY, ...(zero || bars ? [0] : [])];
  if (!all.length || xs.length < 2) return <div ref={ref} className="tr-empty" style={{ height }}>Sin datos para dibujar.</div>;
  const pad = (Math.max(...all) - Math.min(...all) || 1) * 0.06;
  const lo = bars ? 0 : Math.min(...all) - pad, hi = Math.max(...all) + pad, x0 = xs[0], x1 = xs[xs.length - 1];
  const X = (x: number) => L + (x - x0) / (x1 - x0) * W, Y = (y: number) => T + (hi - y) / (hi - lo) * H;
  const near = hover == null ? null : xs.reduce((a, b) => Math.abs(b - hover) < Math.abs(a - hover) ? b : a);
  const barW = bars ? Math.max(1, Math.min(8, W / xs.length / bars.length - 0.5)) : 0;
  const read = (e: React.PointerEvent<SVGSVGElement>) => { const r = e.currentTarget.getBoundingClientRect(); setHover(x0 + (e.clientX - r.left - L) / W * (x1 - x0)); };
  let lastMark = -Infinity;
  return <div ref={ref} className="tr-xy">
    <div className="tr-legend">{[...series, ...(bars ?? [])].map(s => <span key={s.name}><i style={{ background: s.color }}/>{s.name}
      {near != null && <b>{(() => { const y = s.points.find(p => p.x === near)?.y; return y == null ? '—' : yFormat(y); })()}</b>}</span>)}
      {near != null && <span className="tr-legend-x">{xFormat(near)}</span>}</div>
    {width > 0 && <svg width={width} height={height} role="img" aria-label={label} onPointerMove={read} onPointerLeave={() => setHover(null)}>
      <clipPath id={clip}><rect x={L} y={T - 4} width={W} height={H + 8}/></clipPath>
      {ticks(lo, hi, 4).map(t => <g key={t}><line className={'tr-grid' + (t === 0 ? ' zero' : '')} x1={L} x2={L + W} y1={Y(t)} y2={Y(t)}/><text x={L - 8} y={Y(t) + 4} textAnchor="end">{yFormat(t)}</text></g>)}
      {ticks(x0, x1, Math.max(3, Math.floor(W / 110))).map(t => <text key={t} x={X(t)} y={height - 6} textAnchor="middle">{xFormat(t)}</text>)}
      <g clipPath={`url(#${clip})`}>
        {(bars ?? []).map((b, k) => <g key={b.name} fill={b.color}>{b.points.map(p => <rect key={p.x} x={X(p.x) + (k - bars!.length / 2) * barW} y={Y(p.y)} width={barW} height={Math.max(0, Y(0) - Y(p.y))}/>)}</g>)}
        {series.map(s => { let d = '', pen = false; s.points.forEach(p => { if (p.y == null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${X(p.x).toFixed(1)} ${Y(p.y).toFixed(1)}`; pen = true; });
          return <g key={s.name}><path d={d} fill="none" stroke={s.color} strokeWidth={2} strokeDasharray={s.dash ? '5 4' : undefined}/>{s.dots && s.points.map(p => p.y != null && <circle key={p.x} cx={X(p.x)} cy={Y(p.y)} r={3.5} fill={s.color}/>)}</g>; })}
      </g>
      {[...marks].sort((a, b) => a.x - b.x).filter(m => m.x >= x0 && m.x <= x1).map(m => { const px = X(m.x), show = px - lastMark > m.label.length * 7 + 10; if (show) lastMark = px;
        return <g key={m.label + m.x}><line className="tr-mark" style={{ stroke: m.color }} x1={px} x2={px} y1={T} y2={T + H}/>{show && <text x={px} y={T - 8} textAnchor="middle" className="tr-mark-text">{m.label}</text>}<title>{m.label}</title></g>; })}
      {near != null && <line className="tr-cursor" x1={X(near)} x2={X(near)} y1={T} y2={T + H}/>}
    </svg>}
  </div>;
}
