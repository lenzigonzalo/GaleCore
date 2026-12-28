import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ExitView, StructureView, TradeChain, TradeEvent, TradeState } from '../../api/trade';
import type { Decision, TradeLayer } from '../../api/desk';
import { Button } from '../common/Button';
import { candleRefOf, candleText, DayMark, decisionRefOf, layerLine, layerSub } from './layers';
import { DayNews } from './DayNews';
import type { ChatRef } from '../lab/chatRefs';
import type { ChatOrigin } from '../../api/hilo';
import { compact, day, num, pct, usd } from './format';
import { deskName, strikesOf } from './Desk';

export type DeskView = 'precio' | 'volatilidad' | 'payoff' | 'escenarios' | 'impacto';
export interface DeskLeg { side: string; type: string; strike: number }
/** Hasta dónde mira el gráfico: el vencimiento elegido o el de la posición abierta. */
export interface Horizon { label: string; dte: number; impliedPct: number | null }

const EVENTS: [RegExp, string, number][] = [[/^Empleo/, 'NFP', 0], [/CPI/, 'CPI', 1], [/Fed/, 'FOMC', 0]];
/** Los eventos con fecha conocida hasta el vencimiento, en orden. */
export const planned = (state: TradeState, dte: number) => state.events.flatMap(e => { const hit = EVENTS.find(([name]) => name.test(e.name)); return hit && e.days >= 0 && e.days <= dte ? [{ text: hit[1], days: e.days }] : []; }).sort((a, b) => a.days - b.days);
/** Los mismos eventos, separados por la salida: mover la salida cambia cuáles atraviesa la operación, no el vencimiento. */
export const crossing = (state: TradeState, dte: number, exitDays: number) => planned(state, dte).map(e => ({ ...e, inside: e.days <= exitDays }));
const strikeText = (k: number) => num(k, Number.isInteger(k) ? 0 : 1);

function useSize() {
  const ref = useRef<HTMLDivElement>(null), [size, set] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const watch = new ResizeObserver(() => set({ w: el.clientWidth, h: el.clientHeight }));
    watch.observe(el); return () => watch.disconnect();
  }, []);
  return { ref, ...size };
}

/** El gráfico grande de la mesa: precio con las patas encima, volatilidad o payoff. Dibuja lo que llega de la API; no valúa. */
export function DeskChart(p: { view: DeskView; state: TradeState; price: number; range: number; layer: string; series: TradeLayer | null; past: TradeEvent[]; marks: DayMark[]; notes?: DayMark[]; decisions?: Decision[]; onAsk?: (text: string, refs?: ChatRef[]) => void; onOrigin?: (o: ChatOrigin) => void;
  /** La rueda fijada, si la maneja la mesa (así la puede abrir el chat o el calendario). */ pin?: string | null; onPin?: (t: string | null) => void; /** Las noticias del día: sólo en vivo. */ news?: boolean; chain: TradeChain | null; structure: StructureView | null;
  legs: DeskLeg[]; horizon: Horizon | null; onMove?: (leg: number, strike: number) => void;
  exitDays?: number | null; sessions?: number[]; onExit?: (days: number) => void; outcome?: ExitView | null; outcomeError?: string }) {
  const { ref, w, h } = useSize(), [cut, setCut] = useState<string | null>(null);
  // Una rueda pedida desde afuera se ve con lo de hoy: sale de «como ese día».
  useEffect(() => { if (p.pin) setCut(null); }, [p.pin]);
  const k = cut == null ? -1 : p.state.prices.findIndex(b => b.t === cut);
  return <div className="dk-chart" ref={ref}>{w > 200 && h > 120 && (p.view === 'precio' ? k >= 0 ? <><Price key={cut} {...asOf(p, k)} replay w={w} h={h}/><Replay state={p.state} k={k} decisions={p.decisions ?? []} onAsk={p.onAsk} onOrigin={p.onOrigin} back={() => setCut(null)}/></> : <Price {...p} onReplay={t => { p.onPin?.(null); setCut(t); }} w={w} h={h}/> : p.view === 'volatilidad' ? <Vol {...p} w={w} h={h}/> : p.view === 'escenarios' ? <Scenarios {...p} w={w} h={h}/> : <Payoff {...p} w={w} h={h}/>)}</div>;
}
type Drawn = Parameters<typeof DeskChart>[0] & { w: number; h: number; onReplay?: (t: string) => void; replay?: boolean };

/** El gráfico como se veía al cierre de esa rueda: sin velas, capas, eventos ni estructura posteriores. */
export function asOf(p: Parameters<typeof DeskChart>[0], k: number): Parameters<typeof DeskChart>[0] {
  const t = p.state.prices[k].t, cut = <T extends { date: string | null }>(list: T[]) => list.filter(e => e.date != null && e.date <= t);
  // El valor, el cambio y el percentil de la capa son de hoy: se rehacen con lo que había.
  // Tasa y crédito se publican la rueda siguiente: ese día todavía no se conocían.
  const late = p.series != null && ['us2y', 'hy'].includes(p.series.id), points = p.series?.points.filter(q => late ? q.t < t : q.t <= t) ?? [], end = points[points.length - 1], before = points[points.length - 6];
  const averages = Object.fromEntries(Object.entries(p.state.averages).map(([name, v]) => [name, v.slice(0, k + 1)]));
  return { ...p, state: { ...p.state, prices: p.state.prices.slice(0, k + 1), averages, events: [], move: null, partial: false }, price: p.state.prices[k].c, series: p.series && end ? { ...p.series, points, last: end.v, lastDate: end.t, change5: before ? end.v - before.v : null, percentile: null } : null,
    past: cut(p.past), marks: cut(p.marks), notes: cut(p.notes ?? p.marks), onAsk: undefined, onPin: undefined, pin: undefined, news: false, chain: null, structure: null, legs: [], horizon: null, exitDays: null, sessions: [], outcome: null };
}

