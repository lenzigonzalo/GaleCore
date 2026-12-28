import React, { useState } from 'react';
import { Button } from '../common/Button';
import { Status } from '../common/Status';
import type { Paper, PaperPosition, PaperTicket, StructureView, TradeChain } from '../../api/trade';
import { deskName, DeskFocus, exitsOf, Fig, LegsTable, netted, strikesOf, toShort } from './Desk';
import { Checks, closeBlock, ticketBlock } from './PaperPanel';
import { clock, day, EXIT, num, tone, usd } from './format';

const place = (id: string, paper: Paper) => id === 'simulado' ? 'Simulación local' : paper.brokers.find(b => b.id === id)?.name ?? id;

/** La orden preparada: sale sólo con este botón. Las reglas para habilitarlo son las del libro. */
export function ticketFocus(t: PaperTicket, paper: Paper, frozen: string, busy: string, confirm: () => void, discard: () => void): DeskFocus {
  const s = t.structure, status = paper.ticketState, reason = frozen || ticketBlock(paper, t), open = t.kind === 'open', exits = open ? exitsOf(s.credit, paper.limits, s.costs) : null;
  // En un cierre se dibuja la posición que se va a cerrar, no las patas invertidas de la orden.
  const held = !open && paper.book.open ? paper.book.open.position : null;
  return { structure: held?.structure ?? s.structure, legs: held?.legs ?? s.legs, expiration: s.expiration, dte: s.dte, credit: held?.entryCredit ?? s.credit,
    body: (chain: TradeChain | null) => <section aria-label="Orden preparada"><h2 className="dk-title">{open ? 'Orden preparada' : 'Cierre preparado'}<span>{status?.expired ? 'Vencida' : `Vence ${clock(t.expiresAt)} ARG`}</span></h2>
      <div className="dk-big"><Fig label={`Límite ${s.credit >= 0 ? 'crédito' : 'débito'}`} value={num(Math.abs(s.credit))}/>{open ? <><Fig label="Máx. pérdida" value={num(-(s.maxLoss + s.costs), 0)} cls="neg"/><Fig label="Máx. ganancia" value={s.maxGain == null ? '—' : num(s.maxGain - s.costs, 0)} cls="pos"/></> : <Fig label="Motivo" value={EXIT[t.reason ?? ''] ?? 'Cierre'}/>}</div>
      <LegsTable legs={s.legs} chain={chain} quoted={s.legs}/>
      {exits && <div className="dk-grid4"><Fig wide label="Break-even" value={netted(s).breakevens.map(b => num(b, 1)).join(' / ') || '—'}/><Fig label="Take profit" value={num(Math.abs(exits.tp))} sub={num(exits.tpNet, 0, true)}/><Fig label="Stop loss" value={exits.sl == null ? '—' : num(Math.abs(exits.sl))} sub={exits.slNet == null ? undefined : num(exits.slNet, 0, true)}/></div>}
      {t.thesis.summary && <dl className="dk-thesis"><dt>Tesis</dt><dd>{t.thesis.summary}</dd><dt>Invalidación</dt><dd>{t.thesis.invalidIf}</dd></dl>}
      {t.checks.length > 0 && <details className="dk-checks" open={!status?.canConfirm}><summary>Controles · {t.checks.filter(c => c.ok).length} de {t.checks.length}</summary><Checks checks={t.checks}/></details>}</section>,
    actions: <><p className="dk-order"><b>1 {deskName(s.structure)} {strikesOf(s.legs)}</b><span>{day(s.expiration, true)} · límite {num(s.credit, 2, true)} · {place(t.broker, paper)}</span></p>
      <div className="dk-buttons"><Button disabled={!!busy || !!frozen} onClick={discard}>Descartar</Button><Button variant="primary" pending={busy === 'confirm'} disabled={!!busy || !!reason} onClick={confirm}>{t.broker === 'simulado' ? 'Simular orden' : 'Enviar a IBKR Paper'}</Button></div>
      {reason && <p className="dk-foot neg">{reason}</p>}</> };
}

function CloseAction({ paper, p, frozen, busy, onClose }: { paper: Paper; p: PaperPosition; frozen: string; busy: string; onClose: () => void }) {
  const [sure, setSure] = useState(false), local = p.broker === 'simulado', reason = frozen || closeBlock(paper, p);
  return <><p className="dk-order"><b>{place(p.broker, paper)}</b><span>{p.orderRef}</span></p><div className="dk-buttons">{sure && !reason ? <><Button disabled={!!busy} onClick={() => setSure(false)}>Volver</Button><Button variant="primary" pending={busy === 'close'} disabled={!!busy} onClick={onClose}>{local ? 'Confirmar cierre' : 'Preparar cierre'}</Button></>
    : <Button disabled={!!busy || !!reason} onClick={() => setSure(true)}>Cerrar posición</Button>}</div>{reason && <p className="dk-foot neg">{reason}</p>}</>;
}

