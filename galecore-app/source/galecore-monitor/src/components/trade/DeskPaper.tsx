import React, { useState } from 'react';
import { Button } from '../common/Button';
import { Status } from '../common/Status';
import type { CloseOk, Paper, PaperPosition, PaperTicket, StructureView, TradeChain } from '../../api/trade';
import { FullLeg } from '../../api/explore';
import { deskName, DeskFocus, exitsOf, Fig, LegsTable, netted, strikesOf, toShort } from './Desk';
import { beyondMax, Checks, closeBlock, SendTicket, ticketBlock } from './PaperPanel';
import { parseAmount } from './DeskCapital';
import { DEAD, deadStop, deadStopText, NoExit, RoundTrip, stopRule } from './DeskMeasures';
import { HoldNow } from './DeskPaths';
import { ExitTag, Note, WayTag } from './tags';
import { TwoStep } from './TwoStep';
import { HelpTip } from '../common/HelpTip';
import { Tag } from '../common/Tag';
import { clock, day, exitText, num, ruleDate, stamp, tone, usd } from './format';

/** Días corridos hasta una fecha, contados en Nueva York. */
const daysTo = (date?: string | null) => date ? Math.round((Date.parse(date) - Date.parse(new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }))) / 86_400_000) : null;
const place = (id: string, paper: Paper) => id === 'simulado' ? 'Simulación local' : paper.brokers.find(b => b.id === id)?.name ?? id;

const full = (legs: { side: string; type: string; strike: number }[], expiration: string): FullLeg[] => legs.map(l => ({ side: l.side, quantity: 1, multiplier: 100, type: l.type[0] === 'C' ? 'CALL' : 'PUT', strike: l.strike, expiration }));

/** Otro límite prepara otra orden, con sus controles: hay que volver a confirmarla. */
function LimitEdit({ paper, credit, target, busy, frozen, onLimit }: { paper: Paper; credit: number; /** Ganancia objetivo neta; null en un cierre. */ target: number | null; busy: string; frozen: string; onLimit: (credit: number | null) => void }) {
  const s = paper.ticketState, r = s?.limitRange, sign = credit < 0 ? -1 : 1, [text, setText] = useState(''), n = parseAmount(text), v = n == null || Number.isNaN(n) ? null : sign * n, bad = text.trim() !== '' && (v == null || !r || v < r.min - 1e-9 || v > r.max + 1e-9);
  const told = target == null ? s?.cost?.summary && <p className="dk-line">{s.cost.summary}</p> : <RoundTrip cost={s?.cost} target={target}/>;
  if (!r) return <>{told}</>;
  const [a, b] = [Math.abs(r.min), Math.abs(r.max)].sort((x, y) => x - y);
  return <form className="dk-limit" onSubmit={e => { e.preventDefault(); if (v != null && !bad) onLimit(v); }}><label>Cambiar límite<input inputMode="decimal" placeholder={`${num(a)} a ${num(b)}`} value={text} onChange={e => setText(e.target.value)}/></label><Button compact type="submit" pending={busy === 'limit'} disabled={!!busy || !!frozen || v == null || bad}>Usar</Button>{s?.cost?.limitChosen && <Button compact variant="ghost" disabled={!!busy || !!frozen} onClick={() => onLimit(null)}>Volver al precio de ahora</Button>}
    {bad && <p className="dk-warn">Tiene que estar entre {num(a)} y {num(b)}.</p>}{told}{s?.cost?.warnings.map(w => <p key={w} className="dk-warn">{w}</p>)}</form>;
}

/** Confirmar por debajo del mínimo que se escribió pide decidirlo de nuevo. */
function Floor({ credit, floor, children }: { credit: number; floor: number | null; children: React.ReactNode }) {
  const [ok, setOk] = useState<number | null>(null); if (floor == null || credit >= floor - 1e-9 || ok === credit) return <>{children}</>;
  return <div className="dk-floor" role="alert"><p className="dk-warn">{credit >= 0 ? 'Cobrarías' : 'Pagarías'} {num(Math.abs(credit))} y pusiste que por {credit >= 0 ? 'menos' : 'más'} de {num(Math.abs(floor))} no entrás.</p><Button onClick={() => setOk(credit)}>Entrar igual</Button></div>;
}

