import React from 'react';
import type { useExplore } from '../../trade/useExplore';
import type { SearchRequest } from '../../../api/explore';
import type { TradeState } from '../../../api/trade';
import { Button } from '../../common/Button';
import { MarketReading } from '../../trade/MarketReading';
import { Spark } from '../../trade/charts';
import { day, num, tone } from '../../trade/format';
import { atr, macd, rsi } from '../indicators';

interface Line { id: string; name: string; value: string; rank: number | null; spark: (number | null)[] }
const last = <T,>(a: T[]) => a[a.length - 1], tail = (s: (number | null)[]) => s.slice(-60);
/** Lo que hay que mirar antes de entrar: qué pasa, cómo viene SPY, qué lo acompaña y qué viene en el plazo. Tocar una fila la pone en el gráfico. */
export function TodayWindow({ x, state, until, layers, onLayer, onSearch }: { x: ReturnType<typeof useExplore>; state: TradeState; /** Hasta qué día mira el set up. */ until: number; layers: string[]; onLayer: (id: string) => void; onSearch: (q: SearchRequest, from: string) => void }) {
  const local = (id: string, name: string, s: (number | null)[], digits: number): Line => ({ id, name, value: num(last(s), digits), rank: null, spark: tail(s) });
  const read = (id: string, name: string): Line[] => { const m = state.metrics.find(q => q.id === id); return m ? [{ id, name, value: m.value == null ? '—' : `${num(m.value, id === 'interna.sectores' ? 0 : 2)} ${['%', 'x', 'pp'].includes(m.unit) ? m.unit : ''}`.trim(), rank: m.percentile, spark: tail(m.series) }] : []; };
  const groups: [string, Line[]][] = [
    ['Momento', [local('rsi', 'RSI 14', rsi(state.prices), 1), local('macd', 'MACD − señal', macd(state.prices), 2), local('atr', 'ATR 14, USD', atr(state.prices), 2), ...read('precio.volumen', 'Volumen / promedio')]],
    ['Volatilidad', [...read('vol.vix', 'VIX'), ...read('vol.prima', 'VIX − realizada'), ...read('vol.larga', 'VIX / 3 meses')]],
    ['Alrededor', [...read('interna.sectores', 'Sectores sobre su media'), ...read('interna.iguales', 'Acción promedio − SPY'), ...read('interna.gigantes', 'Gigantes − SPY'), ...read('macro.credito', 'Crédito sin SPY')]]];
  const sectors = state.markets.filter(m => m.group === 'sector' && m.ret5 != null).sort((a, b) => b.ret5! - a.ret5!), wide = Math.max(1, ...sectors.map(m => Math.abs(m.ret5!)));
  const coming = state.events.filter(e => e.date && e.days >= 0 && e.days <= until && e.kind !== 'vencimiento').sort((a, b) => a.days - b.days);
  return <div className="tm-today"><div><MarketReading reading={x.reading} error={x.readingError} onRetry={x.loadReading}/>
      {x.radarError && <p className="dk-warn" role="alert">{x.radarError} <Button compact onClick={x.loadRadar}>Reintentar</Button></p>}
      {x.radar && x.radar.findings.length > 0 && <section><h3>Qué cambió</h3>{x.radar.findings.slice(0, 3).map(f => <details key={f.id} className="dk-found"><summary>{f.title}</summary><p>{f.changed}</p><p><b>Lo contradice:</b> {f.contradicts.map(c => c.text).join(' ') || 'nada de lo que se pudo medir.'}</p>{f.lead && <Button compact onClick={() => onSearch(f.lead!.search, f.title)}>{f.lead.question}</Button>}</details>)}</section>}
      <section><h3>En los próximos {until} días</h3>{coming.length === 0 ? <p>Sin datos ni feriados con fecha confirmada.</p> : <table className="tm-events"><tbody>{coming.map(e => <tr key={e.name + e.date}><td>{e.name}</td><td>{day(e.date)}</td><td>{e.days === 0 ? 'hoy' : `${e.days} d`}</td></tr>)}</tbody></table>}<p className="tm-foot">Faltan los balances: GaleCore todavía no tiene una fuente con sus fechas.</p></section></div>
    <div><table className="tm-now">{groups.map(([name, rows]) => <tbody key={name}><tr><th colSpan={4}>{name}</th></tr>{rows.map(r => <tr key={r.id} data-on={layers.includes(r.id) || undefined}><td><button type="button" aria-pressed={layers.includes(r.id)} title="Ver en el gráfico" onClick={() => onLayer(r.id)}>{r.name}</button></td><td>{r.value}</td><td>{r.rank != null && `p${num(r.rank, 0)}`}</td><td><Spark values={r.spark} label={`${r.name}, últimas 60 ruedas`}/></td></tr>)}</tbody>)}</table>
      <p className="tm-foot">p: percentil del último año.</p>
      {sectors.length > 0 && <section className="tm-sectors"><h3>Sectores, 5 ruedas</h3>{sectors.map(m => <div key={m.symbol}><span>{m.name}</span><i><u style={{ width: `${Math.abs(m.ret5!) / wide * 50}%`, [m.ret5! >= 0 ? 'left' : 'right']: '50%', background: `var(--${m.ret5! >= 0 ? 'positive' : 'negative'})` }}/></i><b className={tone(m.ret5).trim()}>{num(m.ret5, 1, true)} %</b></div>)}</section>}</div></div>;
}
