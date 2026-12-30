import React, { useState } from 'react';
import { Recovery, RepairProps } from './PaperRecovery';
import './Paper.css';
import { Button } from '../common/Button';
import { FigureStrip } from '../common/FigureStrip';
import { Status } from '../common/Status';
import { Tag } from '../common/Tag';
import { ExitTag, WayTag } from './tags';
import type { CloseOk, Paper, PaperEvent, PaperPosition, PaperTicket } from '../../api/trade';
import { ClosingReview } from './ClosingReview';
import { TwoStep } from './TwoStep';
import { XYChart } from './charts';
import { StructureResult } from './OptionsPanel';
import { clock, day, EXIT, exitText, legText, num, stamp, structureName, tone, usd, sinceText } from './format';

const OUTCOME: Record<PaperEvent['outcome'], ['ok' | 'info' | 'warning' | 'error', string]> = { ok: ['ok', 'Hecho'], no: ['info', 'No opera'], stop: ['warning', 'Frenado'], error: ['error', 'Error'] };

/** Sólo los controles que frenan: los que pasaron no se listan. */
export function Checks({ checks }: { checks: { name: string; ok: boolean; detail: string }[] }) {
  return <ul className="tr-checks">{checks.filter(c => !c.ok).map(c => <li key={c.name}><Status tone="warning">{c.name}</Status><span>{c.detail}</span></li>)}</ul>;
}

/** Por qué no se puede confirmar la orden preparada; vacío si se puede. La mesa y el libro usan la misma regla. */
export function ticketBlock(paper: Paper, t: PaperTicket): string {
  const status = paper.ticketState, permission = t.kind === 'open' ? paper.capabilities?.open : paper.capabilities?.close;
  return paper.book.pending ? 'Hay una orden en curso.' : t.broker !== paper.book.broker ? 'El destino cambió.' : status?.blocked ||
    (!status?.canConfirm || status.expired ? 'Sin autorización para confirmar.' : permission?.can === false ? permission.why || 'Operación bloqueada' : '');
}
/** Por qué no se puede cerrar la posición; vacío si se puede. */
export function closeBlock(paper: Paper, p: PaperPosition): string {
  const info = paper.openState;
  return info?.closeBlocked || paper.capabilities?.close.why || (paper.book.pending ? 'Hay una orden en curso.' : paper.book.ticket?.kind === 'close' ? 'El cierre ya está preparado. Falta enviarlo.' : '') ||
    (!info?.canClose || paper.capabilities?.close.can === false || paper.book.pending || paper.book.ticket || p.settlement?.state === 'pendiente_de_verificacion' ? 'Cierre no habilitado' : '');
}
/** Cerrar puede costar más que la pérdida máxima, que vale al vencer; vacío si no pasa. */
export const beyondMax = (pnl: number | null | undefined, risk: number | null | undefined) => pnl != null && risk != null && -pnl > risk + 0.005
  ? `Cerrar ahora pierde ${usd(-pnl - risk, 2)} más que el máximo al vencer, por horquilla y comisiones.` : '';
/** El libro y la posición no coinciden en el destino: sólo lectura. */
export const originConflict = ({ book }: Paper) => book.open && book.open.broker !== book.broker
  ? 'Destino de la posición (' + book.open.broker + ') distinto del libro (' + book.broker + '). Revisá el origen antes de operar.' : '';

/** Envía la orden preparada, en dos pasos. Un cierre que paga más de lo que la estructura puede valer, o con precio viejo, lo dice antes de confirmar. */
export function SendTicket({ paper, reason, busy, label, onConfirm, onDiscard, discardOff = false }: { paper: Paper; reason: string; busy: string; label: string; onConfirm: (ok: CloseOk) => void; onDiscard: () => void; discardOff?: boolean }) {
  const s = paper.ticketState, t = paper.book.ticket, ok: CloseOk = { width: !!s?.needsWidthOk, stale: !!s?.needsStaleOk }, unusual = ok.width || ok.stale, at = num(Math.abs(t?.structure.credit ?? NaN));
  // Si aparece otro motivo o cambia el límite es otra confirmación: se vuelve a preguntar.
  return <TwoStep key={[t?.id, t?.structure.credit, ok.width, ok.stale].join()} label={label} confirm={unusual ? `Cerrar a ${at} igualmente` : t?.broker === 'simulado' ? `Sí, simular a ${at}` : `Sí, enviar a ${at}`} note={unusual ? s?.warning : undefined} pending={busy === 'confirm'} disabled={!!reason || (!!busy && busy !== 'confirm')} onConfirm={() => onConfirm(ok)}
    before={<Button disabled={!!busy || discardOff} onClick={onDiscard}>{t?.kind === 'close' ? 'Descartar cierre' : 'Descartar borrador'}</Button>}/>;
}

