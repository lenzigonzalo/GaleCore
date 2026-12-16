import React, { useState } from 'react';
import { AlertTriangle, Bot, Code2, ChevronDown, ChevronRight, Lightbulb, MessageSquare } from 'lucide-react';
import { removeWatch, Watch } from '../../api/watches';
import { clock, costText, requestAgent, Vigil } from '../../api/vigilando';
import { fmtAr } from '../chart/chartMarks';
import './LabVigil.css';

/**
 * Ficha de una vigilancia (WS-0107 tramo 3): el contrato, si se dio, el historial por día y los botones.
 * Sólo muestra lo que publica el back (contrato-vigilando.md); no calcula nada. Falla del sistema (rojo) ≠ «no se cumplió» (neutro).
 */

const STATUS: Record<string, string> = { active: 'Activa', met: 'Se cumplió', cancelled: 'Cancelada', expired: 'Venció', paused: 'Pausada', pending: 'Creándose' };
const ROLE: Record<string, string> = { entry: 'Entrada', invalidation: 'Invalidación' };
const day = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const price = (n: number | null | undefined) => (n == null ? '—' : fmtAr(n));

export interface VigilLinks {
  /** La estrategia de la vigilancia, si hay una pestaña para abrirla. */
  strategy?: { id: string; name: string };
  /** El chat de origen, si existe en el proyecto. */
  chat?: { id: string; title: string };
  onOpenStrategy: (id: string) => void;
  onOpenChat: (id: string) => void;
  /** «Editar en el chat»: abre el chat de origen o uno nuevo con «Sobre: <label>». */
  onEdit: (v: Vigil) => void;
}

/** La primera oración de la tarea del agente: la completa está en Agentes. */
const firstSentence = (text: string) => (text.trim().match(/^[^.!?]*[.!?]?/)?.[0] ?? '').trim();

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return <div className="vf-row"><dt>{k}</dt><dd>{children}</dd></div>;
}

function RuleDays({ rule }: { rule: Watch }) {
  const days = rule.days ?? [];
  if (!days.length) return <p className="vf-none">Sin pasadas todavía.</p>;
  return <ul className="vf-days">{days.map(d => <li key={d.day}>
    <b>{day(d.day)}</b>
    <span>{d.passes} {d.passes === 1 ? 'pasada' : 'pasadas'}</span>
    <span>{d.met ? 'Se cumplió' : 'No se cumplió'}</span>
    {d.nearest && <span>Lo más cerca {price(d.nearest.value)}</span>}
    {d.failed > 0 && <span className="vf-bad">{d.failed} {d.failed === 1 ? 'falla' : 'fallas'}</span>}
  </li>)}</ul>;
}

function AgentRuns({ v }: { v: Vigil }) {
  if (!v.runs.length) return <p className="vf-none">Todavía no corrió.</p>;
  return <ul className="vf-days">{v.runs.slice(0, 20).map(r => {
    const at = r.finished_at ?? r.requested_at ?? r.created_at, bad = r.status === 'error' || r.status === 'no_report';
    return <li key={r.id}>
      <b>{clock(at)}</b>
      <span className={bad ? 'vf-bad' : ''}>{r.status === 'ok' ? 'Corrió' : r.status === 'error' ? 'Falló' : r.status === 'no_report' ? 'No reportó' : r.status === 'skipped' ? 'No le tocaba' : 'Pedida'}</span>
      {r.cost_usd != null && <span>{costText(r.cost_usd)}</span>}
      {r.summary && <span className="vf-sum">{r.summary.trim().split('\n')[0]}</span>}
    </li>;
  })}</ul>;
}

function Given({ v }: { v: Vigil }) {
  const w = v.rule;
  if (!w) {
    const last = v.runs.find(r => r.status === 'ok' && r.summary);
    return <p>{last?.summary?.trim().split('\n')[0] || (v.lastAt ? 'Corrió sin novedades.' : 'Todavía no corrió.')}</p>;
  }
  return <dl className="vf-list">
    <Row k="Se dio">{w.met_at ? <>Sí · {price(w.met_at.value)} · {clock(w.met_at.at)}</> : v.lastAt ? 'No' : 'Sin pasadas todavía'}</Row>
    {w.nearest && <Row k="Lo más cerca">{price(w.nearest.value)}{w.nearest.distance_pct != null ? ` · a ${fmtAr(w.nearest.distance_pct)} %` : ''} · {clock(w.nearest.at)}</Row>}
    {w.failures && <Row k="Fallas"><span className="vf-bad">{w.failures.count} · última {clock(w.failures.last_at)}{w.failures.last_reason ? ` · ${w.failures.last_reason}` : ''}</span></Row>}
    {!!w.gaps?.length && <Row k="Sin lectura"><span className="vf-bad">{w.gaps.map(day).join(', ')}</span></Row>}
  </dl>;
}

