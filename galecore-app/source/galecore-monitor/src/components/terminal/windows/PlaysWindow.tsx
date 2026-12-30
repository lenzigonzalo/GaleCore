import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../common/Button';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { Tag } from '../../common/Tag';
import type { FullLeg, Gestion, Intent, PassRow, SearchAlternative, SearchTrace, SearchView } from '../../../api/explore';
import type { MarketReadingData } from '../../../api/marketReading';
import type { Expiry, OptionRow, TradeChain } from '../../../api/trade';
import { INTENTS, useExplore } from '../../trade/useExplore';
import { deskName } from '../../trade/Desk';
import { lossText } from '../../trade/DeskMeasures';
import { WayTag } from '../../trade/tags';
import { clock, compact, day, num, tone } from '../../trade/format';
import { expirationsOf, strikeText } from '../ideas';
import './PlaysWindow.css';

const QUALITY: Record<string, string> = { con_reservas: 'Precios viejos o mercado cerrado: sirve para estudiar, no para operar.', sin_datos: 'No llegaron datos para buscar.' };
const strikes = (legs: FullLeg[]) => legs.map(l => `${l.side === 'SELL' ? '−' : '+'}${strikeText(l.strike)}${l.type[0]}`).join(' ');

/** Lo que dice la cadena ahora de las patas de una jugada: delta, volatilidad de lo vendido e interés abierto más chico. Null si falta alguna. */
export function legsNow(legs: FullLeg[], chains: Record<string, TradeChain>) {
  const rows = legs.map(l => chains[l.expiration]?.rows.find(r => r.type === l.type[0] && r.strike === l.strike)); if (!legs.length || rows.some(r => !r)) return null;
  const got = rows as OptionRow[], sold = got.filter((_, i) => legs[i].side === 'SELL'), main = (sold.length ? sold : got).map(r => r.iv).filter((v): v is number => v != null), oi = got.map(r => r.openInterest);
  return { delta: got.some(r => r.delta == null) ? null : got.reduce((a, r, i) => a + (legs[i].side === 'SELL' ? -1 : 1) * r.delta! * 100, 0), iv: main.length ? main.reduce((a, v) => a + v, 0) / main.length * 100 : null, leastOi: oi.some(v => v == null) ? null : Math.min(...(oi as number[])) };
}

/** Lo que hoy frena a todas por igual, por ejemplo una posición ya abierta: se dice una vez y no como defecto de cada una. */
export const sharedStops = (all: SearchAlternative[]): string[] => all.length < 2 || all.some(a => a.size.operable !== 0) ? [] : all[0].size.operableWhy.filter(w => all.every(a => a.size.operableWhy.includes(w)));
/** Mostrar supuestos numéricos y resultado juntos. No asignar probabilidad ni tesis. */
export function scenarioLabel(c: SearchView['cases'][number] | undefined) {
  return c ? `SPY ${num(c.movePct, 1, true)} % · IV ${num(c.volPoints, 1, true)} pts` : 'Sin supuestos';
}

/** Search redondea los escenarios a USD enteros. No inferir un exceso por los centavos del límite. */
export function exceedsExpiry(a: SearchAlternative) {
  const loss = a.risk.maxLossUsd;
  return loss != null && a.cases.some(c => c.netUsd < -Math.round(loss));
}

