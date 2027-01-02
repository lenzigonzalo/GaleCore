import React, { useCallback, useEffect, useState } from 'react';
import { Button } from '../common/Button';
import { HelpTip } from '../common/HelpTip';
import { Status } from '../common/Status';
import { Tag } from '../common/Tag';
import { DecisionHistory, deskApi, Photo } from '../../api/desk';
import { tradeError } from '../../api/trade';
import { parseAmount, Result, useSave } from './DeskCapital';
import { deskName, Fig, strikesOf } from './Desk';
import { clock, day, num, pct } from './format';
import { WayTag } from './tags';

const VERDICT: Record<string, [string, 'off' | 'info' | 'warning']> = { esperar: ['Esperar', 'off'], investigar: ['Investigar', 'info'], considerar: ['Para considerar', 'warning'] };
const KIND: Record<string, string> = { esperar: 'Esperaste', descartar: 'Descartaste', borrador: 'Armaste un borrador', revisar: 'Revisaste' };

function useLoad<T>(f: () => Promise<T>, key: string) {
  const [data, setData] = useState<T | null>(null), [error, setError] = useState('');
  const load = useCallback(() => { let on = true; setError(''); f().then(d => { if (on) setData(d); }, e => { if (on) setError(tradeError(e)); }); return () => { on = false; }; }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(load, [load]);
  return { data, setData, error, load };
}
const Failed = ({ error, load }: { error: string; load: () => void }) => <p className="dk-warn" role="alert">{error} <Button compact onClick={load}>Reintentar</Button></p>;

export function MethodPage() { return <div className="dk-page"><Method/><History/><Photos/></div>; }

function Method() {
  const { data, setData, error, load } = useLoad(deskApi.method, 'm'), save = useSave(), [edit, setEdit] = useState<Record<string, string>>({});
  if (error && !data) return <section><h2>Método</h2><Failed error={error} load={load}/></section>;
  if (!data) return <section><h2>Método</h2><p role="status">Leyendo el método y las velas de SPY.</p><div className="skeleton dk-wait"/></section>;
  const { method: m, candidate: c } = data, [title, tone] = VERDICT[data.verdict];
  const submit = () => { const values = Object.fromEntries(Object.entries(edit).map(([k, v]) => [k, parseAmount(v) ?? NaN])); if (Object.values(values).some(Number.isNaN)) { save.setError('Hay un valor que no se entiende.'); return; } save.run(async () => { setData(await deskApi.saveMethod(m.version, values)); setEdit({}); }, 'Ficha guardada. No cambia los controles de Paper.'); };
  return <section><h2>{m.name}<HelpTip term="Hipótesis de aprendizaje"><p>{m.question}</p><p>Control: {m.control}</p>{m.evidence.map(e => <p key={e}>{e}</p>)}</HelpTip></h2>
    <p className="dk-warn">{m.warning}</p><p><Status tone={tone}>{title}</Status> {data.why}{data.calendarDay && ' Hoy es la rueda del control por calendario.'}</p>
    <div className="dk-method-figs">{data.now && <><Fig label={`Cierre ${day(data.now.date)}`} value={num(data.now.close)}/><Fig label="Máximo previo" value={num(data.now.level)}/></>}{data.lastPass && <Fig label="Último que pasó" value={day(data.lastPass.date)} sub={`${num(data.lastPass.close)} > ${num(data.lastPass.level)}`}/>}{data.lastFail && <Fig label="Último que quedó afuera" value={day(data.lastFail.date)} sub={`${num(data.lastFail.close)} ≤ ${num(data.lastFail.level)}`}/>}
      {c?.view && <Fig label={`${deskName(c.view.structure)} · ${day(c.view.expiration)}`} value={strikesOf(c.view.legs)} sub={`débito ${num(-c.view.credit)} · objetivo ${num(c.targetClose)} · revisión ${num(c.stopClose)}`}/>}</div>
    <form onSubmit={e => { e.preventDefault(); submit(); }}><table className="ui-table compact"><thead><tr><th>Regla</th><th>Valor</th><th>Origen</th><th>De dónde sale</th></tr></thead><tbody>{m.parameters.map(p => <tr key={p.id}><td>{p.name}</td><td><input className="dk-param" aria-label={p.name} inputMode="decimal" value={edit[p.id] ?? num(p.value, Number.isInteger(p.value) ? 0 : 2)} onChange={e => setEdit({ ...edit, [p.id]: e.target.value })}/> {p.unit}</td><td><Tag kind={p.origin === 'regla' ? 'order' : p.origin === 'evidencia' ? 'best' : 'plain'}>{p.origin === 'regla' ? 'Regla vigente' : p.origin === 'evidencia' ? 'Evidencia' : 'Supuesto'}</Tag></td><td className="dk-cut" title={p.detail}>{p.detail}</td></tr>)}</tbody></table>
      <div className="dk-buttons"><span className="dk-foot">{m.version === 0 ? 'Ficha original' : `Versión ${m.version} · ${day(m.savedAt, true)}`}</span><Button type="submit" pending={save.busy} disabled={Object.keys(edit).length === 0}>Guardar ficha</Button></div><Result s={save}/></form></section>;
}

/** Lo decidido, con su motivo y lo que hizo SPY después. También va al pie del Libro. */
export function History() {
  const [until, setUntil] = useState(''), { data, error, load } = useLoad<DecisionHistory>(() => deskApi.history(until || undefined), until);
  const waits = data?.summary.filter(s => s.kind === 'esperar') ?? [];
  return <section><h2>¿Qué pasó las veces que esperé?</h2>
    <label className="dk-until">Ver hasta<input type="date" value={until} onChange={e => setUntil(e.target.value)}/>{until && <Button compact variant="ghost" onClick={() => setUntil('')}>Mostrar todo</Button>}</label>
    {error && <Failed error={error} load={load}/>}
    {data && (data.decisions.length === 0 ? <p>{until ? 'Sin decisiones hasta ese día.' : 'Todavía no guardaste ninguna decisión.'}</p> : <>
      {waits.length > 0 && <div className="dk-method-figs">{waits.map(s => <Fig key={s.sessions} label={`SPY ${s.sessions === 1 ? '1 rueda' : `${s.sessions} ruedas`} después`} value={s.medianPct == null ? '—' : pct(s.medianPct)} sub={s.cases === 0 ? 'sin casos' : `${s.cases} ${s.cases === 1 ? 'caso' : 'casos'} · ${s.up} con suba`}/>)}</div>}
      <table className="ui-table compact"><thead><tr><th>Día</th><th>Decisión</th><th>Motivo</th><th className="num">SPY</th><th className="num">1 rueda</th><th className="num">5</th><th className="num">20</th></tr></thead><tbody>{data.decisions.map(d => { const o = data.outcomes.find(x => x.decisionId === d.id); return <tr key={d.id}><td>{day(d.at, true)} {clock(d.at)}</td><td><span className="tr-tags"><Tag kind={d.kind === 'borrador' ? 'order' : 'plain'}>{KIND[d.kind]}</Tag>{d.direction && <WayTag way={d.direction}/>}</span></td><td className="dk-cut" title={[d.reason, d.reviewIf && `Revisar si ${d.reviewIf}`].filter(Boolean).join('. ')}>{d.reason}{d.reviewIf && ` · revisar si ${d.reviewIf}`}</td><td className="num">{num(d.spot)}</td>{[o?.after1Pct, o?.after5Pct, o?.after20Pct].map((v, i) => <td key={i} className="num" title={v == null ? 'Todavía no pasó' : undefined}>{pct(v)}</td>)}</tr>; })}</tbody></table>
      <p className="dk-foot">Es lo que hizo SPY, no el resultado de una operación.</p></>)}</section>;
}

/** Qué guardó el capturador de la cadena. Acá sólo se lee. */
function Photos() {
  const { data, error, load } = useLoad(deskApi.photos, 'p');
  const state = (p: Photo) => p.problem ? p.problem : p.marketOpen ? 'Bolsa abierta' : 'Bolsa cerrada: no sirve como precio';
  const good = data?.photos.filter(p => p.marketOpen && !p.problem) ?? [];
  return <section><h2>Fotos de la cadena de SPY</h2>{error && <Failed error={error} load={load}/>}
    {data && <><p>{good.length === 0 ? 'Todavía no hay ninguna foto tomada con la bolsa abierta.' : `Hay cobertura desde el ${day(good[good.length - 1].session, true)}: ${good.length} ${good.length === 1 ? 'rueda' : 'ruedas'}.`}{data.gaps.length > 0 && ` Faltan ${data.gaps.length}: ${data.gaps.slice(0, 6).map(g => day(g)).join(', ')}${data.gaps.length > 6 ? '…' : ''}.`}</p>
      {data.photos.length > 0 && <table className="ui-table compact"><thead><tr><th>Rueda</th><th>Tomada</th><th>Estado</th><th className="num">Contratos</th><th className="num">Con bid y ask</th><th>Interés abierto del</th></tr></thead><tbody>{data.photos.slice(0, 20).map(p => <tr key={p.id}><td>{day(p.session, true)}</td><td>{p.from ? `${clock(p.from)}–${clock(p.to)} ARG` : '—'}</td><td>{state(p)}</td><td className="num">{num(p.contracts, 0)}</td><td className="num">{pct(p.quotedPct, 0, false)}</td><td>{day(p.oiDate)}</td></tr>)}</tbody></table>}</>}</section>;
}