/** La orden preparada: sale sólo con este botón. Las reglas para habilitarlo son las del libro. */
export function ticketFocus(t: PaperTicket, paper: Paper, frozen: string, busy: string, confirm: (ok: CloseOk) => void, discard: () => void, onLimit?: (credit: number | null) => void, floor: number | null = null, datesMissing?: string | null): DeskFocus {
  const s = t.structure, status = paper.ticketState, reason = frozen || ticketBlock(paper, t), open = t.kind === 'open', exits = open ? exitsOf(s.credit, paper.limits, s.costs) : null;
  // En un cierre se dibuja la posición que se va a cerrar, no las patas invertidas de la orden.
  const held = !open && paper.book.open ? paper.book.open.position : null;
  // Lo que se iba a perder en el stop, para compararlo con lo que cuesta cerrar ahora.
  const stop = held && status?.closeResultUsd != null ? exitsOf(held.entryCredit, paper.limits, (held.entryCredit + s.credit) * 100 - status.closeResultUsd).slNet : null;
  return { structure: held?.structure ?? s.structure, legs: held?.legs ?? s.legs, expiration: s.expiration, dte: s.dte, credit: held?.entryCredit ?? s.credit, exitDays: daysTo((held ? paper.book.open?.exitPlan : status?.exitPlan)?.effective),
    body: (chain: TradeChain | null) => <section aria-label="Orden preparada"><h2 className="dk-title">{open ? 'Orden preparada' : 'Cierre preparado'}<span>{status?.expired ? 'Vencida' : `Vale hasta las ${clock(t.expiresAt)} ARG`}</span></h2><p className="dk-line dk-tags">{open ? <WayTag structure={s.structure}/> : <ExitTag reason={t.reason ?? 'MANUAL'}/>}<Tag kind="order">Sin enviar</Tag>{!open && <span>Si lo descartás, sigue abierta.</span>}</p>
      <div className="dk-big"><Fig label={`Límite ${s.credit >= 0 ? 'crédito' : 'débito'}`} value={num(Math.abs(s.credit))}/>{open ? <><Fig label="Máx. pérdida" value={num(-(s.maxLoss + s.costs), 0)} cls="neg"/><Fig label="Máx. ganancia" value={s.maxGain == null ? '—' : num(s.maxGain - s.costs, 0)} cls="pos"/></> : <><Fig label="Resultado est." value={status?.closeResultUsd == null ? '—' : usd(status.closeResultUsd, 0, true)} cls={tone(status?.closeResultUsd)}/>{t.reason === 'STOP_LOSS' && stop != null && <Fig label="Stop previsto" value={usd(stop, 0, true)}/>}</>}</div>
      <LegsTable legs={s.legs} chain={chain} quoted={s.legs}/>
      {exits && <div className="dk-grid4"><Fig wide label="Break-even" value={netted(s).breakevens.map(b => num(b, 1)).join(' / ') || '—'}/><Fig label="Take profit" value={num(Math.abs(exits.tp))} sub={num(exits.tpNet, 0, true)}/><Fig label="Stop loss" value={exits.sl == null ? '—' : num(Math.abs(exits.sl))} sub={exits.slNet == null ? undefined : num(exits.slNet, 0, true)}/></div>}
      {exits?.sl != null && <p className="dk-line">Stop: {stopRule(s.credit, paper.limits, exits.sl)}, más comisiones.</p>}
      {exits && <NoExit legs={full(s.legs, s.expiration)} id={t.id} stopNet={exits.slNet}/>}
      {onLimit && <LimitEdit key={t.id} paper={paper} credit={s.credit} target={exits?.tpNet ?? null} busy={busy} frozen={frozen} onLimit={onLimit}/>}
      {status?.exitPlan && <p className="dk-line">{exitText(status.exitPlan)}</p>}
      {open && datesMissing && <p className="dk-warn" role="status">{datesMissing}</p>}
      {t.thesis.summary && <dl className="dk-thesis"><dt>Tesis</dt><dd>{t.thesis.summary}</dd>{t.thesis.invalidIf && <><dt>Invalidación</dt><dd>{t.thesis.invalidIf}</dd></>}</dl>}
      {t.checks.some(c => !c.ok) && <details className="dk-checks" open><summary>Controles que frenan · {t.checks.filter(c => !c.ok).length}</summary><Checks checks={t.checks}/></details>}</section>,
    actions: <><p className="dk-order"><b>1 {deskName(s.structure)} {strikesOf(s.legs)}</b><span>{day(s.expiration, true)} · límite {num(s.credit, 2, true)} · {place(t.broker, paper)}</span></p>
      {status?.warning && <p role="alert" className="dk-warn">{status.warning}</p>}
      <Floor credit={s.credit} floor={open ? floor : null}><div className="dk-buttons"><SendTicket key={t.id} paper={paper} reason={reason} busy={busy} label={t.broker === 'simulado' ? 'Simular orden' : 'Enviar a IBKR Paper'} onConfirm={confirm} onDiscard={discard} discardOff={!!frozen}/></div></Floor>
      {reason && <p className="dk-foot neg">{reason}</p>}</> };
}

