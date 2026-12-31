import React from 'react';
import type { SearchAlternative } from '../../../api/explore';
import type { Paper, TradeState } from '../../../api/trade';
import { Fig, LegsTable } from '../../trade/Desk';
import { AtExit, DEAD, Measures, RoundTrip, stopRule } from '../../trade/DeskMeasures';
import { Note } from '../../trade/tags';
import { day, num } from '../../trade/format';
import { IdeaLeg, toIdeaLegs } from '../ideas';
import type { Active } from '../useSubject';
import { PayoffChart } from './PayoffChart';

/** El resultado de lo que está al frente: la curva, la salida, las griegas y las puntas de cada pata. */
export function ResultWindow({ active: a, limits, state, onLegs, candidate, thesis }: { candidate?: SearchAlternative; thesis?: { why: string; against: string; trigger: string; invalid: string }; active: Active; limits: Paper['limits'] | null; state: TradeState; onLegs?: (legs: IdeaLeg[]) => void }) {
  const v = a.view, idea = a.subject?.kind === 'idea';
  if (a.several) return <><p className="dk-warn">Tiene vencimientos distintos: se analiza, no se envía.</p><Measures s={a.measured}/></>;
  if (!v || !limits) return <p className="dk-empty" role="status">{a.why || (a.building ? 'Calculando.' : 'Poné una idea en el gráfico.')}</p>;
  const near = v.payoff.filter(p => Math.abs(p.price / state.spot - 1) <= .1), points = near.length > 2 ? near : v.payoff;
  return <div className={a.building ? 'dk-busy' : ''} aria-busy={a.building}>
    {thesis && <section className="tm-brief"><b>GaleCore-AI</b> · {thesis.why}<p>{thesis.against}</p><small>Señal · {thesis.trigger}　 Invalida · {thesis.invalid}</small></section>}
    {candidate && <div className="dk-line">Ida y vuelta · {num(candidate.roundTripUsd, 2)} USD
      {candidate.events.crossed.length > 0 && <>　 Próximo evento · {day(candidate.events.crossed[0].date)} · {candidate.events.crossed[0].name}</>}
    </div>}
    <PayoffChart payoff={points} breakevens={v.breakevens} spot={state.spot} exitCurve={a.outcome?.curve} exitDate={a.exitOn ? day(a.exitOn) : undefined}/>
    <div className="dk-line"><b>Gestión manual</b> · {a.exitOn ? 'Revisar el ' + day(a.exitOn) : 'Sin fecha de salida'}{a.exits && <> · Objetivo neto {num(a.exits.tpNet, 0, true)} USD</>}{a.exits?.slNet != null && <> · Stop neto {num(a.exits.slNet, 0, true)} USD</>}</div>
    <AtExit outcome={a.outcome} error={a.outcomeError} when={a.exitDays! >= a.dte ? 'al vencer' : `si salís el ${day(a.exitOn)}`}/>
    <div className="dk-grid4"><Fig wide label="Precios de equilibrio" value={v.breakevens.map(b => num(b, 1)).join(' / ') || '—'}/><Fig label="Objetivo" value={a.exits ? num(Math.abs(a.exits.tp)) : '—'} sub={a.exits ? num(a.exits.tpNet, 0, true) : undefined}/><Fig label="Stop" value={a.exits?.sl == null ? '—' : num(Math.abs(a.exits.sl))} sub={a.exits?.slNet == null ? undefined : num(a.exits.slNet, 0, true)}/>
      <Fig label="Delta" value={num(v.greeks?.delta, 1)}/><Fig label="Gamma" value={num(v.greeks?.gamma)}/><Fig label="Theta/día" value={num(v.greeks?.thetaPerDay, 2, true)}/><Fig label="Vega" value={num(v.greeks?.vegaPerVolPoint, 1)}/></div>
    {a.exits?.sl != null && <p className="dk-line">Stop: {stopRule(v.credit, limits, a.exits.sl)}, más comisiones.</p>}{a.inverse && <p className="dk-line">El condor inverso no tiene objetivo ni stop definidos.</p>}
    {idea && !a.inverse && v.cost?.stopProblem && <Note title={DEAD}>No se puede abrir: {v.cost.stopProblem}.</Note>}
    {idea && <><RoundTrip cost={v.cost} target={a.exits?.tpNet}/><Measures s={a.measured} onVariant={onLegs && (l => onLegs(toIdeaLegs(l)))}/></>}
    <LegsTable legs={a.legs} chain={a.chain} quoted={idea ? v.legs : undefined}/></div>;
}