function Ticket({ t, paper, broker, spot, busy, onConfirm, onDiscard }: { t: PaperTicket; paper: Paper; broker: string; spot: number | null; busy: string; onConfirm: (ok: CloseOk) => void; onDiscard: () => void }) {
  const s = t.structure, status = paper.ticketState;
  const reason = ticketBlock(paper, t);
  return <section className="tr-ticket" aria-label="Orden preparada"><h2>{t.kind === 'open' ? 'Orden preparada' : 'Cierre preparado'}: {structureName(s.structure)}, {day(s.expiration, true)}</h2>
    {t.kind === 'open' ? <StructureResult view={s} spot={spot} height={180}/> : <><p className="tr-legs">{s.legs.map(l => <span key={l.type + l.strike}>{legText(l)}</span>)}</p><p>{s.credit >= 0 ? 'Cobra' : 'Paga'} {usd(Math.abs(s.credit) * 100)} por cerrar. {EXIT[t.reason ?? ''] ?? ''}.{status?.closeResultUsd != null && <> Resultado estimado: <b className={tone(status.closeResultUsd)}>{usd(status.closeResultUsd, 2, true)}</b>.</>}</p></>}
    {status?.exitPlan && <p>{exitText(status.exitPlan)}</p>}
    {(t.thesis.summary || t.thesis.invalidIf) && <p>{t.thesis.summary} {t.thesis.invalidIf && <span className="tr-muted">Se da por equivocada si: {t.thesis.invalidIf}</span>}</p>}
    {t.checks.some(c => !c.ok) && <details open><summary>Controles que frenan · {t.checks.filter(c => !c.ok).length}</summary><Checks checks={t.checks}/></details>}
    {status?.warning && <p className="tr-note warn">{status.warning}</p>}
    <div className="pp-limit"><strong>Límite · {s.credit >= 0 ? 'crédito' : 'débito'} {num(Math.abs(s.credit))} USD/acción</strong>
      <span>{status?.expired ? 'Vencida' : 'Vence ' + clock(t.expiresAt) + ' ARG'}</span>
      <SendTicket paper={paper} reason={reason} busy={busy} label={t.broker === 'simulado' ? 'Simular 1 contrato' : 'Enviar 1 contrato a ' + broker} onConfirm={onConfirm} onDiscard={onDiscard}/>
    </div>{t.kind === 'close' && <p>Si descartás el cierre, la posición sigue abierta.</p>}{reason && <p className="tr-note warn">{reason}</p>}</section>;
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
  const x = p.position, pnl = x.unrealizedPnl;
  const info = paper.openState, local = paper.book.broker === 'simulado';
  const reason = closeBlock(paper, p);
  return <section className="tr-open" data-sign={tone(pnl).trim()} aria-label="Posición abierta"><div className="tr-row spread"><h2>{structureName(x.structure)}</h2><WayTag structure={x.structure}/><Tag kind="order">Abierta</Tag><span className="tr-muted">{p.thesis.author === 'trader' ? 'Tuya' : `Propuesta de ${p.thesis.author}`} · abierta {day(x.entryAt.slice(0, 10))}, {clock(x.entryAt)} ARG</span></div>
    {p.alerts?.map(a => <p role="alert" key={a.id} className={a.severity === 'alta' ? 'neg' : 'tr-note warn'}>{a.text}</p>)}
    {p.exitDueSince && <p role="alert" className="neg">Llegó la fecha de salida ({day(p.exitDueSince)}). La posición sigue abierta.</p>}
    <FigureStrip label="Exposición" figures={[
      { label: info?.valuationStale ? 'P&L desactualizado' : 'P&L sin realizar', main: true, value: pnl == null ? undefined : usd(pnl, 2, true) },
      { label: 'Pérdida máx. al vencer', value: info?.riskUsd == null ? undefined : usd(-info.riskUsd, 2, true) },
      { label: p.estimatedEntry ? 'Entrada estimada' : x.entryCredit >= 0 ? 'Crédito inicial' : 'Débito inicial', value: usd(Math.abs(x.entryCredit) * 100, 2) },
      { label: 'Spread · USD/acción', value: num(x.lastSpreadValue) },
      { label: 'Vencimiento', value: day(x.legs[0]?.expiration,true) }, { label: 'DTE', value: num(x.currentDte,0) },
    ]}/>
    {beyondMax(pnl, info?.riskUsd) && <p className="tr-note warn">{beyondMax(pnl, info?.riskUsd)}</p>}
    <div className="pp-marks"><Status tone={!info || info.valuationStale || pnl == null ? 'warning' : 'info'}>{info?.priceSource || 'Fuente sin informar'}</Status>
      <span>{x.lastValuedAt ? stamp(x.lastValuedAt) : 'Sin hora'} · {p.quotedAt ? 'Cotización ' + stamp(p.quotedAt) : 'Hora de cotización sin informar'}</span>
      {x.valuationProblems?.join(' ')}</div>
    <StrikeAxis p={p}/>
    <div className="pp-legs">{x.legs.map(l => <div key={l.type+l.strike}><span>{l.side === 'SELL' ? 'Venta' : 'Compra'}</span><b>{l.type[0] === 'P' ? 'PUT' : 'CALL'} {num(l.strike,Number.isInteger(l.strike) ? 0 : 2)}</b></div>)}</div>
    {p.marks.length > 1 && <XYChart label="Resultado de la posición" height={170} zero xFormat={i => p.marks[Math.round(i)] ? `${day(p.marks[Math.round(i)].at.slice(0, 10))} ${clock(p.marks[Math.round(i)].at)}` : ''} yFormat={y => num(y, 0)} series={[{ name: 'Resultado si cerrara, USD', color: 'var(--series-1)', points: p.marks.map((m, i) => ({ x: i, y: m.pnl })) }]}/>}
    <div className="tr-row"><TwoStep primary={false} label={local ? 'Cerrar posición' : 'Preparar cierre'} confirm={local ? 'Confirmar cierre local' : 'Sí, preparar cierre'} pending={busy === 'close'} disabled={!!reason || (!!busy && busy !== 'close')} onConfirm={onClose}/>
      {reason && <span className="tr-note warn">{reason}</span>}</div>
    <details><summary>Plan y condiciones de salida</summary><Thesis p={p}/></details></section>;
}

