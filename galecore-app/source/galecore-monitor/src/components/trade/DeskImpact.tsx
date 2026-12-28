import React, { useEffect, useState } from 'react';
import { Button } from '../common/Button';
import { HelpTip } from '../common/HelpTip';
import { deskApi, Impact, ImpactSide } from '../../api/desk';
import { Leg, StructureView, tradeError } from '../../api/trade';
import { deskName, strikesOf } from './Desk';
import { clock, day, num, tone, usd } from './format';

/** Lo que se copia o se le pregunta al chat: mercado y riesgo en USD. Sin saldos ni porcentajes, que juntos los dejan calcular, cuenta ni identificadores. */
export function impactText(v: StructureView, i: Impact) {
  const n = i.structure.quantity, sign = (x: number | null, d = 0) => num(x, d, true);
  return [`SPY ${num(i.spot)} · ${n} ${deskName(v.structure)} ${strikesOf(v.legs)} · vence ${day(v.expiration, true)}`,
    `${v.credit >= 0 ? 'Crédito' : 'Débito'} ${num(Math.abs(v.credit))} por acción. Pérdida máxima ${usd(i.addedRiskUsd)}. Equilibrio ${i.breakevens.map(b => num(b, 2)).join(' y ') || 'sin dato'}.`,
    `Delta que agrega: ${i.addedDelta == null ? 'sin dato' : sign(i.addedDelta, 1)}. En SPY equivale a ${i.control.quantity ? `${i.control.quantity} acciones` : 'ninguna compra comparable'}.`,
    ...(i.exitDays != null && !i.scenarioProblem ? [`Cambio estimado saliendo en ${i.exitDays} días (estructura / SPY): ${i.scenarios.map(s => `${s.label} ${sign(s.structure)} / ${sign(s.control)}`).join('; ')} USD.`] : []),
    `Sin verificar: ${i.size.unverified.map(x => x.replace(/\.$/, '')).join('; ')}.`].join('\n');
}