const KIND = { esperar: 'Esperaste', descartar: 'Descartaste', borrador: 'Dejaste un borrador', revisar: 'Revisaste la posición' } as const;
/** Lo que se decidió ese día y, sólo si se pide, qué hizo SPY después. No es el resultado de una operación. */
function Replay({ state, k, decisions, onAsk, onOrigin, back }: { state: TradeState; k: number; decisions: Decision[]; onAsk?: (text: string, refs?: ChatRef[]) => void; onOrigin?: (o: ChatOrigin) => void; back: () => void }) {
  const [shown, setShown] = useState(false), t = state.prices[k].t, own = decisions.filter(d => d.session === t), close = state.prices[k].c;
  const leave = useRef(back); leave.current = back;
  useEffect(() => { const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); leave.current(); } }; document.addEventListener('keydown', key); return () => document.removeEventListener('keydown', key); }, []);
  // La vela en curso no es un cierre.
  const closed = state.partial ? state.prices.length - 1 : state.prices.length, move = (i: number) => i > k && i < closed ? pct((state.prices[i].c / close - 1) * 100) : 'todavía no pasó';
  const at = (date: string) => { const i = state.prices.findIndex(b => b.t >= date); return i < 0 ? closed : i; };
  return <section className="dk-pin replay" aria-label={`Como se veía el ${day(t, true)}`}><h3>Al {day(t, true)}<Button compact variant="ghost" autoFocus onClick={back}>Volver a hoy</Button></h3>
    {own.length === 0 ? <p>No guardaste ninguna decisión ese día.</p> : own.map(d => <div key={d.id}><p><b>{KIND[d.kind]}</b>: {d.reason}{d.reviewIf ? ` · Lo revisabas si: ${d.reviewIf}` : ''}</p>
      {d.alternatives.length > 0 && <ul>{d.alternatives.map((a, i) => <li key={i}>{deskName(a.structure)} {strikesOf(a.legs)} · {num(a.credit, 2, true)}{a.chosen ? ' · elegida' : ''}</li>)}</ul>}
      <DecisionLinks d={d} onAsk={onAsk} onOrigin={onOrigin}/></div>)}
    {!shown ? <Button compact onClick={() => setShown(true)}>Ver qué pasó después</Button> : <><dl>{[1, 5, 20].map(n => <React.Fragment key={n}><dt>{n === 1 ? 'SPY a 1 rueda' : `SPY a ${n} ruedas`}</dt><dd>{move(k + n)}</dd></React.Fragment>)}
      {own.filter(d => d.plan).slice(-1).map(d => <React.Fragment key="exit"><dt>SPY a la salida, {day(d.plan!.exitOn)}</dt><dd>{move(at(d.plan!.exitOn))}</dd></React.Fragment>)}</dl><p>Es el movimiento de SPY, no el resultado de una operación.</p></>}</section>;
}

/** Preguntar por una decisión guardada, o volver al chat del que salió. */
function DecisionLinks({ d, onAsk, onOrigin }: { d: Decision; onAsk?: (text: string, refs?: ChatRef[]) => void; onOrigin?: (o: ChatOrigin) => void }) {
  if (!onAsk && !(d.origin?.chat && onOrigin)) return null;
  return <div className="dk-links">{onAsk && <Button compact onClick={() => onAsk(`¿Por qué decidí esto el ${day(d.session ?? d.at, true)} y qué cambió desde entonces?`, [decisionRefOf(d)])}>Preguntar en el chat</Button>}
    {d.origin?.chat && onOrigin && <Button compact variant="ghost" title={d.origin.title ?? undefined} onClick={() => onOrigin(d.origin!)}>Abrir el chat de origen</Button>}</div>;
}

/** Resultado el día de la salida según SPY y la volatilidad, y al vencimiento. Los números vienen de la API. */
function Scenarios({ outcome: o, outcomeError, legs, exitDays }: Drawn) {
  if (!o) return <p className="dk-empty">{outcomeError || (!legs.length ? 'Elegí una estructura.' : exitDays == null ? 'Elegí la salida.' : exitDays <= 0 ? 'Llegó la salida planeada.' : 'Calculando.')}</p>;
  const top = Math.max(1, ...[...o.atExit.flat(), ...o.atExpiry].map(Math.abs));
  const cells = (row: number[]) => row.map((v, i) => <td key={i} style={{ background: `color-mix(in srgb, var(${v >= 0 ? '--positive' : '--negative'}) ${Math.round(6 + 34 * Math.abs(v) / top)}%, transparent)` }}>{num(v, 0, true)}</td>);
  const end = o.exitDays >= o.dte;
  return <div className="dk-scen"><table className="dk-table"><thead><tr><th>SPY</th>{o.moves.map(m => <th key={m}>{num(m, 0, true)} %<span>{num(o.spot * (1 + m / 100), 0)}</span></th>)}</tr></thead>
    <tbody>{!end && o.volShifts.map((s, i) => <tr key={s}><td>{s === 0 ? 'IV igual' : `IV ${num(s, 0, true)}`}</td>{cells(o.atExit[i])}</tr>)}<tr className="end"><td>Al vencer</td>{cells(o.atExpiry)}</tr></tbody></table>
    <p>{end ? 'USD netos al vencimiento.' : `USD netos saliendo en ${o.exitDays} días. Estimado con la misma variación de IV en todas las patas y ${usd(o.exitSpreadUsd)} de spread al salir.`}</p></div>;
}

