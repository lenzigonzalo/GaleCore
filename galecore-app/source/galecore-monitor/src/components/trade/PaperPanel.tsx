import React, { useEffect, useState } from 'react';
import { Button } from '../common/Button';
import { FigureStrip } from '../common/FigureStrip';
import { Status } from '../common/Status';
import { Switch } from '../common/Switch';
import type { Paper, PaperEvent, PaperPosition, PaperTicket, StructureBody, StructureView } from '../../api/trade';
import { XYChart } from './charts';
import { StructureResult } from './OptionsPanel';
import { clock, day, EXIT, legText, num, structureName, tone, usd } from './format';

const STEPS = ['Datos', 'Idea', 'Estructura', 'Riesgo', 'Orden', 'Ejecución'];
const OUTCOME: Record<PaperEvent['outcome'], ['ok' | 'info' | 'warning' | 'error', string]> = { ok: ['ok', 'Hecho'], no: ['info', 'No opera'], stop: ['warning', 'Frenado'], error: ['error', 'Error'] };

function Checks({ checks }: { checks: { name: string; ok: boolean; detail: string }[] }) {
  return <ul className="tr-checks">{checks.map(c => <li key={c.name}><Status tone={c.ok ? 'ok' : 'warning'}>{c.name}</Status><span>{c.detail}</span></li>)}</ul>;
}

function Ticket({ t, broker, spot, busy, onConfirm, onDiscard }: { t: PaperTicket; broker: string; spot: number | null; busy: string; onConfirm: () => void; onDiscard: () => void }) {
  const [left, setLeft] = useState(() => Date.parse(t.expiresAt) - Date.now());
  useEffect(() => { const i = setInterval(() => setLeft(Date.parse(t.expiresAt) - Date.now()), 1000); return () => clearInterval(i); }, [t.expiresAt]);
  const expired = left <= 0, s = t.structure;
  return <section className="tr-ticket" aria-label="Orden preparada"><h2>{t.kind === 'open' ? 'Orden preparada' : 'Cierre preparado'}: {structureName(s.structure)}, {day(s.expiration, true)}</h2>
    {t.kind === 'open' ? <StructureResult view={s} spot={spot} height={180}/> : <><p className="tr-legs">{s.legs.map(l => <span key={l.type + l.strike}>{legText(l)}</span>)}</p><p>{s.credit >= 0 ? 'Cobra' : 'Paga'} {usd(Math.abs(s.credit) * 100)} por cerrar. {EXIT[t.reason ?? ''] ?? ''}.</p></>}
    <p>{t.thesis.summary} <span className="tr-muted">Se da por equivocada si: {t.thesis.invalidIf}</span></p>
    {t.checks.length > 0 && <Checks checks={t.checks}/>}
    <div className="tr-row"><Button variant="primary" pending={busy === 'confirm'} disabled={!!busy || expired || !t.allowed} onClick={onConfirm}>Enviar 1 contrato a {broker}</Button><Button disabled={!!busy} onClick={onDiscard}>Descartar</Button>
      <span className="tr-muted">{expired ? 'Venció: preparala de nuevo con precios actuales.' : !t.allowed ? 'Un control no pasa: no se puede enviar.' : `Vale ${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}. Al enviar se vuelven a controlar precio y riesgo.`}</span></div></section>;
}

function Open({ p, busy, canClose, onClose }: { p: PaperPosition; busy: string; canClose: boolean; onClose: () => void }) {
  const [sure, setSure] = useState(false), x = p.position, pnl = x.unrealizedPnl;
  return <section className="tr-open" aria-label="Posición abierta"><div className="tr-row spread"><h2>{structureName(x.structure)}</h2><span className="tr-muted">{p.thesis.author === 'trader' ? 'Tuya' : `Propuesta de ${p.thesis.author}`} · abierta {day(x.entryAt.slice(0, 10))}, {clock(x.entryAt)} ARG</span></div>
    <p className="tr-legs">{x.legs.map(l => <span key={l.type + l.strike}>{legText(l)}</span>)}<span>{day(x.legs[0]?.expiration)}</span></p>
    <FigureStrip label="Posición" figures={[{ label: 'Si cerrara ahora', main: true, value: pnl == null ? undefined : usd(pnl, 0, true), missing: x.valuationProblems?.[0] ?? 'Todavía no se valuó' }, { label: x.entryCredit >= 0 ? 'Cobró' : 'Pagó', value: usd(Math.abs(x.entryCredit) * 100) }, { label: 'Puede perder', value: usd(x.maxRisk) }, { label: 'Días restantes', value: String(x.currentDte ?? x.entryDte) }, { label: 'Valuada', value: x.lastValuedAt ? `${clock(x.lastValuedAt)} ARG` : undefined, missing: 'Todavía no se valuó' }]}/>
    {p.marks.length > 1 && <XYChart label="Resultado de la posición" height={170} zero xFormat={i => p.marks[Math.round(i)] ? `${day(p.marks[Math.round(i)].at.slice(0, 10))} ${clock(p.marks[Math.round(i)].at)}` : ''} yFormat={y => num(y, 0)} series={[{ name: 'Resultado si cerrara, USD', color: 'var(--series-1)', points: p.marks.map((m, i) => ({ x: i, y: m.pnl })) }]}/>}
    <Thesis p={p}/>
    <div className="tr-row">{sure ? <><Button variant="primary" pending={busy === 'close'} disabled={!!busy} onClick={onClose}>Confirmar cierre</Button><Button disabled={!!busy} onClick={() => setSure(false)}>Seguir abierta</Button></> : <Button disabled={!!busy || !canClose} title={canClose ? undefined : 'El mercado está cerrado o hay una orden en curso'} onClick={() => setSure(true)}>Cerrar posición</Button>}</div></section>;
}