/** Cómo se llama lo que cuesta salir: cerrar un crédito se paga, cerrar un débito se cobra. */
export const closeName = (entryCredit: number, stale: boolean) => { const way = entryCredit >= 0 ? 'ébito para cerrar' : 'rédito al cerrar', first = entryCredit >= 0 ? 'D' : 'C'; return stale ? `Último ${first.toLowerCase()}${way}` : first + way; };

function CloseAction({ paper, p, frozen, busy, onClose }: { paper: Paper; p: PaperPosition; frozen: string; busy: string; onClose: () => void }) {
  const local = p.broker === 'simulado', reason = frozen || closeBlock(paper, p);
  return <><p className="dk-order"><b>{place(p.broker, paper)}</b><span>{p.orderRef}</span></p><div className="dk-buttons"><TwoStep primary={false} label={local ? 'Cerrar posición' : 'Preparar cierre'} confirm={local ? 'Confirmar cierre' : 'Sí, preparar cierre'} pending={busy === 'close'} disabled={!!reason || (!!busy && busy !== 'close')} onConfirm={onClose}/></div>{reason && <p className="dk-foot neg">{reason}</p>}</>;
}

function Exits({ p, paper }: { p: PaperPosition; paper: Paper }) {
  // Con una pata sin precio, el último valor ya no es «ahora».
  const x = p.position, now = x.valuationProblems?.length ? null : x.lastSpreadValue, costs = x.unrealizedPnl != null && now != null ? (x.entryCredit - now) * 100 - x.unrealizedPnl : p.costs?.totalUsd ?? 0, e = exitsOf(x.entryCredit, paper.limits, costs);
  const plan = p.exitPlan, left = (date: string) => daysTo(date)!, two = !!plan?.chosen && plan.chosen !== plan.ruleDate, rule = plan?.kind === 'fecha' ? two ? 'Fecha al abrir' : 'Tu fecha' : plan?.ruleText ?? '21 días antes de vencer';
  const dates: [string, string, boolean][] = plan ? [...(two ? [['Tu fecha', plan.chosen!, plan.byTrader] as [string, string, boolean]] : []), [rule[0].toUpperCase() + rule.slice(1), plan.ruleDate, !two || !plan.byTrader]] : [];
  const rows: [string, number | null, number | null, boolean][] = [['Take profit', e.tp, e.tpNet, now != null && now <= e.tp], ['Stop loss', e.sl, e.slNet, now != null && e.sl != null && now >= e.sl]];
  return <table className="dk-table"><thead><tr><th>Salida</th><th>Cierre</th><th>P&L neto</th><th>Distancia</th></tr></thead><tbody>{rows.map(([name, at, net, hit]) => <tr key={name}><td>{name}</td><td>{at == null ? '—' : num(Math.abs(at))}</td><td className={tone(net).trim()}>{num(net, 0, true)}</td><td>{hit ? <b className="neg">Alcanzada</b> : now == null || at == null ? '—' : num(Math.abs(at - now))}</td></tr>)}
    {dates.map(([name, date, rules]) => <tr key={name}><td>{name}{rules && dates.length > 1 ? ' · rige' : ''}</td><td>{day(date)}</td><td>—</td><td>{left(date) <= 0 ? <b className="neg">Alcanzada</b> : `${left(date)} d`}</td></tr>)}</tbody></table>;
}

