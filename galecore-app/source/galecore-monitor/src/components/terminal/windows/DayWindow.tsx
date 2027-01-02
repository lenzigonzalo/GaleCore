import React from 'react';
import type { Decision } from '../../../api/desk';
import type { ChatOrigin } from '../../../api/hilo';
import type { TradeEvent, TradeState } from '../../../api/trade';
import { Button } from '../../common/Button';
import type { ChatRef } from '../../lab/chatRefs';
import { DayNews } from '../../trade/DayNews';
import { candleRefOf, candleText, DayMark, decisionRefOf } from '../../trade/layers';
import { compact, day, num, pct } from '../../trade/format';

const DID = { esperar: 'Esperaste', descartar: 'Descartaste', borrador: 'Dejaste un borrador', revisar: 'Revisaste la posición' } as const;
/** Una rueda del gráfico: precios, qué coincidió, qué hiciste ese día y qué se publicó. */
export function DayWindow({ date, state, past, marks, decisions, onAsk, onOrigin }: { date: string; state: TradeState; past: TradeEvent[]; marks: DayMark[]; decisions: Decision[]; onAsk?: (text: string, refs?: ChatRef[]) => void; onOrigin?: (o: ChatOrigin) => void }) {
  const i = state.prices.findIndex(b => b.t === date), b = state.prices[i]; if (!b) return <p className="dk-warn">El {day(date, true)} no está en las ruedas del gráfico.</p>;
  const before = state.prices[i - 1], change = before ? (b.c / before.c - 1) * 100 : null, events = [...past, ...state.events].filter(e => e.date === date), mine = decisions.filter(d => d.session === date).slice(-2), done = marks.filter(m => m.date === date && m.kind !== 'wait');
  return <div className="tm-day"><dl><dt>Cierre</dt><dd>{num(b.c)} · {pct(change)}</dd><dt>Apertura</dt><dd>{num(b.o)}</dd><dt>Rango</dt><dd>{num(b.l)} a {num(b.h)}</dd><dt>Volumen</dt><dd>{b.v ? compact(b.v) : '—'}</dd></dl>
    {events.map(e => <p key={e.name}>{e.name}{e.time && `, ${e.time} de Nueva York`}</p>)}{done.map(m => <p key={m.text}>{m.text}</p>)}
    {mine.map(d => <div key={d.id}><p><b>{DID[d.kind]}:</b> {d.reason}</p>{onAsk && <Button compact onClick={() => onAsk(`Repasemos esta decisión del ${day(d.session ?? d.at, true)}: ${d.reason}`, [decisionRefOf(d)])}>Preguntar en el chat</Button>}{d.origin && onOrigin && <Button compact variant="ghost" onClick={() => onOrigin(d.origin!)}>Abrir el chat de origen</Button>}</div>)}
    {onAsk && <Button compact onClick={() => onAsk(candleText(b, change, events), [candleRefOf(b, change)])}>Preguntar por esta rueda</Button>}<DayNews date={date}/></div>;
}