function Thesis({ p }: { p: PaperPosition }) {
  return <dl className="tr-thesis"><dt>Idea</dt><dd>{p.thesis.summary}</dd>{p.thesis.for.length > 0 && <><dt>A favor</dt><dd>{p.thesis.for.join(' ')}</dd></>}{p.thesis.against.length > 0 && <><dt>En contra</dt><dd>{p.thesis.against.join(' ')}</dd></>}<dt>Equivocada si</dt><dd>{p.thesis.invalidIf}</dd></dl>;
}

function Closed({ p, busy, onLesson }: { p: PaperPosition; busy: string; onLesson: (text: string) => void }) {
  const [text, setText] = useState(p.lesson ?? ''), x = p.position;
  return <details className="tr-closed"><summary><span>{x.exitAt ? day(x.exitAt.slice(0, 10)) : '—'}</span><span>{structureName(x.structure)}</span><span className="tr-muted">{EXIT[x.exitReason ?? ''] ?? x.exitReason}</span><b className={tone(x.realizedPnl)}>{usd(x.realizedPnl, 0, true)}</b></summary>
    <p className="tr-legs">{x.legs.map(l => <span key={l.type + l.strike}>{legText(l)}</span>)}</p><Thesis p={p}/>
    <label className="tr-field block">Qué aprendí<textarea rows={2} maxLength={1000} value={text} onChange={e => setText(e.target.value)}/></label><Button compact pending={busy === 'lesson'} disabled={!!busy || !text.trim() || text === p.lesson} onClick={() => onLesson(text)}>Guardar aprendizaje</Button></details>;
}