function Price({ state, price, range, layer, series, past, marks: dayMarks, notes = dayMarks, decisions = [], onAsk, onOrigin, onReplay, pin: held, onPin, news, replay, chain, structure, legs, horizon, onMove, exitDays, sessions = [], onExit, w, h }: Drawn) {
  const svg = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<{ i: number; strike: number } | null>(null), [at, setAt] = useState<number | null>(null), [pull, setPull] = useState<number | null>(null), [own, setOwn] = useState<string | null>(null), pin = onPin ? held ?? null : own, setPin = onPin ?? setOwn, moved = useRef(false);
  const levels = layer === 'niveles', strip = series && series.points.length > 1 ? 104 : 0;
  const shown = drag ? legs.map((l, i) => i === drag.i ? { ...l, strike: drag.strike } : l) : legs;
  // Con la rueda en curso, la última vela sigue al precio que muestra la cabecera.
  const bars = state.prices.slice(-range).map((b, i, all) => state.partial && i === all.length - 1 ? { ...b, c: price, h: Math.max(b.h, price), l: Math.min(b.l, price) } : b), offset = state.prices.length - bars.length, n = bars.length;
  const ratio = state.move && state.move.dte ? state.move.sessions / state.move.dte : 5 / 7;
  const ahead = horizon ? Math.max(1, Math.round(horizon.dte * ratio)) : 1;
  const right = w - 158, bottom = h - 60 - strip, step = right / (n + ahead + 1), x = (i: number) => (i + .5) * step, now = x(n - 1), end = x(n - 1 + ahead);
  const implied = horizon?.impliedPct == null ? null : horizon.impliedPct / 100;
  // La mitad de los recorridos de igual plazo se movió menos que esto; sin dirección.
  const typical = layer === 'recorridos' && state.move?.medianAbsPct != null && state.move.label === horizon?.label ? state.move.medianAbsPct / 100 : null;
  // La escala no se mueve mientras se arrastra: usa las patas confirmadas.
  const values = [...bars.flatMap(b => [b.l, b.h]), price, ...legs.map(l => l.strike), ...(implied == null ? [] : [price * (1 + implied), price * (1 - implied)])];
  const pad = (Math.max(...values) - Math.min(...values)) * .04 || 1, lo = Math.min(...values) - pad, hi = Math.max(...values) + pad;
  const y = (v: number) => (hi - v) / (hi - lo) * bottom;
  const gap = hi - lo > 110 ? 20 : 10, ticks: number[] = []; for (let v = Math.ceil(lo / gap) * gap; v < hi; v += gap) ticks.push(v);
  const cone = (sign: number, size: number) => Array.from({ length: 41 }, (_, i) => `${now + (end - now) * i / 40},${y(price * (1 + sign * Math.sqrt(i / 40) * size))}`).join(' ');
  const volume = Math.max(1, ...bars.map(b => b.v || 0)), byDay = useMemo(() => new Map(series?.points.map(q => [q.t, q.v]) ?? []), [series]);
  const line = strip ? bars.flatMap((b, i) => byDay.has(b.t) ? [{ i, v: byDay.get(b.t)! }] : []) : [], s0 = Math.min(...line.map(q => q.v)), s1 = Math.max(...line.map(q => q.v));
  const sy = (v: number) => h - 8 - (s1 === s0 ? .5 : (v - s0) / (s1 - s0)) * (strip - 46);
  const averages = (['50', '200'] as const).map(k => ({ k, color: k === '50' ? 'var(--series-1)' : 'var(--series-2)', values: (state.averages[k] ?? []).slice(offset) }));
  const same = chain && horizon && chain.expiry.label === horizon.label;
  const walls = layer === 'gamma' && same ? ([['Call wall', chain!.callWall], ['Gamma 0', chain!.gammaZero], ['Put wall', chain!.putWall]] as [string, number | null][]).filter(l => l[1] != null && l[1]! > lo && l[1]! < hi) as [string, number][] : [];
  const dated = !horizon ? [] : EVENTS.flatMap(([name, text, row]) => state.events.filter(q => name.test(q.name) && q.days >= 0 && q.days <= horizon.dte).slice(0, sessions.length ? 2 : 1).map(e => ({ text, row, e })));
  // Con el plan de salida pueden caer dos eventos pegados: cada rótulo va al renglón que tiene más lugar.
  if (sessions.length) { const last = [-1e9, -1e9]; dated.sort((a, b) => a.e.days - b.e.days).forEach(d => { const z = now + d.e.days / horizon!.dte * (end - now); d.row = z - last[0] >= 46 || last[0] <= last[1] ? 0 : 1; last[d.row] = z; }); }
  const marks = [
    { text: 'SPY', v: price, color: 'var(--canvas)', bold: true, spot: true },
    ...(implied == null ? [] : [{ text: 'Straddle +', v: price * (1 + implied), color: 'var(--interaction)' }, { text: 'Straddle −', v: price * (1 - implied), color: 'var(--interaction)' }]),
    ...walls.map(([text, v]) => ({ text, v, color: 'var(--series-3)' })),
    ...(!drag && structure ? structure.breakevens.map(v => ({ text: 'Equilibrio', v, color: 'var(--text-2)' })) : []),
    ...(typical == null ? [] : [{ text: 'Mediana +', v: price * (1 + typical), color: 'var(--series-2)' }, { text: 'Mediana −', v: price * (1 - typical), color: 'var(--series-2)' }]),
    ...(levels ? averages.flatMap(a => { const v = a.values[a.values.length - 1]; return v == null ? [] : [{ text: 'MM' + a.k, v, color: a.color }]; }) : []),
    ...shown.map(l => ({ text: `${l.side === 'SELL' ? '−1' : '+1'} ${l.type[0]}`, v: l.strike, color: 'var(--text-1)', bold: true, leg: true })),
  ].map(m => ({ spot: false, leg: false, bold: false, ...m, py: y(m.v) })).sort((a, b) => a.py - b.py);
  for (let k = 0; k < 40; k++) for (let i = 1; i < marks.length; i++) { const d = 20 - (marks[i].py - marks[i - 1].py); if (d > 0) { marks[i].py += d / 2; marks[i - 1].py -= d / 2; } }
  const cuts = structure && structure.payoff.length > 1 && !drag ? [lo, ...[...structure.breakevens].sort((a, b) => a - b).filter(b => b > lo && b < hi), hi] : [];
  const result = (v: number) => structure!.payoff.reduce((a, b) => Math.abs(b.price - v) < Math.abs(a.price - v) ? b : a).atExpiry;
  const allowed = (i: number, clientY: number) => {
    const v = hi - (clientY - svg.current!.getBoundingClientRect().top) / bottom * (hi - lo), type = legs[i].type[0];
    const rows = (chain?.rows ?? []).filter(r => r.type === type); if (!rows.length) return null;
    return rows.reduce((a, b) => Math.abs(b.strike - v) < Math.abs(a.strike - v) ? b : a).strike;
  };
  const bar = at == null ? null : bars[at], out = pull ?? (exitDays != null && exitDays > 0 ? exitDays : null), dayX = (d: number) => now + d / Math.max(1, horizon?.dte ?? 1) * (end - now);
  const nearest = (clientX: number) => { const d = (clientX - svg.current!.getBoundingClientRect().left - now) / (end - now) * horizon!.dte; return [...sessions.filter(q => q < horizon!.dte), horizon!.dte].reduce((a, b) => Math.abs(b - d) < Math.abs(a - d) ? b : a); };
  const change = (i: number) => { const before = i > 0 ? bars[i - 1].c : state.prices[offset - 1]?.c; return before ? (bars[i].c / before - 1) * 100 : null; };
  const eventsOf = (t: string) => past.filter(e => e.date === t), marksOf = (t: string) => dayMarks.filter(m => m.date === t);
  const pinned = pin == null ? -1 : bars.findIndex(b => b.t === pin), P = pinned < 0 ? null : bars[pinned];
  const dayAt = (clientX: number) => { const i = Math.floor((clientX - svg.current!.getBoundingClientRect().left) / step); return i >= 0 && i < n ? i : null; };
  const unpin = () => { setPin(null); svg.current?.focus(); };
  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && pin) { e.preventDefault(); setPin(null); return; }
    if ((e.key === 'Enter' || e.key === ' ') && at != null) { e.preventDefault(); setPin(bars[at].t); return; }
    const d = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0; if (!d) return; e.preventDefault(); setAt(Math.max(0, Math.min(n - 1, (at ?? n) + d)));
  };
  return <>{P ? <section className={'dk-pin' + (x(pinned) < right / 2 ? ' right' : '')} aria-label={`Rueda del ${day(P.t, true)}`} onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); unpin(); } }}><h3>{day(P.t, true)}<Button compact variant="ghost" autoFocus onClick={unpin}>Cerrar</Button></h3>
      <dl><dt>Cierre</dt><dd>{num(P.c)} · {pct(change(pinned))}</dd><dt>Apertura</dt><dd>{num(P.o)}</dd><dt>Rango</dt><dd>{num(P.l)}–{num(P.h)} · {pct((P.h - P.l) / P.l * 100, 1, false)}</dd><dt>Volumen</dt><dd>{P.v ? compact(P.v) : '—'}</dd>{series && <><dt>{series.name}</dt><dd>{byDay.has(P.t) ? `${num(byDay.get(P.t), series.unit === 'pb' ? 0 : 2)} ${series.unit}` : '—'}</dd></>}</dl>
      <ul>{eventsOf(P.t).map(e => <li key={e.name}>{e.name}{e.time ? ` · ${e.time} NY` : ''} · {e.source}</li>)}{notes.filter(m => m.date === P.t).map((m, i) => <li key={'m' + i}>{m.text}</li>)}<li>Velas: DXLink</li></ul>
      {!replay && decisions.filter(d => d.session === P.t).slice(-1).map(d => <DecisionLinks key={d.id} d={d} onAsk={onAsk} onOrigin={onOrigin}/>)}
      {onAsk && <Button compact onClick={() => onAsk(candleText(P, change(pinned), eventsOf(P.t)), [candleRefOf(P, change(pinned))])}>Preguntar por esta rueda</Button>}{onReplay && pinned < n - 1 && <Button compact onClick={() => onReplay(P.t)}>Ver como ese día</Button>}
      {news && <DayNews date={P.t}/>}</section>
    : <div className="dk-read">{bar ? `${day(bar.t)}  ${num(bar.c)}  ${pct(change(at!))}  rango ${pct((bar.h - bar.l) / bar.l * 100, 1, false)}${bar.v ? `  vol ${compact(bar.v)}` : ''}${[...eventsOf(bar.t).map(e => e.name), ...marksOf(bar.t).map(m => m.text)].map(t => '\n' + t).join('')}` : ''}</div>}
    <svg ref={svg} width={w} height={h} role="img" tabIndex={0} onKeyDown={key} onClick={e => { if (moved.current) { moved.current = false; return; } const i = dayAt(e.clientX); if (i != null) setPin(bars[i].t); }} aria-label={`SPY y ${shown.length ? 'las patas elegidas' : 'su movimiento implícito'}${horizon ? ` hasta ${day(horizon.label)}` : ''}`}
      onPointerMove={e => { if (pull != null) { setPull(nearest(e.clientX)); return; } if (drag) { const k = allowed(drag.i, e.clientY); if (k != null && k !== drag.strike) setDrag({ ...drag, strike: k }); return; } setAt(dayAt(e.clientX)); }}
      onPointerLeave={() => { if (!drag) setAt(null); }} onPointerCancel={() => { setDrag(null); setPull(null); }}
      onPointerUp={() => { if (pull != null) { const d = pull; setPull(null); if (d !== exitDays) onExit?.(d); return; } if (!drag) return; const d = drag; setDrag(null); if (d.strike !== legs[d.i].strike) onMove?.(d.i, d.strike); }} onPointerDown={() => { moved.current = false; }}>
      {ticks.map(v => <g key={v}><line x1={0} x2={right} y1={y(v)} y2={y(v)} className="dk-grid"/>{y(v) > 8 && marks.every(m => Math.abs(m.py - y(v)) > 19) && <text x={w - 14} y={y(v) + 5} textAnchor="end">{v}</text>}</g>)}
      {bars.map((b, i) => i > 0 && b.t.slice(0, 7) !== bars[i - 1].t.slice(0, 7) && /^\d{4}-/.test(b.t) && x(i) < now - 40 ? <text key={b.t} x={x(i)} y={bottom + 20} textAnchor="middle">{day(b.t).split(' ')[1]}</text> : null)}
      <line x1={now + step / 2} x2={now + step / 2} y1={0} y2={bottom + 4} className="dk-today"/><text x={now + step / 2} y={bottom + 20} textAnchor="middle" className="strong">{replay ? day(bars[n - 1].t) : 'hoy'}</text>
      {horizon && <text x={end} y={bottom + 20} textAnchor="middle" className="strong">{day(horizon.label)}</text>}
      {dated.map(({ text, row, e }) => { const z = now + e.days / horizon!.dte * (end - now); return <g key={text + e.days} opacity={out != null && e.days > out ? .4 : 1}><title>{`${e.name} · ${day(e.date)}${e.time ? ` ${e.time} Nueva York` : ''} · ${e.source}`}</title><line x1={z} x2={z} y1={0} y2={bottom} className="dk-event"/><text x={z} y={bottom + (row ? 54 : 38)} textAnchor={w < 600 && text === 'FOMC' ? 'start' : 'middle'} className="event">{text}</text></g>; })}
      {walls.map(([text, v]) => <line key={text} x1={0} x2={right} y1={y(v)} y2={y(v)} stroke="var(--series-3)" strokeDasharray="1 5"/>)}
      {levels && averages.map(a => <polyline key={a.k} fill="none" stroke={a.color} strokeWidth={1.5} points={a.values.flatMap((v, i) => v == null || v < lo || v > hi ? [] : [`${x(i)},${y(v)}`]).join(' ')}/>)}
      {bars.map((b, i) => b.v > 0 && <rect key={'v' + i} x={x(i) - Math.max(1.5, step * .62) / 2} width={Math.max(1.5, step * .62)} y={bottom - b.v / volume * bottom * .14} height={b.v / volume * bottom * .14} fill="var(--text-3)" opacity={.4}/>)}
      {bars.map((b, i) => { const color = b.c >= b.o ? 'var(--positive)' : 'var(--negative)', bw = Math.max(1.5, step * .62); return <g key={i}><line x1={x(i)} x2={x(i)} y1={y(b.h)} y2={y(b.l)} stroke={color}/><rect x={x(i) - bw / 2} width={bw} y={y(Math.max(b.o, b.c))} height={Math.max(1, Math.abs(y(b.o) - y(b.c)))} fill={color}/></g>; })}
      {bars.map((b, i) => eventsOf(b.t).some(e => e.kind !== 'vencimiento' && e.kind !== 'feriado') && <circle key={'e' + i} cx={x(i)} cy={bottom - 4} r={3} fill="var(--warning)"/>)}
      {bars.flatMap((b, i) => marksOf(b.t).map((m, j) => { const up = m.kind !== 'out', cy = up ? y(b.l) + 12 : y(b.h) - 12; return <path key={`m${i}-${j}`} d={m.kind === 'wait' ? `M${x(i)} ${cy - 6}l6 6l-6 6l-6-6z` : up ? `M${x(i)} ${cy - 6}l6 11h-12z` : `M${x(i)} ${cy + 6}l6-11h-12z`} fill="var(--interaction)" stroke="var(--canvas)"/>; }))}
      {strip > 0 && series && <g><line x1={0} x2={w} y1={h - strip + 2} y2={h - strip + 2} className="dk-grid"/><text x={0} y={h - strip + 20} className="title">{layerLine(series)}</text><text x={right} y={h - strip + 20} textAnchor="end">{layerSub(series)}</text>
        {line.length > 1 ? <><polyline fill="none" stroke="var(--series-1)" strokeWidth={1.5} points={line.map(q => `${x(q.i)},${sy(q.v)}`).join(' ')}/><text x={right + 10} y={h - strip + 44}>{num(s1, series.unit === 'pb' ? 0 : 2)}</text><text x={right + 10} y={h - 8}>{num(s0, series.unit === 'pb' ? 0 : 2)}</text></> : <text x={0} y={h - 30}>Sin datos en este período.</text>}</g>}
      {implied != null && [1, -1].map(s => <polyline key={s} fill="none" stroke="var(--interaction)" strokeWidth={1.5} points={cone(s, implied)}/>)}
      {typical != null && [1, -1].map(s => <polyline key={s} fill="none" stroke="var(--series-2)" strokeWidth={1.5} strokeDasharray="6 4" points={cone(s, typical)}/>)}
      <line x1={now} x2={right} y1={y(price)} y2={y(price)} stroke="var(--text-1)" strokeDasharray="2 4"/>
      {cuts.slice(1).map((v, i) => <rect key={i} x={right - 8} width={8} y={y(v)} height={y(cuts[i]) - y(v)} fill={result(i === 0 ? cuts[1] - 1 : i === cuts.length - 2 ? cuts[i] + 1 : (cuts[i] + v) / 2) > 0 ? 'var(--positive)' : 'var(--negative)'} opacity={.75}/>)}
      {shown.map((l, i) => <g key={i}><line x1={now + step / 2} x2={right} y1={y(l.strike)} y2={y(l.strike)} stroke="var(--text-1)" strokeWidth={l.side === 'SELL' ? 2 : 1} strokeDasharray={l.side === 'SELL' ? undefined : '5 4'}/>
        {onMove && <g className="dk-handle" data-leg={i} onPointerDown={e => { e.preventDefault(); e.stopPropagation(); moved.current = true; svg.current!.setPointerCapture?.(e.pointerId); setDrag({ i, strike: l.strike }); }}><rect x={right - 50} y={y(l.strike) - 12} width={38} height={24} fill="transparent"/><rect x={right - 44} y={y(l.strike) - 8} width={26} height={16} rx={4} fill="var(--text-1)"/><path d={`M${right - 37} ${y(l.strike) - 2.5}h12M${right - 37} ${y(l.strike) + 2.5}h12`} stroke="var(--canvas)" strokeWidth={1.5}/></g>}</g>)}
      {horizon && out != null && <g className={onExit ? 'dk-out' : undefined} onPointerDown={e => { if (!onExit) return; e.preventDefault(); e.stopPropagation(); moved.current = true; svg.current!.setPointerCapture?.(e.pointerId); setPull(out); }}>
        <rect x={dayX(out)} width={Math.max(0, end - dayX(out))} y={0} height={bottom} fill="var(--canvas)" opacity={.55} pointerEvents="none"/><line x1={dayX(out)} x2={dayX(out)} y1={24} y2={bottom} stroke="var(--interaction)" strokeWidth={2}/><rect x={dayX(out) - 8} width={16} y={24} height={bottom - 24} fill="transparent"/>
        <rect x={Math.min(dayX(out), right - 44) - 44} y={2} width={88} height={22} rx={4} fill="var(--interaction)"/><text x={Math.min(dayX(out), right - 44)} y={18} textAnchor="middle" style={{ fill: 'var(--canvas)', fontWeight: 600 }}>Salida {out}d</text></g>}
      {marks.map((m, i) => <g key={i}>{m.spot && <rect x={right + 4} y={m.py - 10} width={148} height={20} rx={3} fill="var(--text-1)"/>}<text x={right + 10} y={m.py + 5} style={{ fill: m.color, fontWeight: m.bold ? 600 : 400 }}>{m.text}</text><text x={w - 14} y={m.py + 5} textAnchor="end" style={{ fill: m.color, fontWeight: 600 }}>{m.leg ? strikeText(m.v) : num(m.v)}</text></g>)}
      {at != null && at < n && <line x1={x(at)} x2={x(at)} y1={0} y2={strip ? h : bottom} className="dk-cursor"/>}
      {pinned >= 0 && <line x1={x(pinned)} x2={x(pinned)} y1={0} y2={bottom} className="dk-today"/>}
    </svg></>;
}

