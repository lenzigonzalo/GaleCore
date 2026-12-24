import React, { useState } from 'react';
import { Recovery, RepairProps } from './PaperRecovery';
import './Paper.css';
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

function Ticket({ t, paper, broker, spot, busy, onConfirm, onDiscard }: { t: PaperTicket; paper: Paper; broker: string; spot: number | null; busy: string; onConfirm: () => void; onDiscard: () => void }) {
  const s = t.structure, status = paper.ticketState;
  const permission = t.kind === 'open' ? paper.capabilities?.open : paper.capabilities?.close;
  const reason = paper.book.pending ? 'Hay una orden en curso.' : t.broker !== paper.book.broker ? 'El destino cambió.' : status?.blocked ||
    (!status?.canConfirm || status.expired ? 'Sin autorización para confirmar.' : permission?.can === false ? permission.why || 'Operación bloqueada' : '');
  return <section className="tr-ticket" aria-label="Orden preparada"><h2>{t.kind === 'open' ? 'Orden preparada' : 'Cierre preparado'}: {structureName(s.structure)}, {day(s.expiration, true)}</h2>
    {t.kind === 'open' ? <StructureResult view={s} spot={spot} height={180}/> : <><p className="tr-legs">{s.legs.map(l => <span key={l.type + l.strike}>{legText(l)}</span>)}</p><p>{s.credit >= 0 ? 'Cobra' : 'Paga'} {usd(Math.abs(s.credit) * 100)} por cerrar. {EXIT[t.reason ?? ''] ?? ''}.</p></>}
    <p>{t.thesis.summary} <span className="tr-muted">Se da por equivocada si: {t.thesis.invalidIf}</span></p>
    {t.checks.length > 0 && <details open={!status?.canConfirm}><summary>Controles · {t.checks.filter(c => c.ok).length} de {t.checks.length} aprobados</summary><Checks checks={t.checks}/></details>}
    <div className="pp-limit"><strong>Límite · {s.credit >= 0 ? 'crédito' : 'débito'} {num(Math.abs(s.credit))} USD/acción</strong>
      <span>{status?.expired ? 'Vencida' : 'Vence ' + clock(t.expiresAt) + ' ARG'}</span>
      <Button variant="primary" pending={busy === 'confirm'} disabled={!!busy || !!reason} onClick={onConfirm}>
        {t.broker === 'simulado' ? 'Simular 1 contrato' : 'Enviar 1 contrato a ' + broker}</Button>
      <Button disabled={!!busy} onClick={onDiscard}>Descartar</Button>
    </div>{reason && <p className="tr-note warn">{reason}</p>}</section>;
}

/** Eje de precios observados, sin interpolar el payoff ni proyectar cotizaciones. */
function StrikeAxis({ p }: { p: PaperPosition }) {
  const legs = p.position.legs, mark = p.marks[p.marks.length - 1];
  const strikes = Array.from(new Set(legs.map(l => l.strike))).sort((a,b) => a-b);
  if (!mark || mark.spot == null || strikes.length < 2) return null;
  const low = Math.min(mark.spot,...strikes), high = Math.max(mark.spot,...strikes);
  const left = (price: number) => (7 + 86 * (price-low)/(high-low)) + '%';
  return <div className="pp-axis" aria-label="SPY y strikes a la última marca">
    <div className="pp-line"/>
    {strikes.map((n,i) => <span key={n} style={{left:left(n)}} className={i % 2 ? 'lower' : ''}>{num(n,Number.isInteger(n) ? 0 : 2)}</span>)}
    <b style={{left:left(mark.spot)}}>SPY {num(mark.spot)}</b>
  </div>;
}

