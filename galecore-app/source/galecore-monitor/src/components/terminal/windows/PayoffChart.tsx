import React from 'react';
import './PayoffChart.css';

type PayoffPoint = { price: number; atExpiry: number };
type CurvePoint = { price: number; pnl: number };

/** Curva de vencimiento y, cuando está disponible, salida estimada en la fecha elegida. */
export function PayoffChart({ payoff, breakevens, spot, exitCurve, exitDate }: {
  payoff: PayoffPoint[]; breakevens: number[]; spot: number; exitCurve?: CurvePoint[]; exitDate?: string;
}) {
  const nearby = payoff.filter(p => Math.abs(p.price / spot - 1) <= .1);
  const [cursor, setCursor] = React.useState<number | null>(null);
  const points = nearby.length > 2 ? nearby : payoff;
  if (points.length < 2) return <div className="tm-payoff-empty">Sin curva de resultado.</div>;

  const W = 720, H = 218, L = 54, R = 14, T = 23, B = 29;
  const xMin = points[0].price, xMax = points[points.length - 1].price;
  const curve = (exitCurve ?? []).filter(p => p.price >= xMin && p.price <= xMax);
  const values = [...points.map(p => p.atExpiry), ...curve.map(p => p.pnl), 0];
  const rawMin = Math.min(...values), rawMax = Math.max(...values), pad = (rawMax - rawMin || 1) * .08;
  const yMin = rawMin - pad, yMax = rawMax + pad;
  const X = (x: number) => L + (x - xMin) / (xMax - xMin || 1) * (W - L - R);
  const Y = (y: number) => T + (yMax - y) / (yMax - yMin) * (H - T - B);
  const zero = Y(0);
  const exitPath = curve.map((p, i) => `${i ? 'L' : 'M'}${X(p.price).toFixed(1)} ${Y(p.pnl).toFixed(1)}`).join(' ');
  const segments = points.slice(1).map((p, i) => {
    const a = points[i], b = p;
    const pieces: { x1: number; x2: number; y1: number; y2: number; positive: boolean }[] = [];
    if ((a.atExpiry >= 0) === (b.atExpiry >= 0)) pieces.push({ x1: a.price, x2: b.price, y1: a.atExpiry, y2: b.atExpiry, positive: a.atExpiry >= 0 });
    else {
      const crossing = a.price + (0 - a.atExpiry) * (b.price - a.price) / (b.atExpiry - a.atExpiry);
      pieces.push({ x1: a.price, x2: crossing, y1: a.atExpiry, y2: 0, positive: a.atExpiry >= 0 }, { x1: crossing, x2: b.price, y1: 0, y2: b.atExpiry, positive: b.atExpiry >= 0 });
    }
    return pieces.map((q, j) => <polygon key={`${i}-${j}`} className={q.positive ? 'tm-payoff-win' : 'tm-payoff-loss'} points={`${X(q.x1)},${zero} ${X(q.x1)},${Y(q.y1)} ${X(q.x2)},${Y(q.y2)} ${X(q.x2)},${zero}`}/>);
  });
  const ticks = [yMin, (yMin + yMax) / 2, yMax];
  const fmt = (n: number) => `${n < 0 ? '−' : ''}$${Math.round(Math.abs(n)).toLocaleString('es-AR')}`;

  const hover = cursor == null ? null : points.reduce((a, b) => Math.abs(a.price - cursor) < Math.abs(b.price - cursor) ? a : b);
  return <section className="tm-payoff" aria-label="Resultado de la estructura">
    <div className="tm-payoff-legend">
      <span><i className="tm-payoff-line tm-payoff-expiry"/>Al vencer</span>
      {curve.length > 1 && <span><i className="tm-payoff-line tm-payoff-exit"/>Salida {exitDate}</span>}
      <span><i className="tm-payoff-swatch tm-payoff-win"/>Ganancia</span>
      <span><i className="tm-payoff-swatch tm-payoff-loss"/>Pérdida</span>
    </div>
    <svg onPointerLeave={() => setCursor(null)} onPointerMove={e => {
      const matrix = e.currentTarget.getScreenCTM();
      if (matrix) setCursor(xMin + (new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse()).x - L) / (W - L - R) * (xMax - xMin));
    }} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Ganancia o pérdida según precio de SPY. Precio actual ${spot}. ${breakevens.length ? `Equilibrio en ${breakevens.join(' y ')}.` : ''}`}>
      {ticks.map((tick, i) => <g key={i}><line className={Math.abs(tick) < 1e-8 ? 'tm-payoff-zero' : 'tm-payoff-grid'} x1={L} x2={W - R} y1={Y(tick)} y2={Y(tick)}/><text className="tm-payoff-axis" x={L - 8} y={Y(tick) + 4} textAnchor="end">{fmt(tick)}</text></g>)}
      {segments}
      <path className="tm-payoff-expiry-path" d={points.map((p, i) => `${i ? 'L' : 'M'}${X(p.price).toFixed(1)} ${Y(p.atExpiry).toFixed(1)}`).join(' ')}/>
      {curve.length > 1 && <path className="tm-payoff-exit-path" d={exitPath}/>}
      {breakevens.filter(x => x >= xMin && x <= xMax).map(x => <g key={`be-${x}`}><line className="tm-payoff-break" x1={X(x)} x2={X(x)} y1={T} y2={H - B}/><text className="tm-payoff-label" x={X(x)} y={T - 7} textAnchor="middle">Equilibrio {x}</text></g>)}
      {!hover && spot >= xMin && spot <= xMax && <g><line className="tm-payoff-spot" x1={X(spot)} x2={X(spot)} y1={T} y2={H - B}/><text className="tm-payoff-label tm-payoff-spot-label" x={X(spot)} y={H - 7} textAnchor="middle">SPY {spot}</text></g>}
      <text className="tm-payoff-axis" x={L} y={H - 7}>{xMin.toFixed(0)}</text><text className="tm-payoff-axis" x={W - R} y={H - 7} textAnchor="end">SPY al vencimiento</text>
      {hover && <g pointerEvents="none"><line className="tm-payoff-spot" x1={X(hover.price)} x2={X(hover.price)} y1={T} y2={H-B}/>
        <text x={W/2} y={H-7} textAnchor="middle" className="tm-payoff-label">SPY {hover.price.toFixed(2)} · al vencer {fmt(hover.atExpiry)}</text></g>}
    </svg>
  </section>;
}