const spread = (values: number[], size: number) => { const lo = Math.floor(Math.min(...values) / size) * size, hi = Math.ceil(Math.max(...values) / size) * size; return { lo, hi: hi === lo ? lo + size : hi }; };
function Axes({ left, top, w, h, xs, ys, x, y, xText }: { left: number; top: number; w: number; h: number; xs: number[]; ys: number[]; x: (v: number) => number; y: (v: number) => number; xText: (v: number) => string }) {
  return <>{ys.map(v => <g key={'y' + v}><line x1={left} x2={left + w} y1={y(v)} y2={y(v)} className="dk-grid"/><text x={left - 8} y={y(v) + 5} textAnchor="end">{num(v, 0)}</text></g>)}{xs.map(v => <text key={'x' + v} x={x(v)} y={top + h + 20} textAnchor="middle">{xText(v)}</text>)}</>;
}

function Vol({ state, chain, legs, horizon, w, h }: Drawn) {
  const top = 32, ph = h - top - 34, pw = (w - 130) / 2, left = 40, second = pw + 110;
  const term = state.term.filter(t => t.atmIv != null), rv = state.metrics.find(m => m.id === 'vol.rv21')?.value ?? null;
  const curves = useMemo(() => (['P', 'C'] as const).map(type => (chain?.rows ?? []).filter(r => r.type === type && r.iv != null && Math.abs(r.strike / chain!.spot - 1) < .08 && (type === 'P' ? r.strike <= chain!.spot : r.strike >= chain!.spot)).sort((a, b) => a.strike - b.strike)), [chain]);
  const all = curves.flat();
  if (term.length < 2) return <p className="dk-empty">Sin volatilidad por vencimiento.</p>;
  const max = Math.max(...term.map(t => t.dte)), t = spread([...term.map(q => q.atmIv!), ...(rv == null ? [] : [rv])], 2);
  const x = (d: number) => left + Math.sqrt(d / max) * pw, y = (v: number) => top + (t.hi - v) / (t.hi - t.lo) * ph;
  const range = (a: number, b: number, s: number) => { const out = []; for (let v = a; v <= b; v += s) out.push(v); return out; };
  const days: number[] = []; term.forEach(q => { if (!days.length || x(q.dte) - x(days[days.length - 1]) > 42) days.push(q.dte); });
  const s = all.length ? spread(all.map(r => r.iv! * 100), 2) : { lo: 0, hi: 1 }, k0 = Math.min(...all.map(r => r.strike)), k1 = Math.max(...all.map(r => r.strike));
  const X = (k: number) => second + (k - k0) / (k1 - k0) * pw, Y = (v: number) => top + (s.hi - v) / (s.hi - s.lo) * ph;
  return <svg width={w} height={h} role="img" aria-label="Estructura temporal y skew">
    <text x={left} y={16} className="title">Estructura temporal · IV ATM</text>
    <Axes left={left} top={top} w={pw} h={ph} xs={days} ys={range(t.lo, t.hi, t.hi - t.lo > 14 ? 4 : 2)} x={x} y={y} xText={v => v + 'd'}/>
    {rv != null && <><line x1={left} x2={left + pw} y1={y(rv)} y2={y(rv)} stroke="var(--series-3)" strokeDasharray="5 4"/><text x={left + 6} y={y(rv) + (y(rv) < top + 20 ? 18 : -6)} style={{ fill: 'var(--series-3)' }}>RV 21r {num(rv)}</text></>}
    {EVENTS.map(([name, text, row]) => { const e = state.events.find(q => name.test(q.name) && q.days > 0 && q.days <= max); return e && <g key={text}><line x1={x(e.days)} x2={x(e.days)} y1={top} y2={top + ph} className="dk-event"/><text x={x(e.days)} y={top + ph - (row ? 24 : 6)} textAnchor="middle" className="event">{text}</text></g>; })}
    <polyline fill="none" stroke="var(--series-1)" strokeWidth={2} points={term.map(q => `${x(q.dte)},${y(q.atmIv!)}`).join(' ')}/>
    {term.map(q => { const on = q.label === horizon?.label; return <g key={q.label}><circle cx={x(q.dte)} cy={y(q.atmIv!)} r={on ? 6 : 4} fill={on ? 'var(--interaction)' : 'var(--series-1)'}/>{on && <text x={x(q.dte)} y={y(q.atmIv!) - 12} textAnchor="middle" style={{ fill: 'var(--interaction)', fontWeight: 600 }}>{num(q.atmIv)}</text>}</g>; })}
    <text x={second} y={16} className="title">Skew{chain ? ' ' + day(chain.expiry.label) : ''} · IV por strike</text>
    {all.length < 4 ? <text x={second} y={top + 30}>{chain ? 'Sin IV en este vencimiento' : 'Leyendo la cadena'}</text> : <>
      <Axes left={second} top={top} w={pw} h={ph} xs={range(Math.ceil(k0 / 20) * 20, k1, 20)} ys={range(s.lo, s.hi, 2)} x={X} y={Y} xText={v => String(v)}/>
      <line x1={X(chain!.spot)} x2={X(chain!.spot)} y1={top} y2={top + ph} stroke="var(--text-1)" strokeDasharray="2 4"/>
      {curves.map((rows, i) => <polyline key={i} fill="none" stroke={i ? 'var(--series-1)' : 'var(--series-2)'} strokeWidth={2} points={rows.map(r => `${X(r.strike)},${Y(r.iv! * 100)}`).join(' ')}/>)}
      {legs.map((l, i) => { const r = all.find(q => q.type === l.type[0] && q.strike === l.strike); return r && <circle key={i} cx={X(r.strike)} cy={Y(r.iv! * 100)} r={6} fill={l.side === 'SELL' ? 'var(--text-1)' : 'var(--canvas)'} stroke="var(--text-1)" strokeWidth={2}/>; })}
      <text x={second + pw} y={top + 18} textAnchor="end" style={{ fill: 'var(--series-2)' }}>Put 25Δ {num(chain!.expiry.putIv25)}</text><text x={second + pw} y={top + 38} textAnchor="end" style={{ fill: 'var(--series-1)' }}>Call 25Δ {num(chain!.expiry.callIv25)}</text></>}
  </svg>;
}

