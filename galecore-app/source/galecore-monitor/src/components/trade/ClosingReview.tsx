import React, { useEffect, useState } from 'react';
import { Button } from '../common/Button';
import { Status, StatusTone } from '../common/Status';
import { Closing, exploreApi } from '../../api/explore';
import { tradeError } from '../../api/trade';
import { clock, day, num, tone, usd } from './format';

const STATE: Record<string, [StatusTone, string]> = { cumple: ['ok', 'Cumplido'], no_cumple: ['warning', 'No cumplido'], informativo: ['info', 'Para mirar'], sin_dato: ['off', 'Sin dato'] };
const PROCESS: Record<string, string> = { cumplido: 'Se siguió el plan', no_cumplido: 'El plan no se siguió entero', sin_evidencia: 'Faltan datos para decirlo' };
const RESULT: Record<string, string> = { ganancia: 'Ganó', perdida: 'Perdió', neutro: 'Sin ganancia ni pérdida', sin_dato: 'Sin resultado' };
const dated = (t: string) => t.replace(/\d{4}-\d\d-\d\d/g, d => day(d, true));

/** Lo planeado contra lo hecho, el proceso aparte del resultado y de dónde salió la plata. */
export function ClosingReview({ id, net, provisional = false }: { id: string; /** El neto del libro, el único que se muestra como resultado. */ net: number | null; provisional?: boolean }) {
  // Al llegar la comisión real cambia el neto: la revisión se vuelve a pedir.
  const [c, set] = useState<Closing | null>(null), [error, setError] = useState(''), [n, again] = useState(0);
  useEffect(() => { let on = true; setError(''); exploreApi.closing(id).then(v => { if (!on) return; set(v); if (!v) setError('Todavía no hay revisión de este cierre.'); }, e => { if (on) setError(tradeError(e)); }); return () => { on = false; }; }, [id, n, net, provisional]);
  if (!c) return <p role={error ? 'alert' : 'status'}>{error ? <>{error} <Button compact onClick={() => again(n + 1)}>Reintentar</Button></> : 'Armando la revisión.'}</p>;
  const same = net != null && c.netUsd != null && Math.abs(c.netUsd - net) < .005;
  const a = c.attribution, g = c.gap, steps = c.sequence ?? [];
  return <div className="dk-closing"><div className="dk-method-figs"><p><span>Proceso</span><b>{PROCESS[c.process] ?? c.process.replace(/_/g, ' ')}</b></p><p><span>Resultado</span><b className={tone(c.netUsd).trim()}>{RESULT[c.result] ?? c.result}</b></p></div>{same || c.netUsd == null ? <p>{c.reads}</p> : <p role="status">{provisional || net == null ? 'El neto es provisional: el detalle en dólares aparece cuando coincida con el del libro.' : `La revisión llega a ${usd(c.netUsd, 2, true)} y el libro a ${usd(net, 2, true)}. Manda el libro.`}</p>}
    {same && g && (g.missing ? <p>Previsto contra final: {g.missing}</p> : <section aria-label="Previsto contra final"><div className="dk-method-figs"><p><span>{g.rule}, previsto</span><b>{num(g.expectedUsd, 2, true)}</b></p><p><span>Final</span><b>{num(g.finalUsd, 2, true)}</b></p><p><span>Diferencia</span><b className={tone(g.differenceUsd).trim()}>{num(g.differenceUsd, 2, true)}</b></p></div>
      <p>La diferencia no es toda deslizamiento: junta lo que se movió el precio hasta ejecutar, la horquilla y las comisiones.</p></section>)}
    {same && steps.length > 0 && <table className="ui-table compact"><thead><tr><th>Cómo se cerró</th><th>Hora ARG</th><th className="num">Neto a ese precio</th></tr></thead><tbody>{steps.map((s, i) => <tr key={i}><td className="tr-wrap">{s.name}</td><td>{day(s.at)} {clock(s.at)}</td><td className={'num' + tone(s.netUsd)}>{num(s.netUsd, 2, true)}</td></tr>)}</tbody></table>}
    {!!c.sequenceMissing?.length && <p>No quedó registro de todo. {c.sequenceMissing.join(' ')}</p>}
    <table className="ui-table compact dk-plan"><thead><tr><th>Plan</th><th>Planeado</th><th>Hecho</th><th/></tr></thead><tbody>{c.plan.map(p => <tr key={p.id}><td>{p.name}</td><td className="tr-wrap" data-t="Planeado: ">{dated(p.planned)}</td><td className="tr-wrap" data-t="Hecho: ">{dated(p.actual)}</td><td className="num"><Status tone={(STATE[p.state] ?? STATE.sin_dato)[0]}>{(STATE[p.state] ?? STATE.sin_dato)[1]}</Status></td></tr>)}</tbody></table>
    {same && a && a.parts.length > 0 && <table className="ui-table compact"><thead><tr><th>De dónde salió</th><th className="num">USD</th><th className="num">Entre</th></tr></thead><tbody>{a.parts.map(p => <tr key={p.id} title={p.reads}><td>{p.name}</td><td className={'num' + tone(p.usd)}>{num(p.usd, 2, true)}</td><td className="num">{p.lowUsd == null || p.highUsd == null ? '' : `${num(p.lowUsd, 2, true)} y ${num(p.highUsd, 2, true)}`}</td></tr>)}
      <tr><td>Sin explicar</td><td className="num">{num(a.unattributedUsd ?? a.residualUsd, 2, true)}</td><td/></tr><tr><td><b>Total neto</b></td><td className={'num' + tone(a.netUsd)}><b>{num(a.netUsd, 2, true)}</b></td><td/></tr></tbody></table>}
    {[...(a?.cannotConclude ?? []), ...c.missing].map(m => <p key={m}>{m}</p>)}</div>;
}