function Thesis({ p }: { p: PaperPosition }) {
  return <dl className="tr-thesis">{p.thesis.summary && <><dt>Idea</dt><dd>{p.thesis.summary}</dd></>}{p.thesis.for.length > 0 && <><dt>A favor</dt><dd>{p.thesis.for.join(' ')}</dd></>}{p.thesis.against.length > 0 && <><dt>En contra</dt><dd>{p.thesis.against.join(' ')}</dd></>}{p.thesis.invalidIf && <><dt>Equivocada si</dt><dd>{p.thesis.invalidIf}</dd></>}</dl>;
}

/** Lo cotizado, el límite y lo ejecutado, pata por pata, con la comisión real o la que falta. */
function Executed({ p }: { p: PaperPosition }) {
  const x = p.position, c = p.costs, side = (e: PaperPosition['entry'], l: { type: string; strike: number }) => e?.quoted.find(q => q.type === l.type && q.strike === l.strike);
  if (!p.entry && !p.exit) return <p className="tr-legs">{x.legs.map(l => <span key={l.type + l.strike}>{legText(l)}</span>)}</p>;
  const quote = (q?: { bid: number | null; ask: number | null }) => q?.bid == null || q.ask == null ? '—' : `${num(q.bid)} / ${num(q.ask)}`, at = (e: PaperPosition['entry'], v?: number | null) => e?.fills.length ? num(v) : '—';
  return <><table className="ui-table compact"><thead><tr><th>Pata</th><th className="num">Bid / ask al abrir</th><th className="num">Abrió</th><th className="num">Bid / ask al cerrar</th><th className="num">Cerró</th></tr></thead><tbody>
    {x.legs.map(l => <tr key={l.type + l.strike}><td>{legText(l)}</td><td className="num">{quote(side(p.entry, l))}</td><td className="num">{at(p.entry, l.entryPrice)}</td><td className="num">{quote(side(p.exit, l))}</td><td className="num">{at(p.exit, l.exitPrice)}</td></tr>)}
    <tr><td><b>Combo</b></td><td className="num">límite {num(p.entry?.limitCredit, 2, true)}</td><td className="num"><b>{num(x.entryCredit, 2, true)}</b></td><td className="num">límite {num(p.exit?.limitCredit, 2, true)}</td><td className="num"><b>{num(x.exitDebit == null ? null : -x.exitDebit, 2, true)}</b></td></tr></tbody></table>
    {c && !p.resultNote && <p>Bruto {usd(x.exitDebit == null ? null : (x.entryCredit - x.exitDebit) * 100, 2, true)} · comisión {usd(c.totalUsd, 2)}{c.final ? '' : c.awaiting ? ' estimada, falta la de IBKR' : ' estimada'}</p>}</>;
}

