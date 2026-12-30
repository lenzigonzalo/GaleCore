import type { Decision } from '../../api/desk';
import type { Paper, TradeEvent, TradeState } from '../../api/trade';
import type { ChatRef } from '../lab/chatRefs';
import { candleRef, decisionRef } from '../../api/hilo';
import { day, num } from './format';

/** Una marca sobre una rueda: entrada, salida o una espera. */
export interface DayMark { date: string; kind: 'in' | 'out' | 'wait'; text: string }
export interface LayerOption { id: string; name: string; missing: string | null }

/** Qué capas se pueden prender en Práctica. La que no se puede dice por qué, en el mismo selector. */
export const layerOptions = (state: TradeState): LayerOption[] => [{ id: 'niveles', name: 'Medias 50 y 200', missing: null }, { id: 'recorridos', name: 'Recorridos comparables', missing: state.move?.medianAbsPct == null ? 'falta historia' : null }];

export const operationMarks = (paper: Paper | null): DayMark[] => !paper ? [] : [...paper.book.closed, ...(paper.book.open ? [paper.book.open] : [])].flatMap(({ position: x }) => [
  { date: x.entryAt.slice(0, 10), kind: 'in' as const, text: `Entrada ${num(x.entryCredit, 2, true)}` }, ...(x.exitAt ? [{ date: x.exitAt.slice(0, 10), kind: 'out' as const, text: `Salida ${x.realizedPnl == null ? 'sin resultado' : `${num(x.realizedPnl, 0, true)} USD`}` }] : [])]);
export const waitMarks = (decisions: Decision[]): DayMark[] => decisions.filter(d => d.kind === 'esperar' && d.session).map(d => ({ date: d.session!, kind: 'wait', text: `Esperaste: ${d.reason}` }));

/** La rueda y la decisión como referencias del chat: viajan con la pregunta y desde ahí se vuelve a la misma vela. */
export const candleRefOf = (b: { t: string; c: number }, change: number | null): ChatRef => ({ id: candleRef(b.t), kind: 'gráfico', label: `SPY · ${day(b.t, true)}`, summary: `Rueda del ${b.t}: cerró ${num(b.c)}${change == null ? '' : ` (${num(change, 2, true)} %)`}`,
  tools: ['galecore get trade.spy_state', 'galecore get trade.layers', `galecore get news.by_ticker --param tickers=SPY --param day=${b.t}`] });
export const decisionRefOf = (d: Decision): ChatRef => ({ id: decisionRef(d.id, d.session), kind: 'decisión', label: `Decisión del ${day(d.session ?? d.at, true)}`,
  summary: `${d.kind}${d.direction ? ` (${d.direction})` : ''}: ${d.reason}${d.reviewIf ? ` · revisar si ${d.reviewIf}` : ''}${d.reviewOn ? ` · revisar el ${d.reviewOn}` : ''} · id ${d.id} · tesis ${d.thesisId}`, tools: ['galecore get account.trade_decisions'] });

/** Lo que se le pregunta al chat por una rueda. Las coincidencias van como coincidencias. */
export function candleText(b: { t: string; o: number; h: number; l: number; c: number }, change: number | null, events: TradeEvent[]) {
  return `SPY, rueda del ${day(b.t, true)}: abrió ${num(b.o)}, máximo ${num(b.h)}, mínimo ${num(b.l)}, cerró ${num(b.c)}${change == null ? '' : ` (${num(change, 2, true)} %)`}.${events.length ? ` Ese día: ${events.map(e => `${e.name} (${e.source})`).join(', ')}.` : ' Sin eventos registrados ese día.'}\n\n¿Qué se sabe de ese movimiento? Separá lo que coincidió en el día de lo que está demostrado que lo causó, con fuentes.`;
}
