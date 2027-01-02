import React, { useEffect, useRef, useState } from 'react';
import { Button } from '../common/Button';
import { HelpTip } from '../common/HelpTip';
import { pesosApi, PesosDecision, PesosInput, PesosItem, PesosResult, PesosShare } from '../../api/desk';
import { tradeError } from '../../api/trade';
import { useCurrentUserStore } from '../../store/useCurrentUserStore';
import { parseAmount, useRequestId, useSave } from '../trade/DeskCapital';
import { day, num } from '../trade/format';
import './Pesos.css';

const ars = (v: number | null | undefined) => v == null ? '—' : `$ ${num(v, 0)}`;
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
interface Row { name: string; amount: string; date: string }
interface Draft { available: string; asOf: string; monthly: string; extra: string; next: string; need: string; reserve: string; why: string; goal: PesosInput['goal']; spend: Row[]; pending: Row[] }
const row = (i?: PesosItem): Row => ({ name: i?.name ?? '', amount: i ? num(i.ars, 0) : '', date: i?.date ?? '' });
const blank = (): Draft => ({ available: '', asOf: today(), monthly: '', extra: '', next: '', need: '', reserve: '', why: '', goal: 'pesos', spend: [row()], pending: [] });
// Lo escrito sobrevive a cambiar de pantalla, sólo en memoria y sólo para esa persona.
let kept: { user: string; draft: Draft } | null = null;

/** Los campos a lo que pide la API; el texto dice qué falta. */
export function readDraft(d: Draft): PesosInput | string {
  const n = (t: string) => parseAmount(t), available = n(d.available), reserve = n(d.reserve) ?? 0, monthly = n(d.monthly), extra = n(d.extra);
  if (available == null) return 'Falta cuánto tenés disponible hoy.';
  const items = (rows: Row[]) => rows.filter(r => r.name.trim() || r.amount.trim()).map(r => ({ name: r.name.trim(), ars: n(r.amount) ?? NaN, date: r.date || null }));
  const commitments = items(d.spend), pending = items(d.pending);
  if ([available, reserve, monthly, extra, ...commitments.map(c => c.ars), ...pending.map(c => c.ars)].some(Number.isNaN)) return 'Hay un importe que falta o no se entiende.';
  if ([...commitments, ...pending].some(c => !c.name)) return 'Hay un renglón sin nombre.';
  return { availableArs: available, asOf: d.asOf, source: 'cargado por vos', commitments, reserveArs: reserve, reserveReason: d.why.trim() || null, pending, nextIncomeOn: d.next || null, needBy: d.need || null, goal: d.goal, recurringArs: monthly, extraordinaryArs: extra };
}

export function pesosQuestion(i: PesosInput, r: PesosResult) {
  return `Cobré el sueldo y el aguinaldo, ¿qué hago con estos pesos? Contexto: Argentina, en ARS.\nDisponible al ${day(i.asOf, true)}: ${ars(r.availableArs)}. Comprometido hasta ${i.nextIncomeOn ? `el ${day(i.nextIncomeOn, true)}` : 'el próximo ingreso (sin fecha)'}: ${ars(r.committedArs)}. Reserva: ${ars(r.reserveArs)}. ${r.shortfallArs > 0 ? `Faltan ${ars(r.shortfallArs)}` : `Excedente: ${ars(r.surplusArs)}`}.${i.needBy ? ` Lo necesito el ${day(i.needBy, true)}.` : ''} Objetivo: ${i.goal === 'dolares' ? 'pasarme a dólares' : 'mantenerlo en pesos'}.\nCompará alternativas locales para ese plazo con tasa, fecha y fuente, y decime qué dato falta.`;
}