function Open({ p, busy, paper, onClose }: { p: PaperPosition; busy: string; paper: Paper; onClose: () => void }) {
  const [sure, setSure] = useState(false), x = p.position, pnl = x.unrealizedPnl;
  const info = paper.openState, local = paper.book.broker === 'simulado';
  const reason = info?.closeBlocked || paper.capabilities?.close.why ||
    (!info?.canClose || paper.capabilities?.close.can === false || paper.book.pending || paper.book.ticket || p.settlement?.state === 'pendiente_de_verificacion' ? 'Cierre no habilitado' : '');
  return <section className="tr-open" data-sign={tone(pnl).trim()} aria-label="Posición abierta"><div className="tr-row spread"><h2>{structureName(x.structure)}</h2><span className="tr-muted">{p.thesis.author === 'trader' ? 'Tuya' : `Propuesta de ${p.thesis.author}`} · abierta {day(x.entryAt.slice(0, 10))}, {clock(x.entryAt)} ARG</span></div>
    {p.alerts?.map(a => <p role="alert" key={a.id} className={a.severity === 'alta' ? 'neg' : 'tr-note warn'}>{a.text}</p>)}
    <FigureStrip label="Exposición" figures={[
      { label: info?.valuationStale ? 'P&L desactualizado' : 'P&L sin realizar', main: true, value: pnl == null ? undefined : usd(pnl, 2, true) },
      { label: 'Pérdida máx. con costos', value: usd(info?.riskUsd, 2) },
      { label: p.estimatedEntry ? 'Entrada estimada' : x.entryCredit >= 0 ? 'Crédito inicial' : 'Débito inicial', value: usd(Math.abs(x.entryCredit) * 100, 2) },
      { label: 'Spread · USD/acción', value: num(x.lastSpreadValue) },
      { label: 'Vencimiento', value: day(x.legs[0]?.expiration,true) }, { label: 'DTE', value: num(x.currentDte,0) },
    ]}/>
    <div className="pp-marks"><Status tone={!info || info.valuationStale || pnl == null ? 'warning' : 'info'}>{info?.priceSource || 'Fuente sin informar'}</Status>
      <span>{x.lastValuedAt ? clock(x.lastValuedAt) + ' ARG' : 'Sin hora'} · {info?.valuedAgeSeconds == null ? 'Edad desconocida' : info.valuedAgeSeconds + ' s al actualizar'}</span>
      {x.valuationProblems?.join(' ')}</div>
    <StrikeAxis p={p}/>
    <div className="pp-legs">{x.legs.map(l => <div key={l.type+l.strike}><span>{l.side === 'SELL' ? 'Venta' : 'Compra'}</span><b>{l.type[0] === 'P' ? 'PUT' : 'CALL'} {num(l.strike,Number.isInteger(l.strike) ? 0 : 2)}</b></div>)}</div>
    {p.marks.length > 1 && <XYChart label="Resultado de la posición" height={170} zero xFormat={i => p.marks[Math.round(i)] ? `${day(p.marks[Math.round(i)].at.slice(0, 10))} ${clock(p.marks[Math.round(i)].at)}` : ''} yFormat={y => num(y, 0)} series={[{ name: 'Resultado si cerrara, USD', color: 'var(--series-1)', points: p.marks.map((m, i) => ({ x: i, y: m.pnl })) }]}/>}
    <div className="tr-row">{sure && !reason ? <>
      <Button variant="primary" pending={busy === 'close'} disabled={!!busy} onClick={onClose}>{local ? 'Confirmar cierre local' : 'Preparar cierre en IBKR Paper'}</Button>
      <Button disabled={!!busy} onClick={() => setSure(false)}>Volver</Button></> :
      <Button disabled={!!busy || !!reason} onClick={() => setSure(true)}>{local ? 'Cerrar posición' : 'Preparar cierre'}</Button>}
      {reason && <span className="tr-note warn">{reason}</span>}</div>
    <details><summary>Plan y condiciones de salida</summary><Thesis p={p}/></details></section>;
}

function Thesis({ p }: { p: PaperPosition }) {
  return <dl className="tr-thesis"><dt>Idea</dt><dd>{p.thesis.summary}</dd>{p.thesis.for.length > 0 && <><dt>A favor</dt><dd>{p.thesis.for.join(' ')}</dd></>}{p.thesis.against.length > 0 && <><dt>En contra</dt><dd>{p.thesis.against.join(' ')}</dd></>}<dt>Equivocada si</dt><dd>{p.thesis.invalidIf}</dd></dl>;
}

