import React, { useEffect, useState } from 'react';
import { ComparisonRow, Expiry, liveSource, Paper, TradeChain, tradeError, TradeState } from '../../../api/trade';
import type { Gestion } from '../../../api/explore';
import { Button } from '../../common/Button';
import { deskName, strikesOf } from '../../trade/Desk';
import { PathsView, usePaths } from '../../trade/DeskPaths';
import { WayTag } from '../../trade/tags';
import { XYChart } from '../../trade/charts';
import { day, num } from '../../trade/format';
import { IdeaLeg, structureLabel, toFullLegs, toIdeaLegs } from '../ideas';
import type { Active } from '../useSubject';

/** Formas conocidas ya armadas por la API en el vencimiento elegido. Se tocan y quedan en el gráfico para moverlas. */
export function TemplatesWindow({ expiry, stamp, limits, onPick }: { expiry: Expiry; stamp: string; limits: Paper['limits'] | null; onPick: (legs: IdeaLeg[], name: string) => void }) {
  const [r, set] = useState<{ label: string; rows: ComparisonRow[] | null; error: string }>({ label: '', rows: null, error: '' }), [again, retry] = useState(0);
  useEffect(() => { let on = true; set(p => p.label === expiry.label ? { ...p, error: '' } : { label: expiry.label, rows: null, error: '' }); liveSource.compare(expiry).then(rows => { if (on) set({ label: expiry.label, rows, error: '' }); }, e => { if (on) set({ label: expiry.label, rows: null, error: tradeError(e) }); }); return () => { on = false; }; }, [expiry.label, stamp, again]); // eslint-disable-line react-hooks/exhaustive-deps
  if (r.error) return <p className="dk-warn" role="alert">{r.error} <Button compact onClick={() => retry(n => n + 1)}>Reintentar</Button></p>;
  if (!r.rows) return <div className="skeleton dk-wait" role="status" aria-label="Leyendo la cadena"/>;
  return <div className="tm-plays">{r.rows.length === 0 && <p className="dk-warn">Ninguna estructura tiene todas sus patas cotizadas.</p>}<table><thead><tr><th>Forma</th><th>Cobra o paga</th><th>Podés perder</th><th>Podés ganar</th><th>Delta</th></tr></thead><tbody>{r.rows.map(({ view: v }) => { const loss = v.maxLoss + v.costs; return <tr key={v.structure}><td><button type="button" onClick={() => onPick(toIdeaLegs(v.legs, expiry.label), deskName(v.structure))}><b>{deskName(v.structure)}</b> <WayTag structure={v.structure}/><small>{strikesOf(v.legs)}</small></button></td><td className={v.credit > 0 ? 'pos' : ''}>{num(v.credit * 100, 0, true)}</td><td className="neg">{num(-loss, 0)}{limits && loss > limits.maxLossUsd && <small>sobre el tope</small>}</td><td>{v.maxGain == null ? 'Sin tope' : num(v.maxGain - v.costs, 0)}</td><td>{num(v.greeks?.delta, 1)}</td></tr>; })}</tbody></table>
    <p className="tm-foot">Vencen el {day(expiry.label)}. Lo vendido cerca de delta 0,20; lo comprado cerca de 0,45. Es un punto de partida: movelas en el gráfico.</p></div>;
}

/** Cómo puede llegar SPY a la salida y qué regla se cumple primero. */
export function PathsWindow({ active: a, gestion, stamp }: { active: Active; gestion: Gestion; stamp: string }) {
  const [story, setStory] = useState(''), s = a.subject, open = s?.kind === 'posicion', legs = toFullLegs(a.legs), ready = open || (!!legs.length && !a.building && (!!a.view || a.several));
  const paths = usePaths(open ? { structures: [], includeOpen: true } : { structures: [{ id: 'idea', name: structureLabel(a.structure), legs, gestion, exitOn: a.chosen ? a.exitOn! : undefined, entryCashUsd: a.view ? a.view.credit * 100 : undefined }] }, !ready ? '' : open ? 'abierta|' + s!.id : JSON.stringify([legs, a.chosen && a.exitOn]), stamp);
  return <PathsView p={paths} picked={story} onPick={setStory} empty="Poné una idea en el gráfico para ver cómo llega a la salida."/>;
}

/** La volatilidad por vencimiento, y la sonrisa del elegido. */
export function VolWindow({ state, chain, picked }: { state: TradeState; chain: TradeChain | null; picked: Expiry }) {
  const term = state.term.filter(t => t.atmIv != null && t.dte > 0), smile = (type: 'C' | 'P') => (chain?.rows ?? []).filter(r => r.type === type && r.iv != null && Math.abs(r.strike / state.spot - 1) < .1 && (type === 'C' ? r.strike >= state.spot : r.strike <= state.spot)).map(r => ({ x: r.strike, y: r.iv! * 100 }));
  return <div className="tm-vol"><section><h3>Por vencimiento</h3>{term.length < 2 ? <p>Sin datos.</p> : <XYChart label="Volatilidad por vencimiento" height={190} xFormat={x => `${num(x, 0)} d`} yFormat={y => `${num(y, 1)} %`} marks={[{ x: picked.dte, label: day(picked.label) }]} series={[{ name: 'En el dinero', color: 'var(--interaction)', points: term.map(t => ({ x: t.dte, y: t.atmIv })) }, { name: 'Put 25', color: 'var(--series-2)', dash: true, points: term.map(t => ({ x: t.dte, y: t.putIv25 })) }, { name: 'Call 25', color: 'var(--series-1)', dash: true, points: term.map(t => ({ x: t.dte, y: t.callIv25 })) }].filter(q => q.points.some(z => z.y != null))}/>}</section>
    <section><h3>Por strike, {day(picked.label)}</h3>{!chain ? <p role="status">Leyendo la cadena.</p> : <XYChart label="Volatilidad por strike" height={190} xFormat={x => num(x, 0)} yFormat={y => `${num(y, 1)} %`} marks={[{ x: state.spot, label: 'SPY' }]} series={[{ name: 'Puts', color: 'var(--series-2)', points: smile('P') }, { name: 'Calls', color: 'var(--series-1)', points: smile('C') }]}/>}</section></div>;
}