/** Qué tan firme es el neto: conciliado cuando IBKR informó las dos comisiones. */
const firm = (p: PaperPosition) => p.position.realizedPnl == null ? '' : p.resultNote ? 'informado a mano' : p.costs?.final ? 'conciliado' : p.broker === 'simulado' ? 'simulado' : 'provisional';
function Closed({ p, busy, onLesson, bare }: { bare: boolean; p: PaperPosition; busy: string; onLesson: (text: string) => void }) {
  const [text, setText] = useState(p.lesson ?? ''), x = p.position, [open, setOpen] = useState(false);
  return <details className="tr-closed" open={open} onToggle={e => setOpen(e.currentTarget.open)}><summary><span>{x.entryAt ? day(x.entryAt.slice(0, 10)) : '—'} → {x.exitAt ? `${day(x.exitAt.slice(0, 10))}, ${clock(x.exitAt)}` : '—'}</span><span>{structureName(x.structure)} <span className="tr-muted">{num(Math.abs(x.entryCredit))} → {x.exitDebit == null ? '—' : num(Math.abs(x.exitDebit))}</span></span><span className="tr-tags"><WayTag structure={x.structure}/><ExitTag reason={x.exitReason}/>{!p.lesson && <Tag kind="order">Falta revisar</Tag>}</span><b className={tone(x.realizedPnl)}>{x.realizedPnl == null ? 'Sin resultado' : usd(x.realizedPnl, 2, true)}{firm(p) && ` ${firm(p)}`}</b></summary>
    <p>{p.broker === 'simulado' ? 'Simulación local' : 'IBKR Paper'} · {p.resultNote || p.settlement?.evidence || p.orderRef}</p>
    {open && <ClosingReview id={x.positionId} net={x.realizedPnl} provisional={firm(p) === 'provisional'}/>}
    <Executed p={p}/>{!bare && <Thesis p={p}/>}
    <label className="tr-field block">Qué aprendí<textarea rows={2} maxLength={1000} value={text} onChange={e => setText(e.target.value)}/></label><Button compact pending={busy === 'lesson'} disabled={!!busy || !text.trim() || text === p.lesson} onClick={() => onLesson(text)}>Guardar aprendizaje</Button></details>;
}

const ACCOUNT: Record<string, string> = {
  igual: 'Cuenta conciliada', distinta: 'Posición diferente', cerrada_afuera: 'Cerrada en TWS',
  en_curso: 'Orden en curso', sin_confirmar: 'Cuenta sin confirmar', no_aplica: 'No corresponde',
  acciones: 'Acciones de SPY', orden_ajena: 'Orden externa', vencida: 'Vencida en IBKR',
};
const CAPABILITIES = { monitor: 'Supervisar', value: 'Calcular valor actual', open: 'Abrir', close: 'Cerrar', cancel: 'Cancelar' } as const;