function Closed({ p, busy, onLesson }: { p: PaperPosition; busy: string; onLesson: (text: string) => void }) {
  const [text, setText] = useState(p.lesson ?? ''), x = p.position;
  return <details className="tr-closed"><summary><span>{x.exitAt ? day(x.exitAt.slice(0, 10)) : '—'}</span><span>{structureName(x.structure)}</span><span className="tr-muted">{EXIT[x.exitReason ?? ''] ?? x.exitReason}</span><b className={tone(x.realizedPnl)}>{x.realizedPnl == null ? 'Sin resultado' : usd(x.realizedPnl, 2, true)}</b></summary>
    <p>{p.broker === 'simulado' ? 'Simulación local' : 'IBKR Paper'} · {p.resultNote || p.settlement?.evidence || p.orderRef}</p>
    <p className="tr-legs">{x.legs.map(l => <span key={l.type + l.strike}>{legText(l)}</span>)}</p><Thesis p={p}/>
    <label className="tr-field block">Qué aprendí<textarea rows={2} maxLength={1000} value={text} onChange={e => setText(e.target.value)}/></label><Button compact pending={busy === 'lesson'} disabled={!!busy || !text.trim() || text === p.lesson} onClick={() => onLesson(text)}>Guardar aprendizaje</Button></details>;
}

const ACCOUNT: Record<string, string> = {
  igual: 'Cuenta conciliada', distinta: 'Posición diferente', cerrada_afuera: 'Cerrada en TWS',
  en_curso: 'Orden en curso', sin_confirmar: 'Cuenta sin confirmar', no_aplica: 'No corresponde',
  acciones: 'Acciones de SPY', orden_ajena: 'Orden externa', vencida: 'Vencida en IBKR',
};
const CAPABILITIES = { monitor: 'Supervisar', value: 'Valuar', open: 'Abrir', close: 'Cerrar', cancel: 'Cancelar' } as const;

