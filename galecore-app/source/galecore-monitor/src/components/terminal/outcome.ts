import type { ExitView, StructureView, TradeChain } from '../../api/trade';
import type { IdeaLeg } from './ideas';

/** El resultado neto en USD según el precio de SPY y los días que pasaron. */
export interface Field { key: string; /** Hasta qué día llega. */ days: number; at: (price: number, day: number) => number | null; /** Dibujado mientras se arrastra: todavía no lo devolvió la API. */ provisional: boolean }
type Curve = { price: number; pnl: number }[];

function onCurve(curve: Curve, price: number): number | null {
  if (curve.length < 2 || price < curve[0].price || price > curve[curve.length - 1].price) return null;
  let lo = 0, hi = curve.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (curve[mid].price <= price) lo = mid; else hi = mid; }
  const a = curve[lo], b = curve[hi];
  return a.pnl + (b.pnl - a.pnl) * (price - a.price) / (b.price - a.price || 1);
}

/** Qué días se le piden a la API para el mapa: más seguido cerca del vencimiento, donde la curva cambia más. */
export const mapDays = (dte: number) => Array.from(new Set([1, .3, .55, .75, .88, .96, 1].map((f, i) => i === 0 ? 1 : Math.round(f * dte)))).filter(d => d >= 1 && d <= dte);

/** El mapa con las curvas que devolvió la API; entre un día y otro se interpola. */
export function fieldOf(key: string, views: ExitView[]): Field | null {
  const good = views.filter(v => !v.problem && v.curve.length > 1).sort((a, b) => a.exitDays - b.exitDays);
  if (!good.length) return null;
  const last = good[good.length - 1];
  return { key, days: last.dte, provisional: false, at: (price, day) => {
    const j = good.findIndex(v => v.exitDays >= day);
    if (j < 0) return onCurve(last.curve, price);
    const b = onCurve(good[j].curve, price);
    if (j === 0 || b == null) return b;
    const a = onCurve(good[j - 1].curve, price), f = (day - good[j - 1].exitDays) / (good[j].exitDays - good[j - 1].exitDays);
    return a == null ? null : a + (b - a) * f;
  } };
}

/** Distribución normal acumulada (Abramowitz y Stegun 26.2.17). */
function normal(x: number): number {
  const k = 1 / (1 + .2316419 * Math.abs(x)), d = .3989422804 * Math.exp(-x * x / 2);
  const p = d * k * (.31938153 + k * (-.356563782 + k * (1.781477937 + k * (-1.821255978 + k * 1.330274429))));
  return x >= 0 ? 1 - p : p;
}
function optionValue(call: boolean, spot: number, iv: number, strike: number, days: number): number {
  const intrinsic = Math.max(0, call ? spot - strike : strike - spot);
  if (days <= 0) return intrinsic;
  const s = iv * Math.sqrt(days / 365), d1 = Math.log(spot / strike) / s + s / 2, c = spot * normal(d1) - strike * normal(d1 - s);
  return call ? c : c - spot + strike;
}

/**
 * El mapa mientras se arrastra una pata, con la misma cuenta que hace la API en `Exit`. Sólo dibuja: lo que se lee, se
 * compara y se envía es siempre lo que contesta la API.
 */
export function previewField(legs: IdeaLeg[], chain: TradeChain, costs: number): Field | null {
  const rows = legs.map(l => chain.rows.find(r => r.type === l.type && r.strike === l.strike)), dte = chain.expiry.dte;
  if (dte < 1 || legs.some((l, i) => l.expiration !== chain.expiry.label || !rows[i] || !(rows[i]!.iv! > 0) || rows[i]!.bid == null || rows[i]!.ask == null)) return null;
  const parts = legs.map((l, i) => ({ sign: l.side === 'BUY' ? 1 : -1, call: l.type === 'C', strike: l.strike, iv: rows[i]!.iv!, bid: rows[i]!.bid!, ask: rows[i]!.ask! }));
  const model = (spot: number, left: number) => parts.reduce((a, p) => a + p.sign * optionValue(p.call, spot, p.iv, p.strike, left), 0);
  const credit = -parts.reduce((a, p) => a + p.sign * (p.sign > 0 ? p.ask : p.bid), 0), mid = -parts.reduce((a, p) => a + p.sign * (p.bid + p.ask) / 2, 0);
  const gap = -mid - model(chain.spot, dte);
  return { key: 'provisional|' + legs.map(l => l.side + l.type + l.strike).join() + chain.asOf, days: dte, provisional: true, at: (price, day) => {
    const left = Math.max(0, dte - day), cross = left > 0 ? mid - credit : 0;
    return (credit + model(price, left) + gap * left / dte - cross) * 100 - costs;
  } };
}

/** Un valor de la grilla de salida: columna por movimiento de SPY y fila por cambio de volatilidad. */
export function atExit(o: ExitView | null, move: number, vol = 0): number | null {
  if (!o) return null;
  const i = o.moves.indexOf(move), j = o.volShifts.indexOf(vol);
  return i < 0 ? null : o.exitDays >= o.dte ? o.atExpiry[i] : j < 0 ? null : o.atExit[j][i];
}
/** La pérdida y la ganancia al vencer, con comisiones. */
export const riskOf = (v: StructureView | null) => v ? v.maxLoss + v.costs : null;
export const gainOf = (v: StructureView | null) => v?.maxGain == null ? null : v.maxGain - v.costs;
