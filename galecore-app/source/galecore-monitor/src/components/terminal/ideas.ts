import type { Decision } from '../../api/desk';
import type { FullLeg, SearchTrace } from '../../api/explore';
import type { Leg, TradeChain } from '../../api/trade';
import { deskName } from '../trade/Desk';
import { num } from '../trade/format';

/** Una pata de una idea. Cada una lleva su vencimiento: un calendario tiene dos. */
export interface IdeaLeg extends Leg { expiration: string }
/** Algo que se está mirando sobre el gráfico. No es una orden: se puede poner, sacar y mover sin consecuencias. */
export interface Idea {
  id: string; legs: IdeaLeg[]; /** Fecha de salida elegida a mano; null: la del piloto. */ exitOn: string | null;
  /** De dónde salió, en palabras. */ from: string; trace: SearchTrace | null; /** El borrador guardado que se retoma. */ draft: Decision | null;
}

let next = 0;
export const newIdea = (legs: IdeaLeg[], from: string, more: Partial<Idea> = {}): Idea => ({ id: `${Date.now().toString(36)}-${++next}`, legs, from, exitOn: null, trace: null, draft: null, ...more });
export const sameLegs = (a: IdeaLeg[], b: IdeaLeg[]) => legsKey(a) === legsKey(b);
export const legsKey = (legs: IdeaLeg[]) => legs.map(l => `${l.side}${l.type}${l.strike}@${l.expiration}`).sort().join();
export const expirationsOf = (legs: { expiration: string }[]) => Array.from(new Set(legs.map(l => l.expiration))).sort();

/** Con qué nombre la conoce la API. `custom`: cotiza y se mide igual, pero no es una de las formas conocidas. */
export function classify(legs: IdeaLeg[]): string {
  const [a, b] = legs, puts = legs.filter(l => l.type === 'P'), calls = legs.filter(l => l.type === 'C');
  if (expirationsOf(legs).length > 1)
    return legs.length === 2 && a.type === b.type && a.strike === b.strike && a.side !== b.side ? (a.type === 'C' ? 'call_calendar' : 'put_calendar') : 'custom';
  const spread = (pair: IdeaLeg[]) => {
    const sold = pair.find(l => l.side === 'SELL'), bought = pair.find(l => l.side === 'BUY');
    if (pair.length !== 2 || !sold || !bought) return null;
    return (sold.type === 'P' ? sold.strike > bought.strike : sold.strike < bought.strike) ? 'credit' : 'debit';
  };
  if (legs.length === 1) return a.side === 'BUY' ? (a.type === 'C' ? 'long_call' : 'long_put') : 'custom';
  if (legs.length === 2) {
    if (a.type === b.type) { const kind = spread(legs); return kind ? `${a.type === 'P' ? 'put' : 'call'}_${kind}_spread` : 'custom'; }
    return a.side === 'BUY' && b.side === 'BUY' ? (a.strike === b.strike ? 'long_straddle' : 'long_strangle') : 'custom';
  }
  if (legs.length === 4) {
    const p = spread(puts), c = spread(calls);
    if (p === 'debit' && c === 'debit') return 'reverse_iron_condor';
    if (p === 'credit' && c === 'credit') return puts.find(l => l.side === 'SELL')!.strike === calls.find(l => l.side === 'SELL')!.strike ? 'iron_butterfly' : 'iron_condor';
  }
  return 'custom';
}
export const structureLabel = (structure: string) => structure === 'custom' ? 'A medida' : deskName(structure);
export const strikeText = (k: number) => num(k, Number.isInteger(k) ? 0 : 1);
export const legLabel = (l: { side: string; type: string; strike: number }) => `${l.side === 'SELL' ? '−' : '+'}1 ${l.type[0]} ${strikeText(l.strike)}`;

export const toLeg = (l: { side: string; type: string; strike: number }): Leg => ({ side: l.side as Leg['side'], type: l.type[0] as Leg['type'], strike: l.strike });
export const toIdeaLegs = (legs: { side: string; type: string; strike: number; expiration?: string | null }[], expiration = ''): IdeaLeg[] => legs.map(l => ({ ...toLeg(l), expiration: l.expiration ?? expiration }));
export const toFullLegs = (legs: IdeaLeg[]): FullLeg[] => legs.map(l => ({ side: l.side, quantity: 1, multiplier: 100, type: l.type === 'C' ? 'CALL' : 'PUT', strike: l.strike, expiration: l.expiration }));

const quoted = (chain: TradeChain, type: string, strike: number) => chain.rows.some(r => r.type === type && r.strike === strike && (r.bid ?? 0) > 0 && (r.ask ?? 0) > 0);
/** Las patas vendidas quedan entre las compradas: mover una no puede convertir la idea en otra sin querer. */
const keepsShape = (before: IdeaLeg[], after: IdeaLeg[]) => classify(before) === 'custom' || classify(before) === classify(after);
/**
 * Mueve una pata al strike con bid y ask más cercano que no la cruce con otra. Si ninguno sirve, queda donde estaba.
 */
export function moveLeg(legs: IdeaLeg[], i: number, price: number, chain: TradeChain): IdeaLeg[] {
  const leg = legs[i], strikes = chain.rows.filter(r => r.type === leg.type && quoted(chain, leg.type, r.strike)).map(r => r.strike).sort((a, b) => Math.abs(a - price) - Math.abs(b - price));
  for (const strike of strikes.slice(0, 12)) {
    if (strike === leg.strike) return legs;
    const moved = legs.map((l, j) => j === i ? { ...l, strike } : l), clash = moved.some((l, j) => j !== i && l.type === leg.type && l.strike === strike && l.expiration === leg.expiration);
    if (!clash && keepsShape(legs, moved)) return moved;
  }
  return legs;
}
/** El strike siguiente o anterior con cotización, para los botones y el teclado. */
export function stepLeg(legs: IdeaLeg[], i: number, dir: 1 | -1, chain: TradeChain): IdeaLeg[] {
  const leg = legs[i], ahead = chain.rows.filter(r => r.type === leg.type && (r.strike - leg.strike) * dir > 0 && quoted(chain, leg.type, r.strike)).map(r => r.strike).sort((a, b) => (a - b) * dir);
  for (const strike of ahead) { const moved = moveLeg(legs, i, strike, chain); if (moved !== legs && moved[i].strike === strike) return moved; }
  return legs;
}
/** Tocar un bid vende y tocar un ask compra; si la pata ya estaba, la saca o la da vuelta. */
export function toggleLeg(legs: IdeaLeg[], leg: IdeaLeg): IdeaLeg[] {
  const at = legs.findIndex(l => l.type === leg.type && l.strike === leg.strike && l.expiration === leg.expiration);
  if (at < 0) return legs.length >= 4 ? legs : [...legs, leg];
  return legs[at].side === leg.side ? legs.filter((_, i) => i !== at) : legs.map((l, i) => i === at ? leg : l);
}
