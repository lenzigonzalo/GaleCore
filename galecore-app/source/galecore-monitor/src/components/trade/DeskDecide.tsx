import React, { useEffect, useRef, useState } from 'react';
import { useCurrentUserStore } from '../../store/useCurrentUserStore';
import { Button } from '../common/Button';
import { Segmented } from '../common/Segmented';
import type { Decision, DecisionKind, DecisionPlan } from '../../api/desk';
import { StructureView, tradeError } from '../../api/trade';
import { day, num, ruleDate } from './format';
import { RoundTrip } from './DeskMeasures';
import { parseAmount, Result, useSave } from './DeskCapital';
import type { SearchTrace } from '../../api/explore';
import type { ExitChoice } from '../../api/trade';

export const DIRECTION: Record<string, string> = { put_credit_spread: 'alcista', call_debit_spread: 'alcista', call_credit_spread: 'bajista', put_debit_spread: 'bajista', iron_condor: 'neutral', iron_butterfly: 'neutral', reverse_iron_condor: 'movimiento', long_strangle: 'movimiento', long_straddle: 'movimiento', long_call: 'alcista', long_put: 'bajista' };
const TITLE: Record<Exclude<DecisionKind, 'borrador'>, string> = { esperar: 'Esperar', descartar: 'Descartar la idea', revisar: 'Revisar posición' };
export type Save = (kind: DecisionKind, fields: { reason: string; reviewIf?: string; reviewOn?: string; plan?: DecisionPlan; newThesis?: boolean; search?: SearchTrace | null }) => Promise<unknown>;

/** Seguir una idea o empezar otra: de eso depende contra qué se compara después. Sólo se pregunta si hay una en curso. */
function Idea({ alive, fresh, set }: { alive: Decision; fresh: boolean; set: (v: boolean) => void }) {
  return <div className="dk-idea"><Segmented label="Idea" value={fresh ? 'otra' : 'sigue'} options={[{ value: 'sigue', label: `Sigue la del ${day(alive.session ?? alive.at)}` }, { value: 'otra', label: 'Es otra idea' }]} onChange={v => set(v === 'otra')}/>{!fresh && <span title={alive.reason}>{alive.reason}</span>}</div>;
}

/** Esperar, descartar o revisar: un motivo y cuándo volver. Queda en el registro y no toca ninguna orden. */
export function DecideForm({ kind, onSave, back, alive, seed }: { /** Lo que propone la búsqueda: se puede cambiar. */ seed?: { reviewIf?: string | null; reviewOn?: string | null }; kind: Exclude<DecisionKind, 'borrador'>; onSave: Save; back: () => void; alive?: Decision | null }) {
  const [reason, setReason] = useState(''), [when, setWhen] = useState(seed?.reviewIf ?? ''), [on, setOn] = useState(seed?.reviewOn ?? ''), save = useSave(), wait = kind === 'esperar', [fresh, setFresh] = useState(false), asks = kind !== 'revisar' && !!alive;
  return <form className="dk-review" aria-label={TITLE[kind]} onSubmit={async e => { e.preventDefault(); if (await save.run(() => onSave(kind, { reason, reviewIf: when.trim() || undefined, reviewOn: on || undefined, ...(asks && fresh ? { newThesis: true } : {}) }), 'Guardado.')) back(); }}>
    {asks && <Idea alive={alive!} fresh={fresh} set={setFresh}/>}
    <label>Motivo<input autoFocus maxLength={600} value={reason} onChange={e => setReason(e.target.value)}/></label>
    {kind !== 'descartar' && <><label>Lo reviso si<input maxLength={300} value={when} onChange={e => setWhen(e.target.value)}/></label><label>O el día<input type="date" value={on} onChange={e => setOn(e.target.value)}/></label></>}
    <div><Button onClick={back}>Volver</Button><Button type="submit" variant="primary" pending={save.busy} disabled={!reason.trim() || (wait && !when.trim() && !on)}>{wait ? 'Guardar espera' : kind === 'descartar' ? 'Descartar idea' : 'Guardar revisión'}</Button></div><Result s={save}/></form>;
}