export function riskDraft(a: SearchAlternative, v: SearchView, macro: MarketReadingData | null) {
  const events = a.events.crossed.map(e => e.date + ' ' + e.name);
  const observations = [macro?.last, macro?.week].flatMap(w => w ? [w.spy, ...w.legs]
    .filter(l => l.move != null && l.state !== 'viejo' && l.state !== 'sin_dato')
    .map(l => `${l.name} ${l.move} ${l.unit} (${w.sessions} ${w.sessions === 1 ? 'rueda' : 'ruedas'}, ${l.asOf ?? 'sin fecha'}, ${l.source})`) : []);
  return [
    'Analizá esta estructura de SPY sin operar. Contrastá los datos con fuentes vigentes y fechas. Formá tu propia tesis y buscá evidencia que la contradiga. ¿Tiene sentido entrar, esperar o pasar? ¿Qué evento o cambio observable haría revisar el riesgo? Respondé brevemente. Si falta evidencia, decilo. No supongas posiciones, capital ni probabilidades.',
    `${deskName(a.structure)} · ${a.legs.map(l => [l.side, l.quantity, l.type, l.strike, l.expiration, 'x' + l.multiplier].join(' ')).join(' / ')}`,
    `Datos ${v.dataAt ?? 'sin fecha'} · ${v.quality} · SPY ${v.spot ?? 'sin precio'} · salida ${a.dates?.planned ?? 'sin definir'}`,
    `USD por estructura: flujo ${a.cashUsd}, pérdida máxima al vencer ${a.risk.maxLossUsd ?? 'no calculada'}, ida y vuelta ${a.roundTripUsd}.`,
    `Simulaciones al ${v.compareOn ?? 'día sin confirmar'}: ${a.cases.map(c => scenarioLabel(v.cases?.find(k => k.id === c.id)) + ' = ' + c.netUsd + ' USD').join(' / ') || 'sin datos'}.`,
    `Eventos hasta la salida: ${events.join(', ') || 'sin eventos informados'}. ${a.events.missing.join(' ')}`,
    macro && macro.quality !== 'sin_datos' && observations.length ? `Macro ${macro.dataAt} (${macro.quality}): ${observations.join(' / ')}` : 'Sin lectura macro disponible.',
    [...(macro?.missing ?? []), ...(a.size.unverified ?? []), ...v.missing].join(' '),
  ].filter(Boolean).join('\n');
}

