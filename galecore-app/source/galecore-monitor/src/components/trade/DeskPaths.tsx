import React, { useEffect, useRef, useState } from 'react';
import { Button } from '../common/Button';
import { HelpTip } from '../common/HelpTip';
import { exploreApi, Hold, ScenarioInput, Scenarios, Story } from '../../api/explore';
import { tradeError } from '../../api/trade';
import { Fig } from './Desk';
import { clock, day, num, tone, usd } from './format';

export interface Paths { data: Scenarios | null; error: string; busy: boolean; retry: () => void }
/** Los recorridos de lo que está armado o de lo abierto. `key` vacío: no se piden; `stamp` los renueva sin borrar los que hay. */
export function usePaths(body: { structures: ScenarioInput[]; includeOpen?: boolean }, key: string, stamp = ''): Paths {
  const [r, set] = useState<{ key: string; data: Scenarios | null; error: string }>({ key: '', data: null, error: '' }), [again, setAgain] = useState(0);
  useEffect(() => {
    if (!key) return; let on = true; set(p => p.key === key ? { ...p, error: '' } : { key, data: null, error: '' });
    const wait = window.setTimeout(() => exploreApi.scenarios(body).then(data => { if (on) set({ key, data, error: '' }); }, e => { if (on) set(p => ({ ...p, error: tradeError(e) })); }), 300);
    return () => { on = false; window.clearTimeout(wait); };
  }, [key, again, stamp]); // eslint-disable-line react-hooks/exhaustive-deps
  const own = r.key === key && !!key;
  return { data: own ? r.data : null, error: own ? r.error : '', busy: !!key && !(own && (r.data || r.error)), retry: () => setAgain(n => n + 1) };
}

const RULE = { objetivo: 'Objetivo', stop: 'Stop', fecha: 'Fecha de salida' } as const;
const ROLE: Record<string, string> = { antes_del_evento: 'Antes del dato', evento: 'Dato', despues_del_evento: 'Después del dato', objetivo: 'Se cumple el objetivo', stop: 'Se cumple el stop', salida: 'Salida', mitad: 'Mitad del plazo', fecha: 'Salida' };
/** Una frase con lo que se cumple primero en un recorrido. */
export function storyLine(s: Story): string {
  const e = s.results[0]?.exit; return e ? `${RULE[e.kind]} el ${day(e.date)}: ${usd(e.netUsd, 0, true)}` : 'Sin resultado';
}