/** Qué hago con mis pesos: la cuenta, las alternativas y la decisión guardada. No mueve dinero. */
export function Pesos({ onAsk }: { onAsk?: (text: string) => void }) {
  const user = useCurrentUserStore(s => s.user?.userId) ?? '';
  const [open, setOpen] = useState(() => kept?.user === user), [d, setD] = useState<Draft>(() => kept?.user === user ? kept.draft : blank()), [plans, setPlans] = useState<PesosDecision[] | null>(null), [plansError, setPlansError] = useState('');
  const [answer, setAnswer] = useState<{ input: PesosInput; result: PesosResult } | null>(null), calc = useSave(), save = useSave(), ids = useRequestId(), alive = useRef(true);
  const [shares, setShares] = useState<{ destination: string; amount: string }[]>([]), [reason, setReason] = useState(''), [review, setReview] = useState('');
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { if (open) kept = { user, draft: d }; }, [open, user, d]);
  useEffect(() => { if (!open || plans) return; pesosApi.plans().then(p => { if (alive.current) setPlans(p); }, e => { if (alive.current) setPlansError(tradeError(e)); }); }, [open, plans]);
  const set = (patch: Partial<Draft>) => { setD({ ...d, ...patch }); setAnswer(null); };
  const last = plans?.[0], left = answer ? answer.result.surplusArs - shares.reduce((a, s) => a + (parseAmount(s.amount) ?? 0), 0) : 0;
  const submit = () => { const input = readDraft(d); if (typeof input === 'string') { calc.setError(input); return; } calc.run(async () => { const result = await pesosApi.calculate(input); if (alive.current) { setAnswer({ input, result }); setShares(result.surplusArs > 0 ? [{ destination: '', amount: num(result.surplusArs, 0) }] : []); } }, ''); };
  const keep = () => { const out: PesosShare[] = shares.filter(s => s.destination.trim() || s.amount.trim()).map(s => ({ destination: s.destination.trim(), ars: parseAmount(s.amount) ?? NaN })); if (out.some(s => !s.destination || Number.isNaN(s.ars))) { save.setError('Cada destino necesita nombre e importe.'); return; }
    save.run(async () => { setPlans(await pesosApi.save({ requestId: ids.of([answer!.input, out, reason, review]), input: answer!.input, shares: out, reason, reviewOn: review || undefined })); ids.done(); setReason(''); }, 'Decisión guardada. No se movió dinero.'); };
  if (!open) return <div className="ps-page"><Button onClick={() => setOpen(true)}>¿Qué hago con mis pesos?</Button></div>;
  const rows = (name: 'spend' | 'pending', title: string, add: string) => <fieldset><legend>{title}</legend>{d[name].map((r, i) => { const edit = (p: Partial<Row>) => set({ [name]: d[name].map((x, j) => j === i ? { ...x, ...p } : x) }); return <div className="ps-row" key={i}><input aria-label={`${title}: nombre ${i + 1}`} placeholder="Nombre" maxLength={80} value={r.name} onChange={e => edit({ name: e.target.value })}/><input aria-label={`${title}: importe ${i + 1}`} placeholder="Importe" inputMode="decimal" value={r.amount} onChange={e => edit({ amount: e.target.value })}/><input aria-label={`${title}: fecha ${i + 1}`} type="date" value={r.date} onChange={e => edit({ date: e.target.value })}/><Button compact variant="ghost" onClick={() => set({ [name]: d[name].filter((_, j) => j !== i) })}>Quitar</Button></div>; })}
    <Button compact variant="ghost" onClick={() => set({ [name]: [...d[name], row()] })}>{add}</Button></fieldset>;
  const amount = (k: 'available' | 'monthly' | 'extra' | 'reserve', label: string) => <label><span>{label}</span><input inputMode="decimal" value={d[k]} onChange={e => set({ [k]: e.target.value })}/></label>;
  const date = (k: 'asOf' | 'next' | 'need', label: string) => <label><span>{label}</span><input type="date" value={d[k]} onChange={e => set({ [k]: e.target.value })}/></label>;
  const r = answer?.result;
  return <section className="ps-page open" aria-label="Mis pesos"><header><h2>¿Qué hago con mis pesos?</h2><Button compact variant="ghost" onClick={() => { setOpen(false); kept = null; }}>Cerrar</Button></header>
    {last && !answer && d.available === '' && <p>Tu último plan es del {day(last.at, true)}. <Button compact onClick={() => set({ spend: last.input.commitments.map(c => ({ ...row(c), date: '' })), reserve: num(last.input.reserveArs, 0), why: last.input.reserveReason ?? '', goal: last.input.goal })}>Usar los mismos gastos y reserva</Button></p>}
    <form onSubmit={e => { e.preventDefault(); submit(); }}>
      <div className="ps-grid">{amount('available', 'Disponible hoy, con lo ya cobrado')}{date('asOf', 'Saldo del día')}{amount('monthly', 'De eso, sueldo de todos los meses')}{amount('extra', 'De eso, aguinaldo o extra')}{date('next', 'Próximo ingreso')}{amount('reserve', 'Reserva que no querés tocar')}<label><span>Para qué es la reserva</span><input maxLength={200} value={d.why} onChange={e => set({ why: e.target.value })}/></label>{date('need', 'Cuándo necesitás el excedente')}
        <label><span>Lo querés en</span><select value={d.goal} onChange={e => set({ goal: e.target.value as Draft['goal'] })}><option value="pesos">Pesos</option><option value="dolares">Dólares</option></select></label></div>
      <div className="ps-pair">{rows('spend', 'Gastos hasta el próximo ingreso', 'Agregar gasto')}{rows('pending', 'Todavía no cobrado', 'Agregar cobro pendiente')}</div>
      <Button type="submit" variant="primary" pending={calc.busy}>Calcular</Button>{calc.error && <p className="ps-bad" role="alert">{calc.error}</p>}</form>
    {r && <div className="ps-answer" aria-live="polite">
      <dl><div><dt>Disponible</dt><dd>{ars(r.availableArs)}</dd></div><div><dt>Comprometido</dt><dd>− {ars(r.committedArs)}</dd></div><div><dt>Reserva</dt><dd>− {ars(r.reserveArs)}</dd></div>{r.shortfallArs > 0 ? <div className="total bad"><dt>Te faltan</dt><dd>{ars(r.shortfallArs)}</dd></div> : <div className="total"><dt>Te sobran</dt><dd>{ars(r.surplusArs)}</dd></div>}</dl>
      {r.reserveTouchedOn && <p className="ps-bad">El {day(r.reserveTouchedOn, true)} empezás a usar la reserva.{r.shortOn ? ` El ${day(r.shortOn, true)} no te alcanza: faltan ${ars(-Math.min(...r.days.map(x => x.balanceArs)))} para pagar${r.reserveArs > 0 ? ` y ${ars(r.reserveArs)} para reponer la reserva` : ''}.` : ' El dinero alcanza si la usás.'}{answer!.input.pending.filter(p => p.date).map(p => ` El ${day(p.date!, true)} entrarían ${ars(p.ars)} de ${p.name}.`).join('')}</p>}
      {r.notes.length > 0 && <ul>{r.notes.map(n => <li key={n}>{n}</li>)}</ul>}
      {r.alternatives.length > 0 && <div className="ps-scroll"><table className="ui-table compact"><thead><tr><th>Para lo que sobra</th><th>Disponible</th><th className="num">Tasa o precio</th><th className="num">Suma estimada</th><th>Riesgo</th><th>Dato</th></tr></thead><tbody>{r.alternatives.map(a => <tr key={a.name}><td>{a.name}</td><td>{a.freeOn ? a.days === 0 ? 'Hoy' : `${day(a.freeOn)} · ${a.days} días` : '—'}</td><td className="num">{a.ratePct == null ? '—' : `${num(a.ratePct)}${a.rateKind.startsWith('ARS') ? '' : ' %'} ${a.rateKind}`}</td><td className="num">{a.resultArs == null ? '—' : ars(a.resultArs)}</td><td>{[a.risk, a.limit].filter(Boolean).join('. ')}</td><td>{[a.source, a.asOf ? day(a.asOf, true) : ''].filter(Boolean).join(' · ') || '—'}</td></tr>)}</tbody></table></div>}
      {r.alternatives.length > 0 && <p>La suma es bruta: no descuenta comisiones ni impuestos.<HelpTip term="Cómo comparar"><p>Cada fila llega a una fecha distinta. Las tasas son efectivas anuales, para poder compararlas; la suma estimada es sólo por los días de cada fila. Los datos son publicados, no una oferta para vos.</p></HelpTip></p>}
      <form onSubmit={e => { e.preventDefault(); keep(); }}><h3>{r.surplusArs > 0 ? 'Qué decidiste' : 'Cómo lo vas a cubrir'}</h3>
        {shares.map((s, i) => { const edit = (p: object) => setShares(shares.map((x, j) => j === i ? { ...x, ...p } : x)); return <div className="ps-row" key={i}><input aria-label={`Destino ${i + 1}`} placeholder="Destino" maxLength={80} value={s.destination} onChange={e => edit({ destination: e.target.value })}/><input aria-label={`Importe del destino ${i + 1}`} inputMode="decimal" value={s.amount} onChange={e => edit({ amount: e.target.value })}/><Button compact variant="ghost" onClick={() => setShares(shares.filter((_, j) => j !== i))}>Quitar</Button></div>; })}
        {r.surplusArs > 0 && <p className={left < -0.5 ? 'ps-bad' : ''}><Button compact variant="ghost" onClick={() => setShares([...shares, { destination: '', amount: '' }])}>Agregar destino</Button> {left < -0.5 ? `Te pasás por ${ars(-left)}.` : `Sin asignar ${ars(left)}.`}</p>}
        <div className="ps-grid"><label className="wide"><span>Motivo</span><input maxLength={600} value={reason} onChange={e => setReason(e.target.value)}/></label><label><span>Lo reviso el</span><input type="date" value={review} onChange={e => setReview(e.target.value)}/></label></div>
        <div className="ps-buttons">{onAsk && <Button onClick={() => onAsk(pesosQuestion(answer!.input, r))}>Preguntar en el chat</Button>}<Button type="submit" variant="primary" pending={save.busy} disabled={!reason.trim() || left < -0.5}>Guardar decisión</Button></div>{(save.error || save.done) && <p role="status" className={save.error ? 'ps-bad' : ''}>{save.error || save.done}</p>}</form></div>}
    {plansError && <p className="ps-bad" role="alert">Tus planes guardados: {plansError}</p>}
    {plans && plans.length > 0 && <div className="ps-plans"><h3>Planes guardados</h3>{plans.slice(0, 6).map(p => <Plan key={p.id} plan={p} onChange={setPlans}/>)}</div>}</section>;
}