/** Jugadas del buscador de la API: se tocan y quedan en el gráfico. Ninguna es una orden. */
export function PlaysWindow({ x, gestion, term, chains, shown, onPick, onDecide, analysisOnly }: {
  analysisOnly?: boolean;
  x: ReturnType<typeof useExplore>; gestion: Gestion; /** Los vencimientos que mira el set up. */ term: Expiry[]; chains: Record<string, TradeChain>; /** Las que ya están en el gráfico. */ shown: (legs: FullLeg[]) => boolean;
  onPick: (a: SearchAlternative, t: SearchTrace, from: string) => void; onDecide?: (kind: 'esperar' | 'descartar', row: PassRow | null, t: SearchTrace | null) => void;
}) {
  const { view, search } = x, dates = term.map(t => t.label), key = dates.join(), asked = x.asked, days = term.length ? `${term[0].dte} a ${term[term.length - 1].dte} días` : '';
  const ask = (intent: Intent) => search({ intent, gestion, expirations: dates.length ? dates : null });
  // La primera búsqueda sale sola, con lo que mira el set up; cambiar de set up la repite con la misma idea.
  const done = useRef(asked && (!asked.expirations || asked.expirations.join() === key) ? key : '');
  useEffect(() => { if (key && done.current !== key) { done.current = key; ask(asked?.intent ?? ''); } }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const from = x.from ? `Hoy, «${x.from}»` : `Jugadas, «${INTENTS.find(([id]) => id === asked?.intent)?.[1] ?? 'Sin idea'}»`, closed = view && QUALITY[view.quality], shared = view ? sharedStops(view.alternatives) : [];
  const now = useMemo(() => new Map((view?.alternatives ?? []).map(a => [a.id, legsNow(a.legs, chains)])), [view, chains]);
  const [expanded, setExpanded] = useState<SearchAlternative | null>(null);
  const hasPop = view?.alternatives.some(a => a.popPct != null);
  const partial = view?.quality === 'parcial' || view?.alternatives.some(a => a.events.missing.length > 0);
  return <div className="tm-plays"><div className="tm-play-tools">
    <label>SPY <select aria-label="Qué esperás de SPY" value={asked?.intent ?? ''} onChange={e => ask(e.target.value as Intent)}>
      {INTENTS.map(([id, label]) => <option key={id} value={id}>{id ? label : 'Todas las jugadas'}</option>)}
    </select></label>
    {view && !!view.alternatives.length && !closed && !x.brief && <Button compact disabled={x.thinking || !x.reading} onClick={x.analyze} title="Sonnet · máximo 0,30 USD por lectura">{x.thinking ? 'Analizando…' : !x.reading ? 'Cargando contexto…' : 'Analizar · GaleCore-AI'}</Button>}
    {partial && <span className="tm-play-warning">Datos parciales</span>}
    {view && <span>USD · {clock(view.dataAt)} ARG</span>}
  </div>
    {x.failure && <p className="dk-warn" role="alert">{x.failure}</p>}
    {x.brief && <section className="tm-brief"><b>GaleCore-AI · {x.brief.picks.length ? 'Lectura de SPY' : 'Sin selección'}</b><p>{x.brief.context}</p><p>{x.brief.risk}</p><small>Hoy · {num(x.brief.dayUsd, 2)} USD en lecturas</small></section>}
    {x.error && <p className="dk-warn" role="alert">{x.error} <Button compact onClick={() => ask(asked?.intent ?? '')}>Reintentar</Button></p>}
    {!key ? <p className="dk-warn">No hay vencimientos en el plazo elegido.</p> : !view && !x.error ? <div role="status" className="tm-waiting"><p>Buscando entre los vencimientos de {days}. Tarda unos segundos.</p><div className="skeleton dk-wait"/></div> : view && <>
      {closed && <p className="dk-warn" role="status">{closed}</p>}{view.alternatives.length === 0 && <p className="dk-line">{view.summary}</p>}
      {view.alternatives.length > 0 && <table className="tm-play-list"><thead><tr>
        <th>Jugada</th><th>Vence</th><th>Entrada</th><th title="Pérdida máxima al vencimiento">Riesgo máx.</th><th title="Estimación teórica. Confirmar el margen en el bróker">Margen est.</th>{hasPop && <th title="Probabilidad de ganancia al vencimiento · modelo lognormal con IV central constante, sin gestión anticipada">POP</th>}<th title="Ganancia máxima al vencimiento">Gan. máx.</th><th aria-label="Detalle"/>
      </tr></thead><tbody>
        {view.alternatives.map(a => {
          const q = now.get(a.id), on = shown(a.legs), open = expanded === a, name = deskName(a.structure);
          const exceeds = exceedsExpiry(a);
          const blocked = !analysisOnly && a.size.operable === 0;
          const pick = x.brief?.picks.find(p => p.id === a.id);
          const entry = a.netEntryUsd ?? a.cashUsd;
          return <React.Fragment key={a.id}>
            <tr className="tm-play-row" data-on={on || undefined} onClick={() => onPick(a, view.trace, from)}>
              <td><button type="button" aria-pressed={on} title="Ver en el gráfico"><span className="tm-play-name"><b>{name}</b><WayTag structure={a.structure}/></span>
                {blocked && <Tag kind="limit" title={a.size.operableWhy.join(' ')}>Sólo analizar</Tag>}
                <small>{strikes(a.legs)}</small></button></td>
              <td>{expirationsOf(a.legs).map(dayLabel => day(dayLabel)).join(' / ')}</td>
              <td><span className="tm-flow">{entry > 0 ? 'Recibís' : entry < 0 ? 'Pagás' : 'Neutro'}</span> <b>{num(Math.abs(entry), 0)}</b></td>
              <td className="neg"><b>{lossText(a.risk)}</b>{exceeds && <span className="tm-play-critical" role="img" aria-label="Riesgo mayor al salir" title="La pérdida simulada al salir supera el riesgo al vencimiento">†</span>}</td>
              <td>{a.estimatedMarginUsd == null ? '—' : num(a.estimatedMarginUsd, 0)}</td>
              {hasPop && <td>{a.popPct == null ? '—' : `${num(a.popPct, 0)} %`}</td>}
              <td>{a.maxGainUsd == null ? expirationsOf(a.legs).length > 1 ? '—' : 'Sin tope' : num(a.maxGainUsd, 0)}</td>
              <td><button type="button" className="tm-icon" aria-label={`Detalle de ${name} ${strikes(a.legs)}`} aria-expanded={open}
                onClick={e => { e.stopPropagation(); setExpanded(open ? null : a); }}>{open ? <ChevronUp size={16}/> : <ChevronDown size={16}/>}</button></td>
            </tr>
            {pick && <tr className="tm-brief-row"><td colSpan={hasPop ? 8 : 7}><b>GaleCore-AI</b> · {pick.why} <span>{pick.against}</span><br/>Señal · {pick.trigger}　 Invalida · {pick.invalid}</td></tr>}
            {open && <tr className="tm-whyplay" data-on={on || undefined}><td colSpan={hasPop ? 8 : 7}>
              <div className="tm-play-facts">
                <details><summary>Escenarios · {day(view.compareOn)}</summary>
                  {a.cases.map(c => <div key={c.id}><span>{scenarioLabel(view.cases.find(k => k.id === c.id))}</span> <span className={tone(c.netUsd).trim()}>{num(c.netUsd, 0, true)}</span></div>)}
                </details>
                <details><summary>Costos · {num(a.roundTripUsd, 2)} USD</summary>
                  <p>Ida y vuelta · {num(a.roundTripUsd, 2)} USD</p>
                  <p>Delta {num(q?.delta, 0, true)} · IV {num(q?.iv, 1)} %</p>
                  <p>OI mínimo · {q?.leastOi != null ? compact(q.leastOi) : '—'}</p>
                  {a.dates?.planned && <p>Salida simulada · {day(a.dates.planned)}</p>}
                </details>
                <details><summary>Eventos · {a.events.crossed.length}</summary>
                  {a.events.crossed.map(e => <p key={e.date + e.name}>{day(e.date)} · {e.name}</p>)}
                  {!a.events.crossed.length && <p>Sin eventos informados</p>}
                </details>
              </div>
              {a.risk.maxLossMissing && <p>{a.risk.maxLossMissing}</p>}
              {a.size.unverified?.length > 0 && <details><summary>Datos sin verificar ({a.size.unverified.length})</summary>{a.size.unverified.map((w, i) => <p key={i}>{w}</p>)}</details>}
              {a.events.missing.length > 0 && <details><summary>Fechas pendientes · {a.events.missing.length}</summary>{a.events.missing.map((w, i) => <p key={i}>{w}</p>)}</details>}
              {[...(blocked ? a.size.operableWhy.filter(w => !shared.includes(w)) : [])].map((w, i) => <p key={i}>{w}</p>)}
            </td></tr>}
          </React.Fragment>;
        })}
      </tbody></table>}
      {view.alternatives.some(exceedsExpiry) && <p className="tm-foot tm-play-warning">† La pérdida simulada al salir supera el riesgo al vencimiento.</p>}
      {!hasPop && view.alternatives.length > 0 && <p className="tm-foot">POP sin estimar · falta IV central o un vencimiento único.</p>}
      {onDecide && <div className="tm-pass">{view.wait && <Button compact onClick={() => onDecide('esperar', view.wait, view.trace)}>Esperar{view.wait.reviewOn ? ` hasta el ${day(view.wait.reviewOn)}` : ''}</Button>}{view.pass && <Button compact onClick={() => onDecide('descartar', view.pass, view.trace)}>No operar</Button>}<Button compact variant="ghost" onClick={() => asked && search(asked, x.from)}>Buscar de nuevo</Button></div>}

      {view.discards.length > 0 && <details className="dk-checks"><summary>Qué quedó afuera · {num(view.looked, 0)} combinaciones</summary><ul>{view.discards.map(d => <li key={d.reason}><b>{num(d.count, 0)}</b> {d.text}.</li>)}</ul></details>}
      {view.missing.length > 0 && <details className="dk-checks" open={view.alternatives.length === 0}><summary>Qué faltó mirar</summary><ul>{view.missing.map(m => <li key={m}>{m}</li>)}</ul></details>}</>}</div>;
}
