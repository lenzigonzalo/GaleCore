import React, { useEffect, useMemo, useRef } from 'react';
import { Button } from '../../common/Button';
import { HelpTip } from '../../common/HelpTip';
import { Tag } from '../../common/Tag';
import type { FullLeg, Gestion, Intent, PassRow, SearchAlternative, SearchTrace, SearchView } from '../../../api/explore';
import type { Expiry, OptionRow, TradeChain } from '../../../api/trade';
import { INTENTS, useExplore } from '../../trade/useExplore';
import { deskName } from '../../trade/Desk';
import { lossText } from '../../trade/DeskMeasures';
import { WayTag } from '../../trade/tags';
import { clock, compact, day, num, tone } from '../../trade/format';
import { expirationsOf, strikeText } from '../ideas';

const QUALITY: Record<string, string> = { con_reservas: 'Precios viejos o mercado cerrado: sirve para estudiar, no para operar.', sin_datos: 'No llegaron datos para buscar.' };
const strikes = (legs: FullLeg[]) => legs.map(l => `${l.side === 'SELL' ? '−' : '+'}${strikeText(l.strike)}${l.type[0]}`).join(' ');

/** Lo que dice la cadena ahora de las patas de una jugada: delta, volatilidad de lo vendido e interés abierto más chico. Null si falta alguna. */
export function legsNow(legs: FullLeg[], chains: Record<string, TradeChain>) {
  const rows = legs.map(l => chains[l.expiration]?.rows.find(r => r.type === l.type[0] && r.strike === l.strike)); if (!legs.length || rows.some(r => !r)) return null;
  const got = rows as OptionRow[], sold = got.filter((_, i) => legs[i].side === 'SELL'), main = (sold.length ? sold : got).map(r => r.iv).filter((v): v is number => v != null), oi = got.map(r => r.openInterest);
  return { delta: got.some(r => r.delta == null) ? null : got.reduce((a, r, i) => a + (legs[i].side === 'SELL' ? -1 : 1) * r.delta! * 100, 0), iv: main.length ? main.reduce((a, v) => a + v, 0) / main.length * 100 : null, leastOi: oi.some(v => v == null) ? null : Math.min(...(oi as number[])) };
}

const comma = (t: string) => t.replace(/(\d)\.(\d)/g, '$1,$2');
/** El número de la API con que se eligió: el del caso que nombra el criterio. */
function behind(stand: string, a: SearchAlternative): string {
  const of = (id: string) => a.cases.find(c => c.id === id)?.netUsd;
  if (stand.startsWith('la más barata')) return `${num(a.roundTripUsd, 0)} USD de ida y vuelta`;
  const pair = [of('sube'), of('baja')], v = stand.includes('en el peor de los dos') ? (pair.some(x => x == null) ? undefined : Math.min(...(pair as number[]))) : of(([['SPY sube', 'sube'], ['SPY baja', 'baja'], ['nada cambia', 'igual'], ['volatilidad sube', 'vol_sube'], ['volatilidad baja', 'vol_baja']].find(([t]) => stand.includes(t)) ?? ['', ''])[1]);
  return v == null ? '' : `${num(v, 0, true)} USD`;
}
/** Lo que hoy frena a todas por igual, por ejemplo una posición ya abierta: se dice una vez y no como defecto de cada una. */
export const sharedStops = (all: SearchAlternative[]): string[] => all.length < 2 || all.some(a => a.size.operable !== 0) ? [] : all[0].size.operableWhy.filter(w => all.every(a => a.size.operableWhy.includes(w)));
/** Con qué cálculo entró en la lista y qué tiene en contra. Los criterios, los casos y los números son los del buscador de la API. */
export function whyThis(a: SearchAlternative, cases: SearchView['cases'], shared: string[] = []): { chosen: string; against: string } {
  const chosen = a.stands.map(s => { const n = behind(s, a); return s + (n && `: ${n}`); }).join('; '), out: string[] = [], worst = a.cases.reduce<SearchAlternative['cases'][number] | null>((w, c) => !w || c.netUsd < w.netUsd ? c : w, null), text = cases.find(c => c.id === worst?.id)?.text;
  const stops = a.size.operable === 0 ? a.size.operableWhy.filter(w => !shared.includes(w)) : []; if (stops[0]) out.push(`Paper no la deja enviar: ${stops[0].replace(/\.$/, '')}`);
  if (a.risk.maxLossUsd == null && a.risk.maxLossMissing) out.push(a.risk.maxLossMissing);
  if (worst && worst.netUsd < 0 && text) out.push(`pierde ${num(-worst.netUsd, 0)} USD ${worst.id === 'igual' ? 'si nada cambia' : /^SPY igual/.test(text) ? `con ${text}` : `si ${text}`}`);
  if (a.roundTripPctOfTarget != null) out.push(`ir y volver cuesta el ${num(a.roundTripPctOfTarget, 0)} % del objetivo`);
  const [first, ...rest] = a.events.crossed; if (first) out.push(`cruza ${first.name}, el ${day(first.date)}${rest.length ? `, y ${rest.length} más` : ''}`);
  return { chosen: comma(chosen.charAt(0).toUpperCase() + chosen.slice(1)), against: comma(out.join('; ')) };
}