/** La salida elegida al abrir se puede adelantar, no correr. */
function Advance({ p, busy, frozen, onAdvance }: { p: PaperPosition; busy: string; frozen: string; onAdvance: (date: string) => void }) {
  const [date, setDate] = useState(''), iso = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10), left = daysTo(p.exitPlan?.effective);
  if (left == null || left < 2) return null;
  const min = iso(1), max = ruleDate(p.exitPlan!.effective, 1);
  return <form className="dk-limit" onSubmit={e => { e.preventDefault(); if (date >= min && date <= max) onAdvance(date); }}><label>Adelantar la salida<input type="date" min={min} max={max} value={date} onChange={e => setDate(e.target.value)}/></label><Button compact type="submit" pending={busy === 'exit'} disabled={!!busy || !!frozen || !(date >= min && date <= max)}>Adelantar</Button></form>;
}

/** Tres avisos que no son lo mismo: SPY que cruza un strike, la idea que deja de valer y el stop por el precio del combo. */
function Watch({ p, paper, spot }: { p: PaperPosition; paper: Paper; spot: number }) {
  const x = p.position, e = exitsOf(x.entryCredit, paper.limits, p.costs?.totalUsd ?? 0), now = x.valuationProblems?.length ? null : x.lastSpreadValue, sold = x.legs.filter(l => l.side === 'SELL').map(l => num(l.strike, Number.isInteger(l.strike) ? 0 : 1)), gap = toShort(x.legs, spot), hit = now != null && e.sl != null && now >= e.sl, off = paper.capabilities?.monitor?.can === false;
  return <dl className="dk-thesis">{p.thesis.summary && <><dt>Tesis</dt><dd>{p.thesis.summary}</dd></>}
    {sold.length > 0 && <><dt>Cruce, en la rueda</dt><dd>SPY contra {sold.join(' y ')}. {gap.crossed ? <b className="neg">Ya cruzó.</b> : `A ${gap.value}.`}<HelpTip term="Cruce"><p>Que SPY cruce un strike vendido avisa, pero no cierra la posición.</p></HelpTip></dd></>}
    {p.thesis.invalidIf && <><dt>Invalidación, al cierre</dt><dd>{p.thesis.invalidIf}. La mirás vos.<HelpTip term="Invalidación"><p>La escribiste al entrar. GaleCore no la controla ni cierra por ella.</p></HelpTip></dd></>}
    {e.sl != null && <><dt>Stop, por precio</dt><dd>Regla: {stopRule(x.entryCredit, paper.limits, e.sl)}. {off ? `Ahora no se vigila: ${paper.capabilities!.monitor.why ?? 'seguimiento detenido'}` : hit ? <b className="neg">Se cumplió: prepará el cierre.</b> : now == null ? 'Sin precio para controlarlo.' : 'GaleCore avisa y prepara el cierre.'}<HelpTip term="Stop"><p>No hay una orden de stop en el bróker: cerrar necesita tu confirmación.</p></HelpTip></dd></>}</dl>;
}

/** Una orden que se daba por terminada y se ejecutó: qué pasó y a qué hora. */
const lateText = (p: PaperPosition) => `IBKR ejecutó esta orden a las ${clock(p.position.entryAt)} ARG, después de darla por ${p.late!.cancelled ? 'cancelada' : 'terminada'}. Compará las patas con TWS.`;