/** Ficha de una vigilancia. `id` es el de la regla o `agent:<key>`. */
export function LabVigil({ id, vig: { items, reload }, links }: { id: string; vig: { items: Vigil[]; reload: () => void }; links: (v: Vigil) => VigilLinks }) {
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [open, setOpen] = useState(false);
  const v = items.find(i => i.id === id);
  if (!v) return <p className="wt-note" role="status">{items.length ? 'Esta vigilancia ya no está.' : 'Leyendo…'}</p>;
  const l = links(v), w = v.rule, a = v.agent;
  const act = async (name: string, run: () => Promise<void>, done: string) => {
    setBusy(name); setNotice(null);
    try { await run(); setNotice({ text: done }); reload(); } catch (e) { setNotice({ text: e instanceof Error && e.message ? e.message : 'No se pudo.', error: true }); } finally { setBusy(''); }
  };
  const Icon = v.model ? Bot : Code2;
  const paused = a?.status === 'paused';
  return <article className="vf" aria-label={`Vigilando ${v.name}`}>
    <header>
      <h2><Icon size={18} aria-hidden="true" />{v.name}</h2>
      <span className={'vf-state' + (v.health === 'failed' ? ' bad' : '')}>{v.health === 'failed' && <AlertTriangle size={13} aria-hidden="true" />}{STATUS[v.status] ?? v.status}</span>
    </header>

    <section aria-label="Contrato">
      <h3>Contrato</h3>
      <dl className="vf-list">
        <Row k="Qué mira">{a ? firstSentence(a.objective) || a.name : v.what}</Row>
        <Row k="Cómo">{v.model ? `Agente con modelo · ${v.costUsd != null ? `${costText(v.costUsd)} en sus corridas` : 'cada corrida cuesta'}` : 'Regla en código · gratis'}</Row>
        <Row k="Cada cuánto">{w ? `Cada ${v.cadence} en rueda` : v.cadence || '—'}</Row>
        {w && <Row k="Desde">{clock(w.created_at)}</Row>}
        {w && <Row k="Hasta">{w.until ? clock(w.until) : 'Sin fecha'}</Row>}
        {(l.strategy || v.rule?.strategy || a?.purpose) && <Row k="Para qué">
          {l.strategy ? <button type="button" className="vf-link" onClick={() => l.onOpenStrategy(l.strategy!.id)}><Lightbulb size={13} aria-hidden="true" />{l.strategy.name}</button> : (v.rule?.strategy_name || v.rule?.strategy || a?.purpose?.name)}
          {w?.role ? ` · ${ROLE[w.role]}` : ''}
        </Row>}
        {(l.chat || w?.from_chat || a?.from_chat) && <Row k="Chat de origen">
          {l.chat ? <button type="button" className="vf-link" onClick={() => l.onOpenChat(l.chat!.id)}><MessageSquare size={13} aria-hidden="true" />{l.chat.title}</button> : 'Ya no está'}
        </Row>}
      </dl>
    </section>

    <section aria-label="¿Se dio?">
      <h3>¿Se dio?</h3>
      <Given v={v} />
    </section>

    <section aria-label="Historial">
      <button type="button" className="vf-fold" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}{a ? 'Corridas' : 'Por día'}
      </button>
      {open && (w ? <RuleDays rule={w} /> : <AgentRuns v={v} />)}
    </section>

    {notice && <p className={notice.error ? 'vf-bad' : 'vf-ok'} role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
    <footer>
      {w && v.status === 'active' && <button type="button" className="wt-act" disabled={!!busy} onClick={() => act('stop', () => removeWatch(w.id), 'Listo: se deja de vigilar en la próxima pasada.')}>Dejar de vigilar</button>}
      {a && <>
        <button type="button" className="wt-act" disabled={!!busy} onClick={() => act('pause', () => requestAgent(a.key, { status: paused ? 'active' : 'paused' }), paused ? 'Reanudado.' : 'Pausado.')}>{paused ? 'Reanudar' : 'Pausar'}</button>
        <button type="button" className="wt-act" disabled={!!busy || paused} onClick={() => act('run', () => requestAgent(a.key, { run: true }), 'Ejecución pedida: arranca en uno o dos minutos.')}>Correr ahora</button>
      </>}
      <button type="button" className="wt-act" onClick={() => l.onEdit(v)}>Editar en el chat</button>
    </footer>
  </article>;
}
