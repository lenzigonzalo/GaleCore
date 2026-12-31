import React, { useEffect, useState } from 'react';
import { Button } from '../common/Button';
import { HelpTip } from '../common/HelpTip';
import { exploreApi, FullLeg, Gestion, SearchAlternative, SearchView, Stress } from '../../api/explore';
import { tradeError } from '../../api/trade';
import { Fig } from './Desk';
import type { CostView, ExitView, Paper } from '../../api/trade';
import { day, num, tone, usd } from './format';
import { Note } from './tags';

export interface Seen { seen: SearchAlternative | null; exceeds: string | null; error: string; busy: boolean }
/** Las medidas de lo que está armado, venga del radar o a mano: una sola cuenta, la de la API. Se pide cuando los strikes quedan quietos. */
export function useSeen(legs: FullLeg[] | null, gestion: Gestion, exitOn: string | undefined): Seen {
  const [r, set] = useState<Seen>({ seen: null, exceeds: null, error: '', busy: false }), key = legs ? JSON.stringify([legs, gestion, exitOn]) : '';
  useEffect(() => {
    if (!key) { set({ seen: null, exceeds: null, error: '', busy: false }); return; } let on = true; set(p => ({ ...p, busy: true, error: '' }));
    // «cobertura» es la intención con menos formas: acá sólo interesan las patas propias, que se miden igual con cualquiera.
    const wait = window.setTimeout(() => exploreApi.search({ intent: 'cobertura', legs, gestion, exitOn, maxContracts: 1, expirations: [legs!.map(l => l.expiration).sort()[0]] }).then((v: SearchView) => { if (on) set({ seen: v.proposal?.seen ?? null, exceeds: v.proposal?.exceeds ?? null, error: v.proposal?.seen ? '' : v.proposal?.missing ?? 'No se pudo medir.', busy: false }); }, e => { if (on) set({ seen: null, exceeds: null, error: tradeError(e), busy: false }); }), 400);
    return () => { on = false; window.clearTimeout(wait); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return r;
}

/** «Si abrís a X y cerrás ahora a Y, −Z netos», junto al objetivo. Los importes son los del costo que mide la API a ese límite. */
export function RoundTrip({ cost: c, target }: { cost?: CostView | null; /** Ganancia objetivo neta. */ target?: number | null }) {
  if (c?.totalUsd == null || c.closeNow == null) return c?.reason ? <p className="dk-line">Sin medir lo que cuesta entrar y salir: {c.reason}</p> : null;
  return <><p className="dk-line dk-trip">Si abrís a {num(Math.abs(c.limitCredit!))} y cerrás ahora a {num(Math.abs(c.closeNow))}, <b className="neg">{num(-c.totalUsd, 2, true)} USD netos</b>.{target != null && <> El objetivo es <b>{num(target, 0, true)}</b>.</>}</p>
    {c.executableNow === false && c.naturalCredit != null && <p className="dk-line">A {num(Math.abs(c.limitCredit!))} puede quedar sin ejecutar: ahora se {c.naturalCredit >= 0 ? 'cobra' : 'paga'} {num(Math.abs(c.naturalCredit))}.</p>}</>;
}

/** La regla del stop con sus dos precios. */
export function stopRule(credit: number, limits: Pick<Paper['limits'], 'stopLossPct' | 'debitStopPct'>, at: number | null | undefined) {
  const pct = credit >= 0 ? limits.stopLossPct : limits.debitStopPct; if (pct == null || at == null) return '';
  return `perder ${credit < 0 ? `el ${num(pct, 0)} % de lo pagado` : pct === 100 ? 'una vez el crédito' : `el ${num(pct, 0)} % del crédito`}: de ${num(Math.abs(credit))} a ${num(Math.abs(at))}`;
}

/** El resultado neto el día en que se piensa salir. Son escenarios de la API: no dicen qué tan probable es cada uno. */
export function AtExit({ outcome: o, error, when }: { outcome: ExitView | null; error: string; when: string }) {
  const flat = o ? o.moves.indexOf(0) : -1, same = o ? o.volShifts.indexOf(0) : -1, end = !!o && o.exitDays >= o.dte, row = !o ? null : end ? o.atExpiry : o.atExit[same];
  const near = (sign: number) => { if (!o) return -1; const side = o.moves.map((m, i) => ({ m, i })).filter(x => x.m * sign > 0).sort((a, b) => Math.abs(Math.abs(a.m) - 3) - Math.abs(Math.abs(b.m) - 3)); return side[0]?.i ?? -1; };
  const up = o && !end ? o.volShifts.reduce((a, s, i) => s > 0 && (a < 0 || s < o.volShifts[a]) ? i : a, -1) : -1, at = (i: number, r = row) => r && i >= 0 ? r[i] : null, down = near(-1), top = near(1);
  const fig = (label: string, v: number | null) => <Fig label={label} value={num(v, 0, true)} cls={tone(v)}/>;
  return <section aria-label="Resultado a la salida" className="dk-atexit"><p className="dk-line">Resultado neto {when}<HelpTip term="Resultado a la salida"><p>Estimado con la volatilidad de hoy, comisiones y la horquilla al salir. Supone que ningún aviso te sacó antes.</p><p>No dice qué tan probable es cada caso. La grilla entera está en Payoff y Escenarios.</p></HelpTip></p>
    <div className="dk-big dk-four">{fig(down < 0 ? 'SPY baja' : `SPY ${num(o!.moves[down], 0, true)} %`, at(down))}{fig('SPY igual', at(flat))}{fig(top < 0 ? 'SPY sube' : `SPY ${num(o!.moves[top], 0, true)} %`, at(top))}{fig(up < 0 ? 'Sube la vol.' : `Igual, vol. ${num(o!.volShifts[up], 0, true)}`, up < 0 ? null : at(flat, o!.atExit[up]))}</div>
    {error && <p className="dk-warn" role="status">{error}</p>}</section>;
}

/** Pérdida máxima con signo; sin número, «Sin tope» o un guion, nunca cero. */
export const lossText = (r?: { maxLossUsd: number | null; maxLossMissing: string | null }) => r?.maxLossUsd != null ? num(-r.maxLossUsd, 0) : /sin tope/i.test(r?.maxLossMissing ?? '') ? 'Sin tope' : '—';
/** Cuatro medidas que no se mezclan y lo que pasa si no se puede salir. */
export function Measures({ s, onVariant }: { s: Seen; onVariant?: (legs: FullLeg[]) => void }) {
  const a = s.seen, r = a?.risk, stress = r?.stress;
  if (!a) return <p className={s.error ? 'dk-warn' : 'dk-line'} role={s.error ? 'alert' : 'status'}>{s.error ? `Sin medir el riesgo: ${s.error}` : 'Midiendo el riesgo.'}</p>;
  return <div className={s.busy ? 'dk-busy' : ''} aria-busy={s.busy}>
    <div className="dk-big dk-four"><Fig label="Pérdida máx." value={lossText(r)} cls="neg"/><Fig label="Salto 1 día" value={stress ? num(stress.netUsd, 0) : '—'} cls={tone(stress?.netUsd)}/><Fig label="Poder compra" value={num(r!.buyingPower.usd, 0)}/><Fig label="Nocional" value={num(r!.notionalUsd, 0)}/>
      <HelpTip term="Cuatro medidas"><p><b>Pérdida máxima:</b> {r!.maxLossMissing ?? 'si vence en su peor precio, con comisiones.'}</p>{stress && <p><b>Salto de un día:</b> SPY {num(stress.movePct, 0)} % y volatilidad {num(stress.volPoints, 0, true)} puntos, sin poder salir en el medio. Con la horquilla más ancha, {usd(stress.wideNetUsd)}.</p>}<p><b>Poder de compra:</b> {r!.buyingPower.note}.</p><p><b>Nocional:</b> strike por acciones de lo vendido. No es lo que se arriesga.</p></HelpTip></div>
    {a.events.crossed.length > 0 && <p className="dk-line">Hasta la salida cruza {a.events.crossed.map(e => `${e.name} (${day(e.date)})`).join(', ')}.</p>}
    {(s.exceeds || a.size.operableWhy.length > 0) && <Note title="Paper no la dejaría enviar">{s.exceeds ?? a.size.operableWhy.join(' ')}</Note>}
    {onVariant && a.variants.some(v => v.riskChangeUsd != null) && <details className="dk-checks"><summary>Qué cambia si la modificás</summary><table className="dk-table"><thead><tr><th>Cambio</th><th>Prima</th><th>Riesgo</th><th/></tr></thead><tbody>
      {a.variants.filter(v => v.riskChangeUsd != null).map(v => <tr key={v.kind}><td className="dk-wrap">{v.text}{v.fits === false && <span className="neg">No entra: {(v.limit ?? 'límite').toLowerCase()}</span>}</td><td>{num(v.cashChangeUsd, 0, true)}</td><td>{num(v.riskChangeUsd, 0, true)}</td><td><Button compact onClick={() => onVariant(v.legs)}>Usar</Button></td></tr>)}</tbody></table></details>}
  </div>;
}

/** El golpe con que se mide siempre el salto de un día: SPY −10 % con suba de volatilidad. El mismo del buscador, para que las cifras se puedan comparar. */
export const JUMP = 'las_dos_10';
/** El golpe de un día de un conjunto de patas o de lo abierto. */
export function useStress(legs: FullLeg[] | null, key: string): { s: Stress | null; error: string } {
  const [r, set] = useState<{ s: Stress | null; error: string }>({ s: null, error: '' });
  useEffect(() => { set({ s: null, error: '' }); if (!key) return; let on = true; exploreApi.stress(legs ? [{ id: 'orden', name: 'Orden', legs }] : []).then(s => { if (on) set({ s, error: '' }); }, e => { if (on) set({ s: null, error: tradeError(e) }); }); return () => { on = false; }; }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return r;
}
/** Con una posición abierta, sumar otra: el riesgo de las dos juntas y lo que comparten. */
export function Together({ legs }: { legs: FullLeg[] | null }) {
  const { s, error } = useStress(legs, legs ? JSON.stringify(legs) : ''), jump = s?.rows.find(r => r.shockId === JUMP), both = s?.repeated.filter(r => r.positions.length > 1) ?? [];
  // Sin saber qué hay abierto, no se suma: se dice por qué.
  if (error || (s && jump?.openUsd == null)) return <p className="dk-warn" role="status">Sin sumar con lo abierto: {stressWhy(s, error)}</p>;
  if (!s || !s.included.some(i => !i.new)) return null;
  const what = both.map(r => r.kind === 'vencimiento' ? `el vencimiento del ${day(r.what)}` : r.what.replace(/\((\d{4}-\d\d-\d\d)\)/, (_, d) => `(${day(d)})`));
  return <><div className="dk-big"><Fig label="Con la abierta, máx." value={num(s.totalMaxLossUsd, 0)} cls="neg"/><Fig label="Las dos, salto 1 día" value={num(jump?.totalUsd, 0)} cls="neg"/></div>
    {what.length > 0 && <p className="dk-warn" role="status">Es repetir la apuesta: las dos comparten {what.length > 1 ? what.slice(0, -1).join(', ') + ' y ' + what[what.length - 1] : what[0]}.</p>}</>;
}
/** Por qué falta el golpe: lo que dice la API, o que no contestó. */
export const stressWhy = (s: Stress | null, error: string) => error || (s ? s.missing?.join(' ') || s.reads : '');
/** Un stop más lejos que la pérdida máxima no protege: la operación pierde todo antes de llegar. */
export const deadStop = (stopNet: number | null | undefined, maxLoss: number | null | undefined) => stopNet != null && maxLoss != null && Math.abs(stopNet) >= Math.abs(maxLoss);
export const DEAD = 'Este stop no protege';
export const deadStopText = (stopNet: number) => `El stop recién dispara a ${num(stopNet, 0)} USD, más que la pérdida máxima: acá no protege.`;
/** Junto al stop, lo que se pierde si no se puede salir. */
export function NoExit({ legs, id, stopNet }: { legs: FullLeg[]; id: string; stopNet: number | null }) {
  const { s, error } = useStress(legs, id), x = s?.included.find(i => i.new), jump = s?.rows.find(r => r.shockId === JUMP)?.parts.find(q => q.positionId === x?.id)?.netUsd, dead = deadStop(stopNet, x?.maxLoss?.totalUsd);
  return <><div className="dk-big"><Fig label="Si el stop sale" value={dead ? 'No llega' : num(stopNet, 0)} cls="neg"/><Fig label="Si no se puede salir" value={num(jump, 0)} cls="neg"/><Fig label="Lo máximo" value={x?.maxLoss?.totalUsd == null ? '—' : num(x.maxLoss.totalUsd, 0)} cls="neg"/></div>
    {(error || (s && jump == null)) && <p className="dk-warn" role="status">Sin medir la pérdida sin salida: {stressWhy(s, error)}</p>}
    {dead && <Note title={DEAD} alert>{deadStopText(stopNet!)}</Note>}
    <p className="dk-line">GaleCore avisa y prepara el cierre; no deja una orden de stop en el bróker. Para cerrar hace falta tu confirmación.</p></>;
}
