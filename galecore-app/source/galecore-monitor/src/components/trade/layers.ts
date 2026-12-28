import type { Decision, Layers, TradeLayer } from '../../api/desk';
import type { Paper, TradeChain, TradeEvent, TradeState } from '../../api/trade';
import type { ChatRef } from '../lab/chatRefs';
import { candleRef, decisionRef } from '../../api/hilo';
import { day, num } from './format';

/** Una marca sobre una rueda: entrada, salida o una espera. */
export interface DayMark { date: string; kind: 'in' | 'out' | 'wait'; text: string }
export interface LayerOption { id: string; name: string; missing: string | null }

/** Qué capas se pueden prender. La que no se puede dice por qué, en el mismo selector. */
export function layerOptions(p: { practice: boolean; layers: Layers | null; error: string; chain: TradeChain | null; state: TradeState; operations: DayMark[]; waits: DayMark[] | null }): LayerOption[] {
  const base: LayerOption[] = [{ id: 'niveles', name: 'Medias 50 y 200', missing: null }, { id: 'recorridos', name: 'Recorridos comparables', missing: p.state.move?.medianAbsPct == null ? 'falta historia' : null }];
  if (p.practice) return base;
  const series = p.layers?.layers.map(l => ({ id: l.id, name: l.name, missing: l.points.length ? null : (l.problem ?? 'sin datos').replace(/\.$/, '').toLowerCase() }))
    ?? [['vix', 'VIX'], ['rsp', 'RSP / SPY'], ['us2y', 'Tasa EE. UU. 2 años'], ['hy', 'Crédito high yield']].map(([id, name]) => ({ id, name, missing: p.error ? 'no se pudo leer' : 'leyendo' }));
  const walls = p.chain && [p.chain.callWall, p.chain.putWall, p.chain.gammaZero].some(v => v != null);
  return [...base, ...series, { id: 'gamma', name: 'Niveles de gamma', missing: walls ? null : p.chain ? 'sin interés abierto suficiente' : 'leyendo' },
    { id: 'operaciones', name: 'Operaciones', missing: p.operations.length ? null : 'todavía no hay' }, { id: 'esperas', name: 'Esperas', missing: p.waits == null ? 'no se pudo leer' : p.waits.length ? null : 'todavía no hay' }];
}

export const operationMarks = (paper: Paper | null): DayMark[] => !paper ? [] : [...paper.book.closed, ...(paper.book.open ? [paper.book.open] : [])].flatMap(({ position: x }) => [
  { date: x.entryAt.slice(0, 10), kind: 'in' as const, text: `Entrada ${num(x.entryCredit, 2, true)}` }, ...(x.exitAt ? [{ date: x.exitAt.slice(0, 10), kind: 'out' as const, text: `Salida ${x.realizedPnl == null ? 'sin resultado' : `${num(x.realizedPnl, 0, true)} USD`}` }] : [])]);
export const waitMarks = (decisions: Decision[]): DayMark[] => decisions.filter(d => d.kind === 'esperar' && d.session).map(d => ({ date: d.session!, kind: 'wait', text: `Esperaste: ${d.reason}` }));

export const layerLine = (l: TradeLayer) => `${l.name} ${num(l.last, l.unit === 'pb' ? 0 : 2)} ${l.unit}`;
export const layerSub = (l: TradeLayer) => [l.change5 == null ? '' : `5 ruedas ${num(l.change5, l.unit === 'pb' ? 0 : 2, true)}`, l.percentile == null ? '' : `p${num(l.percentile, 0)} del año`, `al ${day(l.lastDate)}`].filter(Boolean).join(' · ');

/** La rueda y la decisión como referencias del chat: viajan con la pregunta y desde ahí se vuelve a la misma vela. */
export const candleRefOf = (b: { t: string; c: number }, change: number | null): ChatRef => ({ id: candleRef(b.t), kind: 'gráfico', label: `SPY · ${day(b.t, true)}`, summary: `Rueda del ${b.t}: cerró ${num(b.c)}${change == null ? '' : ` (${num(change, 2, true)} %)`}`,
  tools: ['galecore get trade.spy_state', 'galecore get trade.layers', `galecore get news.by_ticker --param tickers=SPY --param day=${b.t}`] });
export const decisionRefOf = (d: Decision): ChatRef => ({ id: decisionRef(d.id, d.session), kind: 'decisión', label: `Decisión del ${day(d.session ?? d.at, true)}`,
  summary: `${d.kind}${d.direction ? ` (${d.direction})` : ''}: ${d.reason}${d.reviewIf ? ` · revisar si ${d.reviewIf}` : ''}${d.reviewOn ? ` · revisar el ${d.reviewOn}` : ''} · id ${d.id} · tesis ${d.thesisId}`, tools: ['galecore get account.trade_decisions'] });

/** Lo que se le pregunta al chat por una rueda. Las coincidencias van como coincidencias. */
export function candleText(b: { t: string; o: number; h: number; l: number; c: number }, change: number | null, events: TradeEvent[]) {
  return `SPY, rueda del ${day(b.t, true)}: abrió ${num(b.o)}, máximo ${num(b.h)}, mínimo ${num(b.l)}, cerró ${num(b.c)}${change == null ? '' : ` (${num(change, 2, true)} %)`}.${events.length ? ` Ese día: ${events.map(e => `${e.name} (${e.source})`).join(', ')}.` : ' Sin eventos registrados ese día.'}\n\n¿Qué se sabe de ese movimiento? Separá lo que coincidió en el día de lo que está demostrado que lo causó, con fuentes.`;
}