function Plan({ plan: p, onChange }: { plan: PesosDecision; onChange: (p: PesosDecision[]) => void }) {
  const [actual, setActual] = useState<string[] | null>(null), [note, setNote] = useState(''), save = useSave();
  const submit = () => { const values = actual!.map(a => parseAmount(a) ?? NaN); if (values.some(Number.isNaN)) { save.setError('Falta un importe. Si no pasó, poné 0.'); return; } save.run(async () => { onChange(await pesosApi.review(p.id, p.shares.map((s, i) => ({ destination: s.destination, ars: values[i] })), note)); setActual(null); }, ''); };
  return <article><p><b>{day(p.at, true)}</b> · {p.result.shortfallArs > 0 ? `faltaban ${ars(p.result.shortfallArs)}` : `sobraban ${ars(p.result.surplusArs)}`} · {p.reason}{p.reviewOn && !p.reviewedAt ? ` · revisar el ${day(p.reviewOn, true)}` : ''}</p>
    {p.shares.length > 0 && <form onSubmit={e => { e.preventDefault(); submit(); }}><table className="ui-table compact"><thead><tr><th>Destino</th><th className="num">Plan</th><th className="num">Lo que pasó</th><th className="num">Diferencia</th></tr></thead><tbody>{p.shares.map((s, i) => { const done = p.actual?.[i]?.ars; return <tr key={i}><td>{s.destination}</td><td className="num">{ars(s.ars)}</td><td className="num">{actual ? <input aria-label={`Lo que pasó con ${s.destination}`} inputMode="decimal" value={actual[i]} onChange={e => setActual(actual.map((x, j) => j === i ? e.target.value : x))}/> : ars(done)}</td><td className="num">{done == null ? '—' : num(done - s.ars, 0, true)}</td></tr>; })}</tbody></table>
      {actual ? <div className="ps-buttons"><input aria-label="Nota de la revisión" placeholder="Nota" maxLength={600} value={note} onChange={e => setNote(e.target.value)}/><Button onClick={() => setActual(null)}>Volver</Button><Button type="submit" variant="primary" pending={save.busy}>Guardar revisión</Button></div> : <Button compact onClick={() => setActual(p.shares.map((_, i) => p.actual?.[i] ? num(p.actual[i].ars, 0) : ''))}>{p.reviewedAt ? 'Corregir lo que pasó' : 'Cargar lo que pasó'}</Button>}
      {p.reviewNote && !actual && <p>{p.reviewNote}</p>}{save.error && <p className="ps-bad" role="alert">{save.error}</p>}</form>}</article>;
}