function Exits({ p, paper }: { p: PaperPosition; paper: Paper }) {
  const x = p.position, now = x.lastSpreadValue, costs = x.unrealizedPnl != null && now != null ? (x.entryCredit - now) * 100 - x.unrealizedPnl : 0, e = exitsOf(x.entryCredit, paper.limits, costs);
  const rows: [string, number | null, number | null, boolean][] = [['Take profit', e.tp, e.tpNet, now != null && now <= e.tp], ['Stop loss', e.sl, e.slNet, now != null && e.sl != null && now >= e.sl]];
  return <table className="dk-table"><thead><tr><th>Salida</th><th>Cierre</th><th>P&L neto</th><th>Falta</th></tr></thead><tbody>{rows.map(([name, at, net, hit]) => <tr key={name}><td>{name}</td><td>{at == null ? '—' : num(Math.abs(at))}</td><td className={tone(net).trim()}>{num(net, 0, true)}</td><td>{hit ? <b className="neg">Alcanzada</b> : now == null || at == null ? '—' : num(Math.abs(at - now))}</td></tr>)}
    <tr><td>{paper.limits.exitDte} DTE</td><td>—</td><td>—</td><td>{x.currentDte == null ? '—' : x.currentDte <= paper.limits.exitDte ? <b className="neg">Alcanzada</b> : `${x.currentDte - paper.limits.exitDte} d`}</td></tr></tbody></table>;
}

/** La posición como la informa el destino, con lo que cuesta cerrarla y lo que falta para cada salida. */
export function positionFocus(p: PaperPosition, paper: Paper, spot: number, frozen: string, busy: string, onClose: () => void): DeskFocus {
  const x = p.position, info = paper.openState, pnl = x.unrealizedPnl, expiration = x.legs[0]?.expiration ?? null;
  const stale = !info || info.valuationStale || pnl == null;
  return { reviewable: true, structure: x.structure, legs: x.legs, expiration, dte: x.currentDte ?? 0, credit: x.entryCredit,
    body: (chain: TradeChain | null, v: StructureView | null) => <section aria-label="Posición abierta"><h2 className="dk-title">{deskName(x.structure)} {strikesOf(x.legs)}<span>{day(expiration)} · {num(x.currentDte, 0)} DTE</span></h2>
      {p.alerts?.map(a => <p role="alert" key={a.id} className="dk-warn">{a.text}</p>)}
      <div className="dk-big"><Fig label={stale ? 'P&L sin actualizar' : 'P&L neto'} value={pnl == null ? '—' : usd(pnl, 0, true)} cls={tone(pnl)}/><Fig label="Cerrar ahora" value={x.lastSpreadValue == null ? '—' : num(Math.abs(x.lastSpreadValue))}/><Fig label="A strike corto" {...toShort(x.legs, spot)}/></div>
      <p className="dk-source"><Status tone={stale ? 'warning' : 'ok'}>{info?.priceSource ?? 'Fuente sin informar'} · {x.lastValuedAt ? clock(x.lastValuedAt) + ' ARG' : 'sin hora'}</Status>{x.valuationProblems?.length ? <span>{x.valuationProblems.join(' ')}</span> : null}</p>
      <Exits p={p} paper={paper}/>
      <div className="dk-grid4"><Fig label={p.estimatedEntry ? 'Entrada est.' : 'Entrada'} value={num(x.entryCredit, 2, true)}/><Fig label="Riesgo" value={num(info?.riskUsd ?? x.maxRisk, 0)}/><Fig wide label="Abierta" value={`${day(x.entryAt)} ${clock(x.entryAt)}`}/>
        <Fig label="Delta" value={num(v?.greeks?.delta, 1)}/><Fig label="Gamma" value={num(v?.greeks?.gamma)}/><Fig label="Theta/día" value={num(v?.greeks?.thetaPerDay, 2, true)}/><Fig label="Vega" value={num(v?.greeks?.vegaPerVolPoint, 1)}/></div>
      <LegsTable legs={x.legs} chain={chain}/>
      <dl className="dk-thesis"><dt>Tesis</dt><dd>{p.thesis.summary}</dd><dt>Invalidación</dt><dd>{p.thesis.invalidIf}</dd></dl></section>,
    actions: <CloseAction key={x.positionId} paper={paper} p={p} frozen={frozen} busy={busy} onClose={onClose}/> };
}