/** «Por menos de X no entro», guardado con la idea; X con signo: + cobra, − paga. */
export const floorText = (v: number) => `No entro por ${v < 0 ? 'más' : 'menos'} de ${num(Math.abs(v))}`;
export const readFloor = (text?: string | null): number | null => { const m = /^No entro por (más|menos) de ([\d.,]+)$/.exec(text ?? ''), n = m && parseAmount(m[2]); return m && n ? (m[1] === 'más' ? -n : n) : null; };
/** La estructura al límite escrito: riesgo y costo los rehace la API, con las mismas reglas que al preparar la orden. */
function useAtLimit(view: StructureView, limit: number, priceAt: (credit: number) => Promise<StructureView>): { at: StructureView | null; error: string } {
  const [r, set] = useState<{ at: StructureView | null; error: string }>({ at: null, error: '' }), same = Math.abs(limit - view.credit) < 1e-9, call = useRef(priceAt); call.current = priceAt;
  useEffect(() => {
    set({ at: null, error: '' }); if (same) return; let on = true;
    const wait = window.setTimeout(() => call.current(limit).then(v => { if (on) set({ at: v.problem ? null : v, error: v.problem ?? '' }); }, e => { if (on) set({ at: null, error: tradeError(e) }); }), 300);
    return () => { on = false; window.clearTimeout(wait); };
  }, [limit, same, view]);
  return same ? { at: view, error: '' } : r;
}
const TEXT = 'galecore:trade:borrador';
const keptText = (key?: string): Partial<Record<'reason' | 'goal' | 'invalidation' | 'responsible', string>> => { try { const k = JSON.parse(sessionStorage.getItem(TEXT) || 'null'); return key && k?.key === key ? k.v : {}; } catch { return {}; } };
const keepText = (key: string, v: object) => { try { sessionStorage.setItem(TEXT, JSON.stringify({ key, v })); } catch { /* sin guardado */ } };