function Payoff({ structure: v, price, horizon, outcome, w, h }: Drawn) {
  const [at, setAt] = useState<number | null>(null);
  if (!v || v.payoff.length < 2) return <p className="dk-empty">Sin estructura para valuar.</p>;
  const left = 60, top = 28, pw = w - left - 20, ph = h - top - 34, pts = v.payoff.map(q => ({ x: q.price, end: q.atExpiry, now: outcome ? outcome.curve.find(c => c.price === q.price)?.pnl ?? null : q.today })), when = !outcome ? 'T+0' : outcome.exitDays >= outcome.dte ? 'Salida al vencer' : `Salida ${outcome.exitDays}d`;
  const move = horizon?.impliedPct == null ? .035 : horizon.impliedPct / 100, a = Math.max(pts[0].x, Math.min(price * (1 - move * 2.2), ...v.legs.map(l => l.strike - 5))), b = Math.min(pts[pts.length - 1].x, Math.max(price * (1 + move * 2.2), ...v.legs.map(l => l.strike + 5)));
  const inside = pts.filter(q => q.x >= a && q.x <= b), ys = inside.flatMap(q => q.now == null ? [q.end] : [q.end, q.now]), m = (Math.max(...ys) - Math.min(...ys)) * .1 || 10, lo = Math.min(...ys, 0) - m, hi = Math.max(...ys, 0) + m;
  const x = (p: number) => left + (p - a) / (b - a) * pw, y = (q: number) => top + (hi - q) / (hi - lo) * ph, s = b - a > 110 ? 20 : 10, xs: number[] = [], yt: number[] = [], ystep = hi - lo > 900 ? 200 : 100;
  for (let q = Math.ceil(a / s) * s; q <= b; q += s) xs.push(q); for (let q = Math.ceil(lo / ystep) * ystep; q <= hi; q += ystep) yt.push(q);
  const near = at == null ? null : inside.reduce((c, q) => Math.abs(q.x - at) < Math.abs(c.x - at) ? q : c);
  return <><div className="dk-read">{near ? `SPY ${num(near.x)}  Venc. ${usd(near.end, 0, true)}  ${when} ${usd(near.now, 0, true)}` : ''}</div>
    <svg width={w} height={h} role="img" aria-label="Resultado neto según el precio de SPY" onPointerLeave={() => setAt(null)} onPointerMove={e => { const q = a + (e.clientX - e.currentTarget.getBoundingClientRect().left - left) / pw * (b - a); setAt(q >= a && q <= b ? q : null); }}>
      {horizon?.impliedPct != null && <><rect x={x(price * (1 - move))} width={x(price * (1 + move)) - x(price * (1 - move))} y={top} height={ph} fill="var(--interaction)" opacity={.07}/><text x={x(price * (1 - move)) + 8} y={top + 18} style={{ fill: 'var(--interaction)' }}>± Straddle ATM</text></>}
      <Axes left={left} top={top} w={pw} h={ph} xs={xs} ys={yt} x={x} y={y} xText={q => String(q)}/>
      {[1, -1].map(q => <polygon key={q} fill={q > 0 ? 'var(--positive)' : 'var(--negative)'} opacity={.16} points={`${x(inside[0].x)},${y(0)} ${inside.map(z => `${x(z.x)},${y(q * Math.max(0, q * z.end))}`).join(' ')} ${x(inside[inside.length - 1].x)},${y(0)}`}/>)}
      <line x1={left} x2={left + pw} y1={y(0)} y2={y(0)} stroke="var(--text-2)"/><line x1={x(price)} x2={x(price)} y1={top} y2={top + ph} stroke="var(--text-1)" strokeDasharray="2 4"/>
      <polyline fill="none" stroke="var(--text-1)" strokeWidth={2} points={inside.map(q => `${x(q.x)},${y(q.end)}`).join(' ')}/>
      <polyline fill="none" stroke="var(--series-1)" strokeWidth={2} strokeDasharray="6 4" points={inside.flatMap(q => q.now == null ? [] : [`${x(q.x)},${y(q.now)}`]).join(' ')}/>
      {v.breakevens.map(q => <text key={q} x={x(q)} y={y(0) - 8} textAnchor="middle" className="strong">{num(q, 1)}</text>)}
      <text x={left + pw - 40 - when.length * 8.5} y={16} textAnchor="end" className="strong">— Vencimiento, neto</text><text x={left + pw} y={16} textAnchor="end" style={{ fill: 'var(--series-1)' }}>- - {when}</text>
      {near && <line x1={x(near.x)} x2={x(near.x)} y1={top} y2={top + ph} className="dk-cursor"/>}
    </svg></>;
}