/** Cómo llega SPY hasta la salida: cada recorrido con su resultado y la regla que se cumple primero. */
export function PathsView({ p, picked, onPick, empty }: { p: Paths; picked: string; onPick: (id: string) => void; empty: string }) {
  const ref = useRef<HTMLDivElement>(null), [w, setW] = useState(0), s = p.data, stories = s?.stories ?? [], on = stories.find(x => x.id === picked) ?? stories[0], c = s?.cases[0];
  useEffect(() => { const el = ref.current; if (!el || typeof ResizeObserver === 'undefined') return; const watch = new ResizeObserver(() => setW(el.clientWidth)); watch.observe(el); return () => watch.disconnect(); }, []);
  const dates = stories[0]?.path.map(q => q.date) ?? [], spot = s?.spot ?? 0, h = 250, left = 44, right = Math.max(left + 40, w - 16), bottom = h - 44;
  const legs = c?.legs.filter(l => l.side === 'SELL' && l.type !== 'STOCK') ?? [], values = [spot, ...stories.flatMap(x => x.path.map(q => q.spot)), ...legs.map(l => l.strike)], pad = (Math.max(...values) - Math.min(...values)) * .06 || 1, lo = Math.min(...values) - pad, hi = Math.max(...values) + pad;
  const x = (i: number) => left + (i + 1) / Math.max(1, dates.length) * (right - left), y = (v: number) => 12 + (hi - v) / (hi - lo) * (bottom - 12);
  const line = (q: Story) => [`${left},${y(spot)}`, ...q.path.map((d, i) => `${x(i)},${y(d.spot)}`)].join(' '), events = stories[0]?.path.flatMap((d, i) => d.events.length ? [{ i, name: d.events[0].split(' ')[0].replace('Inflación', 'CPI').replace('Decisión', 'Fed') }] : []) ?? [];
  const r = on?.results[0], end = r?.exit ? dates.indexOf(r.exit.date) : -1;
  return <div className="dk-paths" ref={ref}>
    {c && !c.open && c.operable === false && <p className="dk-warn" role="status">Paper no la dejaría enviar. {c.operableWhy?.join(' ')}</p>}
    {!s || !on ? <p className="dk-empty" role="status">{p.error ? <>{p.error} <Button compact onClick={p.retry}>Reintentar</Button></> : p.busy ? 'Calculando los recorridos. Puede tardar unos segundos.' : s?.missing.join(' ') || empty}</p> : <>
      {w > 200 && <svg width={w} height={h} role="img" aria-label={`Recorridos de SPY hasta el ${day(dates[dates.length - 1])}`}>
        {legs.map((l, i) => <g key={i}><line x1={left} x2={right} y1={y(l.strike)} y2={y(l.strike)} stroke="var(--text-2)" strokeDasharray="5 4"/><text x={left + 6} y={y(l.strike) - 5}>−1 {l.type[0]}</text><text x={left - 6} y={y(l.strike) + 5} textAnchor="end">{num(l.strike, 0)}</text></g>)}
        {events.map(e => <g key={e.i}><line x1={x(e.i)} x2={x(e.i)} y1={12} y2={bottom} className="dk-event"/><text x={x(e.i)} y={bottom + 18} textAnchor={right - x(e.i) < 30 ? 'end' : 'middle'} className="event">{e.name}</text></g>)}
        <text x={left} y={bottom + 36}>hoy</text><text x={right} y={bottom + 36} textAnchor="end" className="strong">{day(dates[dates.length - 1])}</text>
        {stories.filter(q => q !== on).map(q => <polyline key={q.id} fill="none" stroke="var(--text-3)" strokeWidth={1.5} points={line(q)}/>)}
        <polyline fill="none" stroke="var(--interaction)" strokeWidth={2.5} points={line(on)}/>
        {end >= 0 && <g><circle cx={x(end)} cy={y(on.path[end].spot)} r={6} fill={r!.exit!.kind === 'stop' ? 'var(--negative)' : r!.exit!.kind === 'objetivo' ? 'var(--positive)' : 'var(--interaction)'} stroke="var(--canvas)" strokeWidth={2}/><text x={x(end) - 10} y={y(on.path[end].spot) - 10} textAnchor="end" className="strong">SPY {num(on.path[end].spot, 0)}</text></g>}</svg>}
      <table className="dk-table dk-stories"><thead><tr><th>Si SPY…</th><th>Se cumple primero</th><th>Resultado</th><th>Sin salir</th></tr></thead><tbody>{stories.map(q => { const o = q.results[0], pick = () => onPick(q.id); return <tr key={q.id} tabIndex={0} aria-selected={q === on} onClick={pick} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } }}><td>{q.name}</td><td>{o?.exit ? `${o.exit.kind === 'fecha' ? 'Salida' : RULE[o.exit.kind]} · ${day(o.exit.date)}` : '—'}</td><td className={tone(o?.exit?.netUsd).trim()}>{num(o?.exit?.netUsd, 0, true)}</td><td className={tone(o?.heldNetUsd).trim()}>{num(o?.heldNetUsd, 0, true)}</td></tr>; })}</tbody></table>
      <h3>{on.name}<HelpTip term={on.name}><p>{on.why}</p><p>{on.basis.text}</p><p>«Sin salir» es el resultado de llegar a la fecha ignorando las reglas.</p><p>No es un pronóstico: ninguno dice qué tan probable es.</p></HelpTip></h3>
      <p>{r?.reads.replace(/(\d{4}-\d\d-\d\d)/g, d => day(d))}</p>
      {r && r.points.length > 0 && <table className="dk-table"><thead><tr><th>Hito</th><th>SPY</th><th>Resultado</th><th>Entre</th></tr></thead><tbody>{r.points.map((q, i) => <tr key={i}><td>{day(q.date)} · {q.events[0] ?? ROLE[q.role] ?? q.role.replace(/_/g, ' ')}</td><td>{num(q.spot, 0)}</td><td className={tone(q.netUsd).trim()}>{num(q.netUsd, 0, true)}</td><td>{q.lowUsd == null || q.highUsd == null ? '—' : `${num(q.lowUsd, 0, true)} y ${num(q.highUsd, 0, true)}`}</td></tr>)}</tbody></table>}
      {c?.belief?.reads && <p>{c.belief.reads}</p>}
      <p>USD netos, cerrando a las puntas. Cada opción conserva la volatilidad de hoy; «entre» usa cuánto cambió en el pasado. Precios de las {clock(s.at)} ARG.</p>
      {s.missing.length > 0 && <p>{s.missing.join(' ')}</p>}</>}
  </div>;
}

/** Posición abierta: qué cambia si se sigue en vez de cerrar. Lo que deja cerrar ya está arriba, como P&L. */
export function HoldNow({ hold: h, busy, error, retry }: { hold: Hold | null; busy: boolean; error: string; retry: () => void }) {
  if (!h) return <p className={error ? 'dk-warn' : 'dk-line'} role={error ? 'alert' : 'status'}>{error ? <>Sin comparar cerrar con seguir: {error} <Button compact onClick={retry}>Reintentar</Button></> : busy ? 'Comparando cerrar ahora con seguir.' : 'Sin datos para comparar cerrar con seguir.'}</p>;
  const amount = (v: number | null | undefined) => v == null ? 'sin tope' : num(v, 0, true);
  return <section aria-label="Cerrar ahora o seguir"><div className="dk-big"><Fig label="Ganancia adicional" value={amount(h.maxGain?.fromNowUsd)} cls="pos"/><Fig label="Pérdida adicional posible" value={amount(h.maxLoss?.fromNowUsd)} cls="neg"/></div>
    <p className="dk-line">Proyección con comisiones de entrada y salida. {h.nextDecision && h.nextGainUsd != null && h.nextLossUsd != null ? `Hasta el ${day(h.nextDecision)}, si SPY se mueve menos de ${num(h.nextMovePct, 1)} %: entre ${num(h.nextLossUsd, 0, true)} y ${num(h.nextGainUsd, 0, true)} USD contra cerrar. ` : ''}{h.crossed.length ? `Cruza ${h.crossed.map(e => `${e.name} (${day(e.date)})`).join(', ')}.` : 'No cruza ningún dato conocido.'}{h.missing.length ? ' ' + h.missing.join(' ') : ''}</p></section>;
}
