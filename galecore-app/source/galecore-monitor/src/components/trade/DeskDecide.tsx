import React, { useState } from 'react';
import { Button } from '../common/Button';
import type { DecisionKind, DecisionPlan } from '../../api/desk';
import type { StructureView } from '../../api/trade';
import { day, num } from './format';
import { Result, useSave } from './DeskCapital';

export const DIRECTION: Record<string, string> = { put_credit_spread: 'alcista', call_debit_spread: 'alcista', call_credit_spread: 'bajista', put_debit_spread: 'bajista', iron_condor: 'neutral', reverse_iron_condor: 'movimiento' };
const TITLE: Record<Exclude<DecisionKind, 'borrador'>, string> = { esperar: 'Esperar', descartar: 'Descartar la idea', revisar: 'Revisar posición' };
export type Save = (kind: DecisionKind, fields: { reason: string; reviewIf?: string; reviewOn?: string; plan?: DecisionPlan }) => Promise<unknown>;

/** Esperar, descartar o revisar: un motivo y cuándo volver. Queda en el registro y no toca ninguna orden. */
export function DecideForm({ kind, onSave, back }: { kind: Exclude<DecisionKind, 'borrador'>; onSave: Save; back: () => void }) {
  const [reason, setReason] = useState(''), [when, setWhen] = useState(''), [on, setOn] = useState(''), save = useSave(), wait = kind === 'esperar';
  return <form className="dk-review" aria-label={TITLE[kind]} onSubmit={async e => { e.preventDefault(); if (await save.run(() => onSave(kind, { reason, reviewIf: when.trim() || undefined, reviewOn: on || undefined }), 'Guardado.')) back(); }}>
    <label>Motivo<input autoFocus maxLength={600} value={reason} onChange={e => setReason(e.target.value)}/></label>
    {kind !== 'descartar' && <><label>Lo reviso si<input maxLength={300} value={when} onChange={e => setWhen(e.target.value)}/></label><label>O el día<input type="date" value={on} onChange={e => setOn(e.target.value)}/></label></>}
    <div><Button onClick={back}>Volver</Button><Button type="submit" variant="primary" pending={save.busy} disabled={!reason.trim() || (wait && !when.trim() && !on)}>{wait ? 'Guardar espera' : kind === 'descartar' ? 'Descartar' : 'Guardar revisión'}</Button></div><Result s={save}/></form>;
}

const WHO = 'galecore:trade:responsable';
const who = () => { try { return localStorage.getItem(WHO) ?? ''; } catch { return ''; } };
/** El plan completo antes de dejar lista una orden. Guardar el borrador no envía nada y se puede hacer con el mercado cerrado. */
export function DraftForm({ view, exitOn, goal, invalid, initial, blocked, pending, onSave, onPrepare, back }: {
  view: StructureView; exitOn: string; goal: string; invalid: string; initial?: { reason: string; plan: DecisionPlan | null } | null; blocked: string; pending: boolean; onSave: Save; onPrepare: (summary: string, invalid: string) => void; back: () => void;
}) {
  const [v, set] = useState({ reason: initial?.reason ?? '', goal: initial?.plan?.goal ?? goal, invalidation: initial?.plan?.invalidation ?? invalid, responsible: initial?.plan?.responsible ?? who() }), [saved, setSaved] = useState(!!initial), save = useSave();
  const edit = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => { set({ ...v, [k]: e.target.value }); setSaved(false); }, full = Object.values(v).every(x => x.trim());
  // Cambiar la fecha de salida cambia el plan: hay que guardarlo de nuevo.
  const current = saved && (!initial?.plan || initial.plan.exitOn === exitOn || save.done !== '');
  const submit = async () => { if (current) { onPrepare(v.reason, v.invalidation); return; } if (await save.run(() => onSave('borrador', { reason: v.reason, plan: { goal: v.goal, invalidation: v.invalidation, exitOn, responsible: v.responsible } }), 'Borrador guardado. No se envió nada.')) { try { localStorage.setItem(WHO, v.responsible); } catch { /* sin guardado */ } setSaved(true); } };
  return <form className="dk-review" aria-label="Borrador" onSubmit={e => { e.preventDefault(); if (full && !(current && blocked)) submit(); }}>
    <label>Tesis<input autoFocus maxLength={600} value={v.reason} onChange={edit('reason')}/></label><label>Objetivo<input maxLength={300} value={v.goal} onChange={edit('goal')}/></label><label>Invalidación<input maxLength={300} value={v.invalidation} onChange={edit('invalidation')}/></label>
    <label>Salida<output>{day(exitOn, true)} · vence {day(view.expiration)}</output></label><label>Responsable<input maxLength={80} value={v.responsible} onChange={edit('responsible')}/></label>
    {current && blocked && <p className="dk-warn">{blocked}</p>}
    <div><Button onClick={back}>Volver</Button><Button type="submit" variant="primary" pending={save.busy || pending} disabled={!full || (current && !!blocked)}>{current ? 'Preparar orden' : 'Guardar borrador'}</Button></div><Result s={save}/></form>;
}
/** El objetivo propuesto: el mismo límite que usa el control de salida. */
export const goalText = (credit: number, tp: number, net: number) => `Cerrar a ${num(Math.abs(tp))} (${num(net, 0, true)} USD netos)`;