/** Jugadas del buscador de la API: se tocan y quedan en el gráfico. Ninguna es una orden. */
export function PlaysWindow({ x, gestion, term, chains, shown, onPick, onDecide }: {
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
  return <div className="tm-plays"><div className="tm-filter" role="group" aria-label="Qué esperás de SPY">{INTENTS.map(([id, name]) => <button key={name} type="button" aria-pressed={asked?.intent === id} onClick={() => ask(id)}>{name}</button>)}</div>
    {x.error && <p className="dk-warn" role="alert">{x.error} <Button compact onClick={() => ask(asked?.intent ?? '')}>Reintentar</Button></p>}
    {!key ? <p className="dk-warn">No hay vencimientos en el plazo elegido.</p> : !view && !x.error ? <div role="status" className="tm-waiting"><p>Buscando entre los vencimientos de {days}. Tarda unos segundos.</p><div className="skeleton dk-wait"/></div> : view && <>
      {closed && <p className="dk-warn" role="status">{closed}</p>}{view.alternatives.length === 0 && <p className="dk-line">{view.summary}</p>}
      {shared.length > 0 && <p className="dk-warn" role="status">Hoy Paper no deja enviar ninguna: {shared.join(' ')}</p>}
      <table><thead><tr><th>Jugada</th><th>Cobra o paga</th><th>Podés perder</th><th>Podés ganar</th><th>Neto si SPY no cambia<HelpTip term="Neto si SPY no cambia"><p>Resultado neto de un contrato {view.compareOn ? `al ${day(view.compareOn)}` : 'a la salida'}, si SPY y la volatilidad no cambian, con comisiones y la horquilla de ahora.</p><p>No dice qué tan probable es.</p></HelpTip></th><th>Costo de ida y vuelta</th><th>Delta</th><th>IV</th></tr></thead><tbody>
        {view.alternatives.map(a => { const q = now.get(a.id), same = a.cases.find(c => c.id === 'igual')?.netUsd, on = shown(a.legs), why = whyThis(a, view.cases, shared), pick = () => onPick(a, view.trace, from); return <React.Fragment key={a.id}><tr data-on={on || undefined} onClick={pick}><td><button type="button" aria-pressed={on}><b>{deskName(a.structure)}</b> <WayTag structure={a.structure}/> {a.size.operable === 0 ? <Tag kind="limit" title={a.size.operableWhy.join(' ')}>Sólo analizar</Tag> : null}<small>{strikes(a.legs)} · {expirationsOf(a.legs).map(e => day(e)).join(' y ')}{q?.leastOi != null && ` · pata con menos OI: ${compact(q.leastOi)}`}</small></button></td>
          <td className={a.cashUsd >= 0 ? 'pos' : ''}>{num(a.cashUsd, 0, true)}</td><td className="neg">{lossText(a.risk)}</td><td>{a.maxGainUsd == null ? expirationsOf(a.legs).length > 1 ? '—' : 'Sin tope' : num(a.maxGainUsd, 0)}</td><td className={tone(same).trim()}>{num(same, 0, true)}</td><td>{num(a.roundTripUsd, 0)}</td><td>{num(q?.delta, 0, true)}</td><td>{num(q?.iv, 1)}</td></tr>
          <tr className="tm-whyplay" data-on={on || undefined} onClick={pick}><td colSpan={8}>{why.chosen && <p>{why.chosen}.</p>}{why.against && <p><b>En contra:</b> {why.against}.</p>}</td></tr></React.Fragment>; })}</tbody></table>
      {onDecide && <div className="tm-pass">{view.wait && <Button compact onClick={() => onDecide('esperar', view.wait, view.trace)}>Esperar{view.wait.reviewOn ? ` hasta el ${day(view.wait.reviewOn)}` : ''}</Button>}{view.pass && <Button compact onClick={() => onDecide('descartar', view.pass, view.trace)}>No operar</Button>}<Button compact variant="ghost" onClick={() => asked && search(asked, x.from)}>Buscar de nuevo</Button></div>}
      <p className="tm-foot">Un contrato de cada una. Precios de las {clock(view.dataAt)} ARG. Las ordena el buscador de GaleCore; GaleCore-AI todavía no las lee.</p>
      {view.discards.length > 0 && <details className="dk-checks"><summary>Qué quedó afuera · {num(view.looked, 0)} combinaciones</summary><ul>{view.discards.map(d => <li key={d.reason}><b>{num(d.count, 0)}</b> {d.text}.</li>)}</ul></details>}
      {view.missing.length > 0 && <details className="dk-checks" open={view.alternatives.length === 0}><summary>Qué faltó mirar</summary><ul>{view.missing.map(m => <li key={m}>{m}</li>)}</ul></details>}</>}</div>;
}