export function PaperPanel({ synced, refresh, syncError, repair, paper, spot, busy, error, onBroker, onConfirm, onDiscard, onClose, onLesson, bare = false, children }: { /** En la terminal la barra es la orden y los avisos están arriba: acá, sólo las operaciones. */ bare?: boolean; /** Lo que sigue a las operaciones, en la misma columna. */ children?: React.ReactNode;
  synced: string; refresh: () => void; syncError: string; repair: RepairProps['repair']; paper: Paper; spot: number | null; busy: string; error: string; onBroker: (id: string) => void; onConfirm: (id: string, ok: CloseOk) => void; onDiscard: (id: string) => void; onClose: (id: string) => void; onLesson: (id: string, text: string) => void;
}) {
  const { book, events, brokers } = paper, broker = brokers.find(b => b.id === book.broker), locked = !!(book.blocked || book.open || book.pending || book.ticket);
  const local = book.broker === 'simulado', { account, capabilities, limits } = paper;
  const conflict = originConflict(paper);
  // Lo que no se puede hacer y haría falta: sin posición no hay qué cerrar ni valuar, y sin orden no hay qué cancelar.
  const wanted = { monitor: !!book.open, value: !!book.open, open: !book.open && !book.pending && !book.ticket, close: !!book.open, cancel: !!book.pending };
  const stopped = !capabilities || syncError ? [] : (Object.keys(CAPABILITIES) as (keyof typeof CAPABILITIES)[]).filter(k => wanted[k] && !capabilities[k].can);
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
      </Status><span>{broker?.detail}{!local && broker && !broker.ready && '. ' + sinceText(broker)}{broker?.lastTryAt && ' · Intento ' + clock(broker.lastTryAt) + ' ARG'}</span></div>
      <div>{local ? <><b>Libro local</b><span>Sin conciliación con IBKR</span></> : <>
        <Status tone={syncError || conflict || !account?.ok ? 'warning' : 'ok'}>{conflict ? 'Conflicto de origen' : ACCOUNT[account?.state || ''] || 'Sin verificar'} · {clock(account?.at)} ARG</Status>
        <span>{account?.detail}</span></>}</div>
      <div><b>{synced && 'Lectura · ' + clock(synced) + ' ARG'}</b><Button compact disabled={!!busy} onClick={refresh}>Actualizar</Button></div>
    </header>
    <div className="tr-paper-main">
      {(frozen || error) && <div className="pp-alert" role="alert">{frozen && <p>{syncError ? 'Sin sincronización · ' : 'Solo lectura · '}{frozen}</p>}{error && <p>{error}</p>}</div>}
      {!bare && <Recovery paper={paper} repair={repair} error={error} disabled={!!frozen} busy={busy}/>}
      {!bare && paper.entryBlocked && !book.open && (book.pending || book.ticket) && <p className="pp-alert">{paper.entryBlocked}</p>}
      {!bare && book.ticket && <Ticket key={book.ticket.id} t={book.ticket} paper={paper} broker={name} spot={spot} busy={guard} onConfirm={ok => onConfirm(book.ticket!.id, ok)} onDiscard={() => onDiscard(book.ticket!.id)}/>}
      {!bare && book.open && <Open key={book.open.position.positionId} paper={paper} p={book.open} busy={guard} onClose={() => onClose(book.open!.position.positionId)}/>}
      {!bare && !book.open && !book.pending && !book.ticket && <section className="pp-flat">
        <h2>SPY · Sin posición abierta</h2>
        {paper.entryBlocked && <p>{paper.entryBlocked}</p>}
      </section>}
      <section><h2>Operaciones cerradas</h2>
        {results && !results.complete && <p>Reserva total pendiente · {usd(results.reservedUsd,2)}</p>}{book.closed.length === 0 ? <p className="tr-muted">Todavía no se cerró ninguna.</p> : <><FigureStrip label="Resultados" figures={[{ label: missing ? 'Neto de cierres, parcial' : 'Neto de cierres', main: true, value: priced.length ? usd(results?.realizedUsd ?? paper.realized, 2, true) : undefined }, { label: 'Cerradas', value: String(book.closed.length) }, { label: 'Ganadoras', value: priced.length ? String(priced.filter(c => c.position.realizedPnl! > 0).length) + ' / ' + priced.length : undefined }]}/>
        {[...book.closed].reverse().map(c => <Closed key={c.position.positionId} bare={bare} p={c} busy={guard} onLesson={t => onLesson(c.position.positionId, t)}/>)}</>}</section>
      {children}
    </div>
    <aside className="tr-side">
      <section className="pp-controls">
        <label className="tr-field">Destino<select value={book.broker} disabled={locked || !!guard} onChange={e => onBroker(e.target.value)}>
          {brokers.map(b => <option key={b.id} value={b.id}>{b.id === 'simulado' ? 'Simulación local' : b.name}</option>)}
        </select></label>
        {paper.process?.lastProblem && <p className="tr-note warn">{paper.process.lastProblem}</p>}
      </section>
      {stopped.length > 0 && <section><h2>Qué está frenado</h2>
        <ul className="pp-permissions">{stopped.map(k => <li key={k}><b>{CAPABILITIES[k]}</b><Status tone="off">{capabilities![k].why || 'Bloqueado'}</Status></li>)}</ul></section>}
      <details><summary>Riesgo y límites</summary>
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
          <dt>Objetivo / salida propuesta</dt><dd>{limits.takeProfitPct} % / {limits.exitDte} días antes de vencer</dd></dl>
      </details>
      <details><summary>Bitácora</summary>{events.length === 0 ? <p className="tr-muted">Sin registros.</p> : <ol className="tr-log">{events.map((e, i) => <li key={i}><time>{day(e.at.slice(0, 10))} {clock(e.at)} ARG{e.actor && ` · ${e.actor}`}</time><Status tone={OUTCOME[e.outcome][0]}>{e.title}</Status>{(e.detail || e.checks?.some(c => !c.ok)) && <details><summary>{e.step}</summary>{e.detail && <p>{e.detail}</p>}{e.checks && <Checks checks={e.checks}/>}</details>}</li>)}</ol>}</details></aside>
  </div>;
}