/** La posición como la informa el destino, con lo que cuesta cerrarla y lo que falta para cada salida. */
export function positionFocus(p: PaperPosition, paper: Paper, spot: number, frozen: string, busy: string, onClose: () => void, more: { datesMissing?: string | null; onLateSeen?: () => void; onAdvance?: (date: string) => void } = {}): DeskFocus {
  const x = p.position, info = paper.openState, pnl = x.unrealizedPnl, expiration = x.legs[0]?.expiration ?? null;
  const stale = !info || info.valuationStale || pnl == null;
  return { positionId: x.positionId, structure: x.structure, legs: x.legs, expiration, dte: x.currentDte ?? 0, credit: x.entryCredit, exitDays: daysTo(p.exitPlan?.effective),
    body: (chain: TradeChain | null, v: StructureView | null, paths) => <section aria-label="Posición abierta"><h2 className="dk-title">{deskName(x.structure)} {strikesOf(x.legs)}<span>Vence {Array.from(new Set(x.legs.map(l => l.expiration))).map(e => day(e)).join(' y ')}, {num(x.currentDte, 0)} días hoy</span></h2><p className="dk-line dk-tags"><WayTag structure={x.structure}/><Tag kind="order">Abierta</Tag></p>
      {p.late && !p.late.ackAt && <p role="alert" className="dk-warn">{lateText(p)} <Button compact disabled={!!busy || !!frozen} onClick={more.onLateSeen}>Entendido</Button></p>}
      {p.alerts?.map(a => <p role="alert" key={a.id} className="dk-warn">{a.text}</p>)}
      {p.exitDueSince && <p role="alert" className="dk-warn">Llegó la fecha de salida ({day(p.exitDueSince)}). La posición sigue abierta.</p>}
      <div className="dk-big"><Fig label={stale ? 'P&L sin actualizar' : 'P&L neto'} value={pnl == null ? '—' : usd(pnl, 0, true)} cls={tone(pnl)}/><Fig label={closeName(x.entryCredit, stale)} value={x.lastSpreadValue == null || x.valuationProblems?.length ? '—' : num(Math.abs(x.lastSpreadValue))}/><Fig {...toShort(x.legs, spot)}/></div>
      <p className="dk-source"><Status tone={stale ? 'warning' : 'ok'}>{info?.priceSource ?? 'Fuente sin informar'} · {!x.lastValuedAt ? 'todavía sin valuar' : <>{stamp(x.lastValuedAt)}{!p.quotedAt ? ' · hora de cotización sin informar' : clock(p.quotedAt) === clock(x.lastValuedAt) ? '' : ` · cotización de las ${clock(p.quotedAt)}`}</>}</Status>{x.valuationProblems?.length ? <span>{x.valuationProblems.join(' ')}</span> : null}</p>
      <HoldNow hold={paths.data?.cases.find(c => c.hold)?.hold ?? null} busy={paths.busy} error={paths.error} retry={paths.retry}/>
      {more.datesMissing && <p className="dk-warn" role="status">{more.datesMissing}</p>}
      {beyondMax(pnl, info?.riskUsd) && <p className="dk-warn">{beyondMax(pnl, info?.riskUsd)}</p>}
      <Exits p={p} paper={paper}/>
      {more.onAdvance && <Advance p={p} busy={busy} frozen={frozen} onAdvance={more.onAdvance}/>}
      {(sl => deadStop(sl, x.maxRisk) && <Note title={DEAD}>{deadStopText(sl!)}</Note>)(exitsOf(x.entryCredit, paper.limits, p.costs?.totalUsd ?? 0).slNet)}
      <div className="dk-grid4"><Fig label={p.estimatedEntry ? 'Entrada est.' : 'Entrada'} value={num(x.entryCredit, 2, true)}/><Fig wide label="Pérdida máx. al vencer" value={num(-(info?.riskUsd ?? x.maxRisk), 0)}/><Fig label="Abierta" value={`${day(x.entryAt)} ${clock(x.entryAt)}`}/>
        <Fig label="Delta" value={num(v?.greeks?.delta, 1)}/><Fig label="Gamma" value={num(v?.greeks?.gamma)}/><Fig label="Theta/día" value={num(v?.greeks?.thetaPerDay, 2, true)}/><Fig label="Vega" value={num(v?.greeks?.vegaPerVolPoint, 1)}/></div>
      <LegsTable legs={x.legs} chain={chain}/>
      <Watch p={p} paper={paper} spot={spot}/></section>,
    actions: <CloseAction key={x.positionId} paper={paper} p={p} frozen={frozen} busy={busy} onClose={onClose}/> };
}