const whoKey = () => `galecore:trade:responsable:${useCurrentUserStore.getState().user?.userId ?? ''}`;
const who = () => { try { return localStorage.getItem(whoKey()) ?? ''; } catch { return ''; } };
/** El plan completo antes de dejar lista una orden. Guardar el borrador no envía nada y se puede hacer con el mercado cerrado. */
export function DraftForm({ view, exitOn, proposed, chosen = true, goal, invalid, events = [], datesMissing, initial, blocked, pending, onSave, onPrepare, back, alive, keepAs, floor = null, onFloor, targetAt, priceAt, was }: {
  /** Lo que cobraba o pagaba al guardarlo, si se retoma. */ was?: number | null;
  /** La idea en curso con esa dirección. */ alive?: Decision | null;
  view: StructureView; exitOn: string; /** Los días antes de vencer que propone Paper. */ proposed?: number; /** La fecha la eligió el trader, no es la de fábrica. */ chosen?: boolean; goal: string; invalid: string; events?: { name: string; date: string }[]; /** Qué fechas no se pudieron leer: una lista vacía no es «no hay nada». */ datesMissing?: string | null; initial?: { reason: string; plan: DecisionPlan | null } | null; blocked: string; pending: boolean; onSave: Save; onPrepare: (summary: string, invalid: string, limit: number | undefined, out: { exitOn: string } | { exit: ExitChoice }) => void; back: () => void;
  /** La ganancia objetivo a un límite dado: precio de cierre y neto. */ targetAt?: (credit: number) => { tp: number; tpNet: number } | null;
  /** La estructura entera a otro límite. */ priceAt: (credit: number) => Promise<StructureView>;
  /** Con qué se guarda lo escrito mientras no se envía: sobrevive a recargar y a ir al Chat. */ keepAs?: string; floor?: number | null; onFloor?: (v: number | null) => void;
}) {
  const [v, set] = useState({ reason: initial?.reason ?? '', goal: initial?.plan?.goal ?? goal, invalidation: initial?.plan?.invalidation ?? invalid, responsible: initial?.plan?.responsible ?? who(), ...(initial ? {} : keptText(keepAs)) }), [saved, setSaved] = useState(!!initial), save = useSave(), [fresh, setFresh] = useState(false);
  useEffect(() => { if (keepAs) keepText(keepAs, v); }, [keepAs, v]);
  // El límite y el mínimo se escriben sin signo: si la operación paga, el mínimo es lo máximo que se acepta pagar.
  const sign = view.credit < 0 ? -1 : 1, [limit, setLimit] = useState(''), [min, setMin] = useState(floor == null ? '' : num(Math.abs(floor))), limitN = parseAmount(limit), minN = parseAmount(min), badLimit = [limitN, minN].some(n => n != null && (Number.isNaN(n) || n <= 0));
  const price = limitN == null || Number.isNaN(limitN) ? view.credit : sign * limitN, crossed = minN != null && !Number.isNaN(minN) && price < sign * minN - 1e-9, [anyway, setAnyway] = useState<number | null>(null), again = crossed && anyway !== price;
  const edit = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => { set({ ...v, [k]: e.target.value }); setSaved(false); }, full = Object.values(v).every(x => x.trim());
  // Con otro límite, el objetivo propuesto se rehace; si lo escribió el trader, queda como lo escribió.
  const target = targetAt?.(price) ?? null, offered = target ? goalText(price, target.tp, target.tpNet) : '', last = useRef(offered);
  useEffect(() => { if (badLimit || offered === last.current) return; const before = last.current; last.current = offered; set(x => x.goal === before ? { ...x, goal: offered } : x); }, [offered, badLimit]);
  const priced = useAtLimit(view, badLimit ? view.credit : price, priceAt);
  // La salida por tiempo es de esta operación: días antes de vencer, parte del plazo o la fecha del gráfico. El servidor la resuelve y la guarda con la posición.
  const [how, setHow] = useState<'dias' | 'plazo' | 'fecha'>(chosen || !proposed || view.dte <= proposed ? 'fecha' : 'dias'), [part, setPart] = useState(String(proposed ?? '')), n = parseAmount(part) ?? NaN;
  const left = how === 'plazo' ? Math.ceil(view.dte * (1 - n / 100) - 1e-9) : n, fits = how === 'fecha' ? exitOn < view.expiration.slice(0, 10) : Number.isInteger(left) && left >= 1 && left < view.dte && n > 0, out = how === 'fecha' || !fits ? exitOn : ruleDate(view.expiration, left);
  const setExit = (h: typeof how, p: string) => { setHow(h); setPart(p); setSaved(false); };
  // Cambiar la fecha de salida cambia el plan: hay que guardarlo de nuevo.
  const current = saved && (!initial?.plan || initial.plan.exitOn === out || save.done !== '');
  const noStop = badLimit ? null : priced.at?.cost?.stopProblem;
  const ready = full && !badLimit && !(current && (!fits || !!blocked || again || !!priced.error || !!noStop));
  const submit = async () => { if (current) { onPrepare(v.reason, v.invalidation, limitN == null ? undefined : sign * limitN, how === 'fecha' ? { exitOn } : { exit: how === 'dias' ? { exitDte: n } : { termPct: n } }); return; } if (await save.run(() => onSave('borrador', { reason: v.reason, reviewIf: minN == null ? undefined : floorText(sign * minN), plan: { goal: v.goal, invalidation: v.invalidation, exitOn: out, responsible: v.responsible }, ...(alive && fresh ? { newThesis: true } : {}) }), 'Borrador guardado. No se envió nada.')) { try { localStorage.setItem(whoKey(), v.responsible); } catch { /* sin guardado */ } setSaved(true); setFresh(false); } };
  return <form className="dk-review" aria-label="Borrador" onSubmit={e => { e.preventDefault(); if (ready) submit(); }}>
    {alive && !current && <Idea alive={alive} fresh={fresh} set={setFresh}/>}
    {was != null && save.done === '' && Math.abs(was - view.credit) >= 0.005 && <p role="status">El precio cambió: cuando lo guardaste {was < 0 ? 'pagaba' : 'cobraba'} {num(Math.abs(was))}; ahora {num(Math.abs(view.credit))}.</p>}
    <label>Tesis<input autoFocus maxLength={600} value={v.reason} onChange={edit('reason')}/></label><label>Objetivo<input maxLength={300} value={v.goal} onChange={edit('goal')}/></label><label>Invalidación<input maxLength={300} placeholder="Qué cierre de SPY la da por equivocada" value={v.invalidation} onChange={edit('invalidation')}/></label>
    <label>Salida<select value={how} onChange={e => setExit(e.target.value as typeof how, e.target.value === 'plazo' ? '50' : String(proposed ?? ''))}><option value="dias">Días antes de vencer</option><option value="plazo">Parte del plazo</option><option value="fecha">Fecha del gráfico</option></select></label>{how !== 'fecha' && <label>{how === 'dias' ? 'Días antes' : '% del plazo'}<input inputMode="numeric" value={part} onChange={e => setExit(how, e.target.value)}/></label>}<p className={fits ? undefined : 'dk-warn'}>{fits ? `Salís el ${day(out, true)}. Vence ${day(view.expiration)}.` : 'La salida tiene que ser después de hoy y antes del vencimiento.'}</p>{datesMissing && <p className="dk-warn" role="status">{datesMissing}</p>}<label>Responsable<input maxLength={80} value={v.responsible} onChange={edit('responsible')}/></label>
    <label>{sign > 0 ? 'Límite, cobrar' : 'Límite, pagar'}<input inputMode="decimal" placeholder={`${num(Math.abs(view.credit))}, lo que se ejecuta ya`} value={limit} onChange={e => setLimit(e.target.value)}/></label>
    <label>{sign > 0 ? 'Por menos de' : 'Por más de'}<input inputMode="decimal" placeholder="no entro" value={min} onChange={e => { setMin(e.target.value); setSaved(false); const n = parseAmount(e.target.value); if (n == null || n > 0) onFloor?.(n == null ? null : sign * n); }}/></label>
    {badLimit && <p className="dk-warn">El límite y el mínimo son precios por acción, mayores que cero.</p>}
    {crossed && <p className="dk-warn" role="alert">{sign > 0 ? 'Cobrarías' : 'Pagarías'} {num(Math.abs(price))} y pusiste que por {sign > 0 ? 'menos' : 'más'} de {num(minN)} no entrás. {again && current && <Button compact onClick={() => setAnyway(price)}>Entrar igual</Button>}</p>}
    {!badLimit && (priced.at ? <RoundTrip cost={priced.at.cost} target={target?.tpNet}/> : priced.error ? <p className="dk-warn" role="alert">{priced.error}</p> : <p role="status">Midiendo con ese límite.</p>)}
    {!badLimit && limitN != null && priced.at && <p>Con ese límite, la pérdida máxima es {num(-(priced.at.maxLoss + priced.at.costs), 0)} USD.</p>}
    {noStop && <p className="dk-warn" role="alert">No se puede abrir: {noStop}.</p>}
    {events.length > 0 && <p>{[['Antes de salir', events.filter(e => e.date <= out)], ['Después', events.filter(e => e.date > out)]].map(([when, list]) => (list as typeof events).length > 0 && <span key={when as string}>{when as string}: {(list as typeof events).map(e => `${e.name} ${day(e.date)}`).join(', ')}. </span>)}</p>}
    {!full && <p>Falta {[['reason', 'la tesis'], ['goal', 'el objetivo'], ['invalidation', 'la invalidación'], ['responsible', 'el responsable']].filter(([k]) => !v[k as keyof typeof v].trim()).map(([, t]) => t).join(', ')}.</p>}
    {current && blocked && <p className="dk-warn">{blocked}</p>}
    <div><Button onClick={back}>Volver</Button><Button type="submit" variant="primary" pending={save.busy || pending} disabled={!ready}>{current ? 'Preparar orden' : 'Guardar borrador'}</Button></div><Result s={save}/></form>;
}
/** El objetivo propuesto: el mismo límite que usa el control de salida. */
export const goalText = (credit: number, tp: number, net: number) => `Cerrar a ${num(Math.abs(tp))} (${num(net, 0, true)} USD netos)`;