export function PaperPanel({ synced, refresh, syncError, repair, paper, spot, busy, error, onSwitch, onBroker, onRun, onConfirm, onDiscard, onClose, onLesson }: {
  synced: string; refresh: () => void; syncError: string; repair: RepairProps['repair']; paper: Paper; spot: number | null; busy: string; error: string; onSwitch: (on: boolean) => void; onBroker: (id: string) => void; onRun: () => void; onConfirm: (id: string) => void; onDiscard: () => void; onClose: () => void; onLesson: (id: string, text: string) => void;
}) {
  const { book, events, brokers } = paper, broker = brokers.find(b => b.id === book.broker), open = paper.phase === 'abierto', locked = !!(book.blocked || book.open || book.pending || book.ticket);
  // La última evaluación de entrada: los pasos que comparten corrida con el «Datos» más nuevo.
  const last = events.find(e => e.step === 'Datos'), run = last ? events.filter(e => e.runId === last.runId) : [];
  const steps = STEPS.flatMap(s => run.find(x => x.step === s && x.outcome !== 'ok') ?? run.find(x => x.step === s) ?? []), verdict = steps[steps.length - 1];
  const local = book.broker === 'simulado', { account, capabilities, limits } = paper;
  const conflict = book.open && book.open.broker !== book.broker
    ? 'Destino de la posición (' + book.open.broker + ') distinto del libro (' + book.broker + '). Revisá el origen antes de operar.' : '';
  const frozen = syncError || paper.readOnly || conflict;
  const results = paper.results;
  const guard = frozen ? 'readonly' : busy;
  const priced = book.closed.filter(c => c.position.realizedPnl != null);
  const missing = paper.unpricedCloses ?? book.closed.length - priced.length;
  const name = local ? 'Simulación local' : broker?.name || book.broker;
  return <div className={'tr-paper pp-desk ' + (local ? 'pp-local' : 'pp-ibkr')}>
    <header className="pp-head">
      <div><h2>{name}</h2><span>{local ? 'Sin envío al broker' : 'Cuenta de prueba · TWS'}</span></div>
      <div><Status tone={syncError ? 'warning' : broker?.ready ? 'ok' : 'error'}>
        {syncError ? 'Estado sin actualizar' : local ? (broker?.ready ? 'Simulador disponible' : 'Simulador detenido') : broker?.link || (broker?.ready ? 'Conectado' : 'Desconectado')}
      </Status><span>{broker?.detail}{broker?.lastTryAt && ' · Intento ' + clock(broker.lastTryAt) + ' ARG'}</span></div>
      <div>{local ? <><b>Libro local</b><span>Sin conciliación con IBKR</span></> : <>
        <Status tone={syncError || conflict || !account?.ok ? 'warning' : 'ok'}>{conflict ? 'Conflicto de origen' : ACCOUNT[account?.state || ''] || 'Sin verificar'} · {clock(account?.at)} ARG</Status>
        <span>{account?.detail}</span></>}</div>
      <div><b>{synced && 'Lectura · ' + clock(synced) + ' ARG'}</b><Button compact disabled={!!busy} onClick={refresh}>Actualizar</Button></div>
    </header>
    <div className="tr-paper-main">
      {(frozen || error) && <div className="pp-alert" role="alert">{frozen && <p>{syncError ? 'Sin sincronización · ' : 'Solo lectura · '}{frozen}</p>}{error && <p>{error}</p>}</div>}
      <Recovery paper={paper} repair={repair} error={error} disabled={!!frozen} busy={busy}/>
      {paper.entryBlocked && !book.open && (book.pending || book.ticket) && <p className="pp-alert">{paper.entryBlocked}</p>}
      {book.ticket && <Ticket key={book.ticket.id} t={book.ticket} paper={paper} broker={name} spot={spot} busy={guard} onConfirm={() => onConfirm(book.ticket!.id)} onDiscard={onDiscard}/>}
      {book.open && <Open key={book.open.position.positionId} paper={paper} p={book.open} busy={guard} onClose={onClose}/>}
      {!book.open && !book.pending && !book.ticket && <section className="pp-flat">
        <h2>SPY · Sin posición abierta</h2>
        <FigureStrip label="Libro" figures={[
          { label: 'Posiciones', value: '0 / ' + limits.maxOpen },
          { label: 'Órdenes en curso', value: '0' },
          { label: 'Resultados pendientes', value: String(missing) },
          { label: 'Límite por operación', value: usd(limits.maxLossUsd) },
        ]}/>
        <p>{paper.entryBlocked || (local ? 'El ciclo local puede simular entradas automáticas.' : 'Toda orden a IBKR Paper requiere confirmación.')}</p>
      </section>}
      <section className="pp-evaluation"><h2>Última evaluación</h2>{!verdict ? <p className="tr-muted">Todavía no evaluó ninguna entrada.</p> : <><p className="tr-verdict"><Status tone={OUTCOME[verdict.outcome][0]}>{verdict.title}</Status><span className="tr-muted">{clock(verdict.at)} ARG</span></p>{verdict.detail && <p>{verdict.detail}</p>}
        <div className="pp-stepbar">{STEPS.map(step => {
          const result = steps.find(e => e.step === step);
          return <span key={step} title={result?.title} className={result?.outcome}><b>{step}</b>{result ? OUTCOME[result.outcome][1] : '—'}</span>;
        })}</div>
        <details><summary>Paso a paso</summary><ol className="tr-steps">{steps.map(e => <li key={e.step}><b>{e.step}</b> {e.title}{e.detail && <span className="tr-muted"> {e.detail}</span>}</li>)}</ol></details></>}</section>
      <section><h2>Operaciones cerradas</h2>
        {results && !results.complete && <p>Reserva total pendiente · {usd(results.reservedUsd,2)}</p>}{book.closed.length === 0 ? <p className="tr-muted">Todavía no se cerró ninguna.</p> : <><FigureStrip label="Resultados" figures={[{ label: missing ? 'Realizado informado · parcial' : 'Realizado del libro', main: true, value: priced.length ? usd(results?.realizedUsd ?? paper.realized, 2, true) : undefined }, { label: 'Cerradas', value: String(book.closed.length) }, { label: 'Ganadoras', value: priced.length ? String(priced.filter(c => c.position.realizedPnl! > 0).length) + ' / ' + priced.length : undefined }]}/>
        {[...book.closed].reverse().map(c => <Closed key={c.position.positionId} p={c} busy={guard} onLesson={t => onLesson(c.position.positionId, t)}/>)}</>}</section>
    </div>
    <aside className="tr-side">
      <section className="pp-controls">
        <label className="tr-field">Destino<select value={book.broker} disabled={locked || !!guard} onChange={e => onBroker(e.target.value)}>
          {brokers.map(b => <option key={b.id} value={b.id}>{b.id === 'simulado' ? 'Simulación local' : b.name}</option>)}
        </select></label>
        <div className="pp-actions"><Switch label="Ciclo automático" checked={book.enabled} pending={busy === 'switch'} disabledReason={frozen || (busy ? 'En curso' : undefined)} onChange={onSwitch}/>
          <Button compact pending={busy === 'run'} disabled={!!guard || !book.enabled || !open} onClick={onRun}>Evaluar ahora</Button></div>
        <p>{!book.enabled ? 'Entradas automáticas apagadas' : !open ? 'Mercado cerrado' : paper.nextRun ? 'Próxima evaluación · ' + paper.nextRun + ' NY' : 'Sin más evaluaciones hoy'}</p>
        {paper.process?.lastProblem && <p className="tr-note warn">{paper.process.lastProblem}</p>}
      </section>
      <section><h2>Permisos del destino</h2>
        {capabilities ? <ul className="pp-permissions">{(Object.keys(CAPABILITIES) as (keyof typeof CAPABILITIES)[]).map(k =>
          <li key={k}><b>{CAPABILITIES[k]}</b><Status tone={syncError ? 'warning' : capabilities[k].can ? 'ok' : 'off'}>
            {syncError ? 'Sin actualizar' : capabilities[k].can ? 'Habilitado' : capabilities[k].why || 'Bloqueado'}</Status></li>)}</ul>
          : <p>Sin desglose de permisos en esta versión.</p>}
      </section>
      <section><h2>Riesgo · 30 días</h2>
        {book.open && paper.openState && <>
          <div className="pp-util"><span>Exposición por operación</span><b>{usd(paper.openState.riskUsd,2)} / {usd(limits.maxLossUsd)}</b></div>
          <progress aria-label="Riesgo usado por operación" max={limits.maxLossUsd} value={paper.openState.riskUsd}/>
        </>}
        {results && <dl className="pp-risk">
          <dt>Realizado</dt><dd>{usd(results.monthRealizedUsd,2,true)}</dd>
          <dt>Reserva por verificar</dt><dd>{usd(results.monthReservedUsd,2)}</dd>
          <dt>Computado para el freno</dt><dd>{usd(results.monthCountedUsd,2,true)}</dd>
        </dl>}
        <dl className="pp-risk"><dt>Máximo con costos</dt><dd>{usd(limits.maxLossUsd)}</dd>
          <dt>Posiciones / entradas por día</dt><dd>{limits.maxOpen} / {limits.entriesPerDay}</dd>
          <dt>Freno de pérdidas · 30 días</dt><dd>{usd(results?.monthLimitUsd ?? limits.monthlyLossUsd)}</dd>
          <dt>Objetivo / salida</dt><dd>{limits.takeProfitPct} % / {limits.exitDte} DTE</dd></dl>
      </section>
      <section><h2>Bitácora</h2>{events.length === 0 ? <p className="tr-muted">Sin registros.</p> : <ol className="tr-log">{events.map((e, i) => <li key={i}><time>{day(e.at.slice(0, 10))} {clock(e.at)} ARG {e.actor}</time><Status tone={OUTCOME[e.outcome][0]}>{e.title}</Status>{(e.detail || e.checks) && <details><summary>{e.step}</summary>{e.detail && <p>{e.detail}</p>}{e.checks && <Checks checks={e.checks}/>}</details>}</li>)}</ol>}</section></aside>
  </div>;
}

