import React, { useState } from 'react';
import { useCurrentUserStore } from '../../store/useCurrentUserStore';
import { Button } from '../common/Button';
import { Segmented } from '../common/Segmented';
import type { Decision, DecisionKind, DecisionPlan } from '../../api/desk';
import type { StructureView } from '../../api/trade';
import { day, num } from './format';
import { Result, useSave } from './DeskCapital';

export const DIRECTION: Record<string, string> = { put_credit_spread: 'alcista', call_debit_spread: 'alcista', call_credit_spread: 'bajista', put_debit_spread: 'bajista', iron_condor: 'neutral', reverse_iron_condor: 'movimiento' };
const TITLE: Record<Exclude<DecisionKind, 'borrador'>, string> = { esperar: 'Esperar', descartar: 'Descartar la idea', revisar: 'Revisar posición' };
export type Save = (kind: DecisionKind, fields: { reason: string; reviewIf?: string; reviewOn?: string; plan?: DecisionPlan; newThesis?: boolean }) => Promise<unknown>;

/** Seguir una idea o empezar otra: de eso depende contra qué se compara después. Sólo se pregunta si hay una en curso. */
function Idea({ alive, fresh, set }: { alive: Decision; fresh: boolean; set: (v: boolean) => void }) {
  return <div className="dk-idea"><Segmented label="Idea" value={fresh ? 'otra' : 'sigue'} options={[{ value: 'sigue', label: `Sigue la del ${day(alive.session ?? alive.at)}` }, { value: 'otra', label: 'Es otra idea' }]} onChange={v => set(v === 'otra')}/>{!fresh && <span title={alive.reason}>{alive.reason}</span>}</div>;
}

/** Esperar, descartar o revisar: un motivo y cuándo volver. Queda en el registro y no toca ninguna orden. */
export function DecideForm({ kind, onSave, back, alive }: { kind: Exclude<DecisionKind, 'borrador'>; onSave: Save; back: () => void; alive?: Decision | null }) {
  const [reason, setReason] = useState(''), [when, setWhen] = useState(''), [on, setOn] = useState(''), save = useSave(), wait = kind === 'esperar', [fresh, setFresh] = useState(false), asks = kind !== 'revisar' && !!alive;
  return <form className="dk-review" aria-label={TITLE[kind]} onSubmit={async e => { e.preventDefault(); if (await save.run(() => onSave(kind, { reason, reviewIf: when.trim() || undefined, reviewOn: on || undefined, ...(asks && fresh ? { newThesis: true } : {}) }), 'Guardado.')) back(); }}>
    {asks && <Idea alive={alive!} fresh={fresh} set={setFresh}/>}
    <label>Motivo<input autoFocus maxLength={600} value={reason} onChange={e => setReason(e.target.value)}/></label>
    {kind !== 'descartar' && <><label>Lo reviso si<input maxLength={300} value={when} onChange={e => setWhen(e.target.value)}/></label><label>O el día<input type="date" value={on} onChange={e => setOn(e.target.value)}/></label></>}
    <div><Button onClick={back}>Volver</Button><Button type="submit" variant="primary" pending={save.busy} disabled={!reason.trim() || (wait && !when.trim() && !on)}>{wait ? 'Guardar espera' : kind === 'descartar' ? 'Descartar' : 'Guardar revisión'}</Button></div><Result s={save}/></form>;
}

const whoKey = () => `galecore:trade:responsable:${useCurrentUserStore.getState().user?.userId ?? ''}`;
const who = () => { try { return localStorage.getItem(whoKey()) ?? ''; } catch { return ''; } };
/** El plan completo antes de dejar lista una orden. Guardar el borrador no envía nada y se puede hacer con el mercado cerrado. */
export function DraftForm({ view, exitOn, goal, invalid, events = [], initial, blocked, pending, onSave, onPrepare, back, alive }: {
  /** La idea en curso con esa dirección. */ alive?: Decision | null;
  view: StructureView; exitOn: string; goal: string; invalid: string; events?: { name: string; date: string }[]; initial?: { reason: string; plan: DecisionPlan | null } | null; blocked: string; pending: boolean; onSave: Save; onPrepare: (summary: string, invalid: string) => void; back: () => void;
}) {
  const [v, set] = useState({ reason: initial?.reason ?? '', goal: initial?.plan?.goal ?? goal, invalidation: initial?.plan?.invalidation ?? invalid, responsible: initial?.plan?.responsible ?? who() }), [saved, setSaved] = useState(!!initial), save = useSave(), [fresh, setFresh] = useState(false);
  const edit = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => { set({ ...v, [k]: e.target.value }); setSaved(false); }, full = Object.values(v).every(x => x.trim());
  // Cambiar la fecha de salida cambia el plan: hay que guardarlo de nuevo.
  const current = saved && (!initial?.plan || initial.plan.exitOn === exitOn || save.done !== '');
  const submit = async () => { if (current) { onPrepare(v.reason, v.invalidation); return; } if (await save.run(() => onSave('borrador', { reason: v.reason, plan: { goal: v.goal, invalidation: v.invalidation, exitOn, responsible: v.responsible }, ...(alive && fresh ? { newThesis: true } : {}) }), 'Borrador guardado. No se envió nada.')) { try { localStorage.setItem(whoKey(), v.responsible); } catch { /* sin guardado */ } setSaved(true); setFresh(false); } };
  return <form className="dk-review" aria-label="Borrador" onSubmit={e => { e.preventDefault(); if (full && !(current && blocked)) submit(); }}>
    {alive && !current && <Idea alive={alive} fresh={fresh} set={setFresh}/>}
    <label>Tesis<input autoFocus maxLength={600} value={v.reason} onChange={edit('reason')}/></label><label>Objetivo<input maxLength={300} value={v.goal} onChange={edit('goal')}/></label><label>Invalidación<input maxLength={300} placeholder="Qué cierre de SPY la da por equivocada" value={v.invalidation} onChange={edit('invalidation')}/></label>
    <label>Salida<output>{day(exitOn, true)} · vence {day(view.expiration)}</output></label><label>Responsable<input maxLength={80} value={v.responsible} onChange={edit('responsible')}/></label>
    {events.length > 0 && <p>{[['Antes de salir', events.filter(e => e.date <= exitOn)], ['Después', events.filter(e => e.date > exitOn)]].map(([when, list]) => (list as typeof events).length > 0 && <span key={when as string}>{when as string}: {(list as typeof events).map(e => `${e.name} ${day(e.date)}`).join(', ')}. </span>)}</p>}
    {!full && <p>Falta {[['reason', 'la tesis'], ['goal', 'el objetivo'], ['invalidation', 'la invalidación'], ['responsible', 'el responsable']].filter(([k]) => !v[k as keyof typeof v].trim()).map(([, t]) => t).join(', ')}.</p>}
    {current && blocked && <p className="dk-warn">{blocked}</p>}
    <div><Button onClick={back}>Volver</Button><Button type="submit" variant="primary" pending={save.busy || pending} disabled={!full || (current && !!blocked)}>{current ? 'Preparar orden' : 'Guardar borrador'}</Button></div><Result s={save}/></form>;
}
/** El objetivo propuesto: el mismo límite que usa el control de salida. */
export const goalText = (credit: number, tp: number, net: number) => `Cerrar a ${num(Math.abs(tp))} (${num(net, 0, true)} USD netos)`;