const cash = (v: number | null) => num(v, 0);
/** Antes y después de sumar la estructura, al lado de no hacer nada y de comprar SPY con la misma delta. */
export function DeskImpact({ view, legs, exitDays, expiration, onAsk }: { view: StructureView | null; legs: Leg[]; exitDays: number | null; expiration: string; onAsk?: (text: string) => void }) {
  const [quantity, setQuantity] = useState(1), [read, setRead] = useState<{ shape: string; impact: Impact } | null>(null), [error, setError] = useState(''), [copied, setCopied] = useState(''), [busy, setBusy] = useState(false);
  // Un resultado de otra estructura no se muestra ni se copia con el nombre nuevo.
  const shape = view && !view.problem ? `${view.structure}|${strikesOf(view.legs)}|${expiration}|${exitDays}` : '', key = shape && `${shape}|${view!.credit}|${quantity}`, impact = read?.shape === shape ? read.impact : null;
  useEffect(() => {
    setError(''); setCopied(''); if (!key) { setRead(null); return; } let current = true; setBusy(true);
    const wait = window.setTimeout(() => deskApi.impact({ structure: view!.structure, expiration, legs, quantity, exitDays: exitDays && exitDays > 0 ? exitDays : undefined }).then(i => { if (current) setRead({ shape, impact: i }); }, e => { if (current) { setRead(null); setError(tradeError(e)); } }).finally(() => { if (current) setBusy(false); }), 250);
    return () => { current = false; window.clearTimeout(wait); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!view) return <p className="dk-empty">Elegí una estructura.</p>;
  if (error) return <p className="dk-empty" role="alert">{error}</p>;
  if (!impact) return <p className="dk-empty" role="status">Calculando.</p>;
  const sides = [impact.keep, impact.structure, impact.control], none = impact.control.quantity === 0;
  const line = (name: string, f: (s: ImpactSide) => string) => <tr key={name}><td>{name}</td>{sides.map((s, i) => <td key={i}>{i === 2 && none ? '—' : f(s)}</td>)}</tr>;
  const some = (f: (s: ImpactSide) => number) => sides.some(s => f(s) !== 0);
  return <div className="dk-impact" aria-busy={busy}>
    <table className="dk-table"><thead><tr><th>USD</th><th>Hoy</th><th>Con {num(impact.structure.quantity, 0)} {deskName(view.structure)}</th><th>{none ? 'SPY' : `Con ${impact.control.quantity} SPY`}</th></tr></thead><tbody>
      {line('Efectivo', s => cash(s.cashUsd))}{line('Opciones', s => cash(s.optionsUsd))}{some(s => s.sharesUsd) && line('Acciones', s => cash(s.sharesUsd))}{some(s => s.billsUsd) && line('Letras', s => cash(s.billsUsd))}{line('Patrimonio', s => cash(s.equityUsd))}{line('Pérdida máxima', s => s.riskUsd == null && s.sharesUsd > 0 ? 'No acotada' : cash(s.riskUsd))}{line('Delta', s => num(s.delta, 1))}</tbody>
    </table>
    <p className="dk-sub">{impact.exitDays == null || impact.scenarioProblem ? `Sin escenarios. ${impact.scenarioProblem ?? ''}` : `Cambio estimado saliendo en ${impact.exitDays} días`}<HelpTip term="Cambio estimado"><p>Es un modelo: valúa cada pata con su volatilidad de hoy, más el cambio que dice la fila, e incluye costos y el spread de salida. SPY no incluye dividendos. No son probabilidades.</p></HelpTip></p>
    {!impact.scenarioProblem && <table className="dk-table" aria-label="Cambio estimado"><tbody>{impact.scenarios.map(s => <tr key={s.label}><td>{s.label}</td>{[s.keep, s.structure, none ? null : s.control].map((v, i) => <td key={i} className={tone(v).trim()}>{num(v, 0, true)}</td>)}</tr>)}</tbody></table>}
    {impact.control.problem && <p>SPY comparable: {impact.control.problem}</p>}
    <div className="dk-size"><label>Contratos<span className="dk-step"><button type="button" aria-label="Menos contratos" disabled={quantity <= 1} onClick={() => setQuantity(quantity - 1)}>−</button><b>{quantity}</b><button type="button" aria-label="Más contratos" disabled={quantity >= 50} onClick={() => setQuantity(quantity + 1)}>+</button></span></label>
      <p>Suma {usd(impact.addedRiskUsd)} de pérdida máxima{impact.addedRiskPct != null && `, ${num(impact.addedRiskPct, 1)} % del patrimonio`}, más {usd(impact.size.lossPerContractUsd * impact.structure.quantity - impact.addedRiskUsd, 2)} de costos. Por riesgo entran hasta <b>{impact.size.byRisk}</b>{impact.size.binding && ` (${impact.size.binding.toLowerCase()})`}. {quantity > 1 && 'El borrador es siempre por 1. '}Paper permite ahora <b>{impact.size.operable}</b>{impact.size.operableWhy ? `: ${impact.size.operableWhy.charAt(0).toLowerCase()}${impact.size.operableWhy.slice(1)}` : '.'}
        <HelpTip term="Contratos por riesgo"><p>El tope con menos lugar dividido por {usd(impact.size.lossPerContractUsd, 2)}, lo que se pierde con uno, costos incluidos.</p>{impact.size.limits.map(l => <p key={l.name}>{l.name}: queda {usd(l.residualUsd)} · {l.contracts} · {l.origin}</p>)}</HelpTip></p></div>
    <ul>{impact.size.unverified.map(x => <li key={x}>{x}</li>)}</ul>
    <div className="dk-buttons">{impact.asOf && <span className="dk-foot">Leída a las {clock(impact.asOf)} ARG</span>}<Button disabled={busy} onClick={() => navigator.clipboard?.writeText(impactText(view, impact)).then(() => setCopied('Copiado, sin saldos ni cuenta.'), () => setCopied('El navegador no dejó copiar.')) ?? setCopied('El navegador no deja copiar.')}>Copiar resumen</Button>{onAsk && <Button disabled={busy} onClick={() => onAsk(`${impactText(view, impact)}\n\n¿Qué cambia en mi exposición y qué podría cuestionar esta idea?`)}>Consultar impacto</Button>}</div>
    {copied && <p role="status">{copied}</p>}
  </div>;
}
