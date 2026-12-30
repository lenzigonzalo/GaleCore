import React from 'react';
import type { Paper, TradeState } from '../../../api/trade';
import { Fig, LegsTable } from '../../trade/Desk';
import { AtExit, DEAD, Measures, RoundTrip, stopRule } from '../../trade/DeskMeasures';
import { XYChart } from '../../trade/charts';
import { Note } from '../../trade/tags';
import { day, num } from '../../trade/format';
import { IdeaLeg, toIdeaLegs } from '../ideas';
import type { Active } from '../useSubject';

/** El resultado de lo que está al frente: la curva, la salida, las griegas y las puntas de cada pata. */
export function ResultWindow({ active: a, limits, state, onLegs }: { active: Active; limits: Paper['limits'] | null; state: TradeState; onLegs?: (legs: IdeaLeg[]) => void }) {
  const v = a.view, idea = a.subject?.kind === 'idea';
  if (a.several) return <><p className="dk-warn">Tiene vencimientos distintos: se analiza, no se envía.</p><Measures s={a.measured}/></>;
  if (!v || !limits) return <p className="dk-empty" role="status">{a.why || (a.building ? 'Calculando.' : 'Poné una idea en el gráfico.')}</p>;
  const near = v.payoff.filter(p => Math.abs(p.price / state.spot - 1) <= .1), points = near.length > 2 ? near : v.payoff;
  return <div className={a.building ? 'dk-busy' : ''} aria-busy={a.building}>
    <XYChart label="Resultado según el precio de SPY" height={170} zero xFormat={x => num(x, 0)} yFormat={y => num(y, 0)} marks={[{ x: state.spot, label: 'SPY' }]} series={[{ name: 'Al vencer', color: 'var(--series-1)', points: points.map(p => ({ x: p.price, y: p.atExpiry })) }, ...(a.outcome ? [{ name: `El ${day(a.exitOn)}`, color: 'var(--interaction)', points: a.outcome.curve.filter(p => p.price >= points[0].price && p.price <= points[points.length - 1].price).map(p => ({ x: p.price, y: p.pnl })) }] : [])]}/>
    <AtExit outcome={a.outcome} error={a.outcomeError} when={a.exitDays! >= a.dte ? 'al vencer' : `si salís el ${day(a.exitOn)}`}/>
    <div className="dk-grid4"><Fig wide label="Precios de equilibrio" value={v.breakevens.map(b => num(b, 1)).join(' / ') || '—'}/><Fig label="Objetivo" value={a.exits ? num(Math.abs(a.exits.tp)) : '—'} sub={a.exits ? num(a.exits.tpNet, 0, true) : undefined}/><Fig label="Stop" value={a.exits?.sl == null ? '—' : num(Math.abs(a.exits.sl))} sub={a.exits?.slNet == null ? undefined : num(a.exits.slNet, 0, true)}/>
      <Fig label="Delta" value={num(v.greeks?.delta, 1)}/><Fig label="Gamma" value={num(v.greeks?.gamma)}/><Fig label="Theta/día" value={num(v.greeks?.thetaPerDay, 2, true)}/><Fig label="Vega" value={num(v.greeks?.vegaPerVolPoint, 1)}/></div>
    {a.exits?.sl != null && <p className="dk-line">Stop: {stopRule(v.credit, limits, a.exits.sl)}, más comisiones.</p>}{a.inverse && <p className="dk-line">El condor inverso no tiene objetivo ni stop definidos.</p>}
    {idea && !a.inverse && v.cost?.stopProblem && <Note title={DEAD}>No se puede abrir: {v.cost.stopProblem}.</Note>}
    {idea && <><RoundTrip cost={v.cost} target={a.exits?.tpNet}/><Measures s={a.measured} onVariant={onLegs && (l => onLegs(toIdeaLegs(l)))}/></>}
    <LegsTable legs={a.legs} chain={a.chain} quoted={idea ? v.legs : undefined}/></div>;
}