/** Lo que sigue a armar una estructura con el mercado de hoy: escribir el plan y dejar la orden preparada. */
export function PaperPrepare({ blocked, view, busy, phase, error, onPrepare }: { blocked: string; view: StructureView; body: StructureBody; busy: string; phase: string; error: string; onPrepare: (summary: string, invalidIf: string) => void }) {
  const [summary, setSummary] = useState(''), [invalid, setInvalid] = useState('');
  const missing = blocked || (phase !== 'abierto' ? 'El mercado está cerrado: podés armarla, pero no preparar la orden.' : !summary.trim() || !invalid.trim() ? 'Escribí la idea y qué la daría por equivocada.' : '');
  return <div className="tr-action"><label className="tr-field block">Idea<textarea rows={2} maxLength={600} value={summary} onChange={e => setSummary(e.target.value)} placeholder="Qué esperás que pase y por qué se paga mal"/></label>
    <label className="tr-field block">La doy por equivocada si<input maxLength={300} value={invalid} onChange={e => setInvalid(e.target.value)} placeholder="Por ejemplo: SPY cierra bajo 716"/></label>
    <div className="tr-row"><Button variant="primary" pending={busy === 'prepare'} disabled={!!busy || !!missing} onClick={() => onPrepare(summary, invalid)}>Preparar orden</Button><span className="tr-muted">{missing || `No se envía hasta que la confirmes. Puede perder ${usd(view.maxLoss + view.costs)}.`}</span></div>
    {error && <p className="tr-note warn" role="alert">{error}</p>}</div>;
}