/** Órdenes, posición y bitácora en paper. El ciclo simulado opera solo; hacia IBKR ninguna orden sale sin confirmación. */
export function PaperPanel({ paper, spot, busy, error, onSwitch, onBroker, onRun, onConfirm, onDiscard, onClose, onLesson }: {
  paper: Paper; spot: number | null; busy: string; error: string; onSwitch: (on: boolean) => void; onBroker: (id: string) => void; onRun: () => void; onConfirm: (id: string) => void; onDiscard: () => void; onClose: () => void; onLesson: (id: string, text: string) => void;
}) {
  const { book, events, brokers } = paper, broker = brokers.find(b => b.id === book.broker), open = paper.phase === 'abierto', locked = !!(book.open || book.pending || book.ticket);
  // La última evaluación de entrada: los pasos que comparten corrida con el «Datos» más nuevo.
  const last = events.find(e => e.step === 'Datos'), run = last ? events.filter(e => e.runId === last.runId) : [];
  const steps = STEPS.flatMap(s => run.find(x => x.step === s && x.outcome !== 'ok') ?? run.find(x => x.step === s) ?? []), verdict = steps[steps.length - 1];
  return <div className="tr-paper">
    <div className="tr-paper-main">
      <section className="tr-control"><Switch label="Ciclo automático" checked={book.enabled} pending={busy === 'switch'} onChange={onSwitch}/>
        <label className="tr-field">Destino<select value={book.broker} disabled={locked || !!busy} title={locked ? 'Se cambia cuando no haya posición ni orden viva' : undefined} onChange={e => onBroker(e.target.value)}>{brokers.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
        {broker && <Status tone={broker.ready ? 'ok' : 'warning'}>{broker.detail}</Status>}
        <Button compact pending={busy === 'run'} disabled={!!busy || !book.enabled || !open} title={!book.enabled ? 'Encendé el ciclo' : !open ? 'El mercado está cerrado' : undefined} onClick={onRun}>Evaluar ahora</Button>
        <span className="tr-muted">{!book.enabled ? 'Apagado: no abre nada nuevo.' : paper.nextRun ? `Próxima evaluación: ${paper.nextRun} de Nueva York.` : 'Sin más evaluaciones hoy.'}</span></section>
      {error && <p className="tr-note warn" role="alert">{error}</p>}
      {book.pending && <p className="tr-note warn">Orden {book.pending.kind === 'open' ? 'de apertura' : 'de cierre'} {book.pending.state === 'working' ? 'viva, esperando ejecución' : 'sin confirmar: no se manda otra hasta saber qué pasó'}. Referencia {book.pending.ref}.</p>}
      {book.ticket && <Ticket key={book.ticket.id} t={book.ticket} broker={broker?.name ?? ''} spot={spot} busy={busy} onConfirm={() => onConfirm(book.ticket!.id)} onDiscard={onDiscard}/>}
      {book.open ? <Open p={book.open} busy={busy} canClose={open && !book.pending} onClose={onClose}/> : !book.ticket && <p>Sin posición abierta. Armá una en Mercado, Opciones, o dejá que el ciclo la busque.</p>}
      <section><h2>Última evaluación</h2>{!verdict ? <p className="tr-muted">Todavía no evaluó ninguna entrada.</p> : <><p className="tr-verdict"><Status tone={OUTCOME[verdict.outcome][0]}>{verdict.title}</Status><span className="tr-muted">{clock(verdict.at)} ARG</span></p>{verdict.detail && <p>{verdict.detail}</p>}
        <details><summary>Paso a paso</summary><ol className="tr-steps">{steps.map(e => <li key={e.step}><b>{e.step}</b> {e.title}{e.detail && <span className="tr-muted"> {e.detail}</span>}</li>)}</ol></details></>}</section>
      <section><h2>Operaciones cerradas</h2>{book.closed.length === 0 ? <p className="tr-muted">Todavía no se cerró ninguna.</p> : <><FigureStrip label="Resultados" figures={[{ label: 'Resultado acumulado', main: true, value: usd(paper.realized, 0, true) }, { label: 'Cerradas', value: String(book.closed.length) }, { label: 'Ganadoras', value: String(book.closed.filter(c => (c.position.realizedPnl ?? 0) > 0).length) }]}/>
        {[...book.closed].reverse().map(c => <Closed key={c.position.positionId} p={c} busy={busy} onLesson={t => onLesson(c.position.positionId, t)}/>)}</>}</section>
    </div>
    <aside className="tr-side"><section><h2>Límites</h2><ul className="tr-list"><li>Pérdida máxima por operación: {usd(paper.limits.maxLossUsd)}, costos incluidos.</li><li>{paper.limits.maxOpen} posición a la vez, {paper.limits.entriesPerDay} entrada por día.</li><li>Freno: {usd(paper.limits.monthlyLossUsd)} perdidos en 30 días.</li><li>Sale con {paper.limits.takeProfitPct} % de la ganancia, con la pérdida límite o a {paper.limits.exitDte} días del vencimiento.</li></ul></section>
      <section><h2>Bitácora</h2>{events.length === 0 ? <p className="tr-muted">Sin registros.</p> : <ol className="tr-log">{events.map((e, i) => <li key={i}><time>{day(e.at.slice(0, 10))} {clock(e.at)}</time><Status tone={OUTCOME[e.outcome][0]}>{e.title}</Status>{(e.detail || e.checks) && <details><summary>{e.step}</summary>{e.detail && <p>{e.detail}</p>}{e.checks && <Checks checks={e.checks}/>}</details>}</li>)}</ol>}</section></aside>
  </div>;
}

/** Lo que sigue a armar una estructura con el mercado de hoy: escribir el plan y dejar la orden preparada. */
export function PaperPrepare({ view, busy, phase, error, onPrepare }: { view: StructureView; body: StructureBody; busy: string; phase: string; error: string; onPrepare: (summary: string, invalidIf: string) => void }) {
  const [summary, setSummary] = useState(''), [invalid, setInvalid] = useState('');
  const missing = phase !== 'abierto' ? 'El mercado está cerrado: podés armarla, pero no preparar la orden.' : !summary.trim() || !invalid.trim() ? 'Escribí la idea y qué la daría por equivocada.' : '';
  return <div className="tr-action"><label className="tr-field block">Idea<textarea rows={2} maxLength={600} value={summary} onChange={e => setSummary(e.target.value)} placeholder="Qué esperás que pase y por qué se paga mal"/></label>
    <label className="tr-field block">La doy por equivocada si<input maxLength={300} value={invalid} onChange={e => setInvalid(e.target.value)} placeholder="Por ejemplo: SPY cierra bajo 716"/></label>
    <div className="tr-row"><Button variant="primary" pending={busy === 'prepare'} disabled={!!busy || !!missing} onClick={() => onPrepare(summary, invalid)}>Preparar orden</Button><span className="tr-muted">{missing || `No se envía hasta que la confirmes. Puede perder ${usd(view.maxLoss + view.costs)}.`}</span></div>
    {error && <p className="tr-note warn" role="alert">{error}</p>}</div>;
}
