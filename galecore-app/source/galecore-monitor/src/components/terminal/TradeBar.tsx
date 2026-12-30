import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, EyeOff, Minus, Plus, X } from 'lucide-react';
import { CloseOk, paperApi, PaperPosition } from '../../api/trade';
import { Button } from '../common/Button';
import { MenuButton, MenuItem } from '../common/ContextMenu';
import { exitsOf, LegsTable, strikesOf } from '../trade/Desk';
import { deadStop, NoExit, RoundTrip } from '../trade/DeskMeasures';
import { HoldNow, usePaths } from '../trade/DeskPaths';
import { beyondMax, closeBlock, ticketBlock } from '../trade/PaperPanel';
import { TwoStep, useAsking } from '../trade/TwoStep';
import { clock, day, exitText, num, stamp, tone } from '../trade/format';
import { legLabel, strikeText, structureLabel } from './ideas';
import { atExit } from './outcome';
import type { Book } from './useBook';
import { OLD_MS, Subscribe, useLegQuotes } from './useLegQuotes';
import type { Active } from './useSubject';

const DETAIL = 'galecore:trade:detalle';
const readDetail = () => { try { return localStorage.getItem(DETAIL) === '1'; } catch { return false; } };
/** Cuánto se queda a la vista «Vendida» y «Cerrada». */
export const FILLED_MS = 4000, CLOSED_MS = 8000;
const Fact = ({ name, value, cls, sub }: { name: string; value: React.ReactNode; cls?: string; sub?: React.ReactNode }) => <span className="tm-fact"><small>{name}</small><b className={cls?.trim()}>{value}{sub && <i>{sub}</i>}</b></span>;
const way = (credit: number) => credit >= 0 ? 'crédito' : 'débito';
const since = (from: string, now: number) => { const s = Math.max(0, Math.round((now - Date.parse(from)) / 1000)); return `hace ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const Price = ({ name, value, sub, less, more, busy }: { name: string; value: number | null; sub?: React.ReactNode; less?: () => void; more?: () => void; busy?: boolean }) =>
  <span className="tm-price"><button type="button" aria-label="Bajar el precio" disabled={!less || busy} onClick={less}><Minus size={14}/></button>
    <Fact name={name} value={value == null ? '—' : num(value)} sub={sub}/><button type="button" aria-label="Subir el precio" disabled={!more || busy} onClick={more}><Plus size={14}/></button></span>;

/**
 * El paso que confirma, en la misma barra. «Volver» queda donde estaba el botón tocado y el que confirma no responde hasta pasados 0,7 s:
 * un doble clic no llega. Escape vuelve. La `key` cambia con el precio y con lo que hay que aceptar: se arma de nuevo.
 */
function Confirm({ label, onConfirm, onBack, escape, disabled, pending, backOff }: { label: string; onConfirm: () => void; onBack: () => void; /** Con un cierre que preparó el sistema, Escape no lo descarta. */ escape: boolean; disabled: boolean; pending: boolean; backOff: boolean }) {
  const armed = useAsking(true, () => { if (escape && !backOff) onBack(); });
  return <><Button variant="primary" pending={pending} disabled={!armed || disabled || pending} onClick={() => { if (armed) onConfirm(); }}>{label}</Button>
    <Button className="tm-order-back" disabled={backOff || pending} onClick={e => { if (e.detail < 2) onBack(); /* el segundo clic de un doble clic no cuenta */ }}>Volver</Button></>;
}

/** «Ejecutada» y «cerrada» se dicen una vez, cuando pasan con la pantalla abierta. */
function useFlash(book: Book) {
  const open = book.paper?.book.open ?? null, id = open?.position.positionId ?? '', loaded = !!book.paper, came = useRef<string | null>(null);
  const [flash, set] = useState<{ kind: 'ejecutada' | 'cerrada'; p: PaperPosition } | null>(null), closed = book.paper?.book.closed;
  useEffect(() => {
    if (!loaded) return; const before = came.current; came.current = id; if (before == null || before === id) return;
    const gone = closed?.find(c => c.position.positionId === before);
    set(open ? { kind: 'ejecutada', p: open } : gone ? { kind: 'cerrada', p: gone } : null);
  }, [loaded, id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!flash) return; const t = window.setTimeout(() => set(null), flash.kind === 'ejecutada' ? FILLED_MS : CLOSED_MS); return () => window.clearTimeout(t); }, [flash]);
  return flash;
}

export interface TradeBarProps {
  book: Book; active: Active; feed: Subscribe; spot: number;
  /** Lo que se hace con la idea o la posición desde «Detalle». */ more: MenuItem[];
  onStep: (i: number, dir: 1 | -1) => void; onDrop: (i: number) => void; onClose: () => void; onResult: () => void; onHide?: () => void;
  /** El precio elegido para la idea; null: el de ahora. */ onPrice: (credit: number | null) => void; onSend: () => void; onBack: () => void; onFix: () => void;
}

/** La barra de abajo es la orden: armada, confirmar, esperando, ejecutada, posición, cerrar y cerrada. */
export function TradeBar({ book, active: a, feed, spot, more, onStep, onDrop, onClose, onResult, onHide, onPrice, onSend, onBack, onFix }: TradeBarProps) {
  const paper = book.paper, s = a.subject, flash = useFlash(book), pending = paper?.book.pending ?? null, ticket = paper?.book.ticket ?? null, open = paper?.book.open ?? null;
  const [detail, setDetail] = useState(readDetail), [now, setNow] = useState(Date.now);
  const toggle = () => setDetail(v => { try { localStorage.setItem(DETAIL, v ? '' : '1'); } catch { /* sin guardado */ } return !v; });
  useEffect(() => { if (!pending) return; setNow(Date.now()); const t = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(t); }, [pending?.ref]); // eslint-disable-line react-hooks/exhaustive-deps

  const step = pending ? 'esperando' : ticket ? 'confirmar' : flash ? flash.kind : s?.kind === 'idea' && a.legs.length ? 'armada' : s?.kind === 'posicion' && open ? 'posicion' : null;
  const paths = usePaths({ structures: [], includeOpen: true }, detail && step === 'posicion' ? 'abierta|' + open!.position.positionId : '', book.state?.generatedAt ?? '');
  const live = useLegQuotes(step === 'armada' || step === 'confirmar' || step === 'posicion' ? a.legs : [], a.chain, feed);
  // El precio en vivo es para mirar; la hora sale sólo cuando es viejo.
  const aside = (value: number) => live!.old ? `${num(value)} de las ${clock(new Date(live!.at).toISOString())}` : `ahora ${num(value)}`;
  const oldChain = a.chain?.asOf && Date.now() - Date.parse(a.chain.asOf) > OLD_MS ? `de las ${clock(a.chain.asOf)}` : null;
  if (!paper && step !== 'armada') return null;
  if (!step) return null;

  const x = open?.position, info = paper?.openState, stale = !info || info.valuationStale || x?.unrealizedPnl == null;
  const debit = x && x.lastSpreadValue != null && !x.valuationProblems?.length ? x.lastSpreadValue : null;
  const exits = x && paper ? exitsOf(x.entryCredit, paper.limits, x.unrealizedPnl != null && debit != null ? (x.entryCredit - debit) * 100 - x.unrealizedPnl : open!.costs?.totalUsd ?? 0) : null;
  const toTarget = stale || !exits ? null : exits.tpNet - x!.unrealizedPnl!, toStop = stale || exits?.slNet == null ? null : x!.unrealizedPnl! - exits.slNet;
  const name = (structure: string, legs: { type: string; strike: number }[], expiration: string, sub: React.ReactNode) => <div className="tm-bar-name"><b>{structureLabel(structure)}</b><span>{sub ?? `${strikesOf(legs)} · ${day(expiration)}`}</span></div>;
  const destination = (id: string) => id === 'simulado' ? 'Simulación local' : paper?.brokers.find(b => b.id === id)?.name ?? id;
  const detailButton = <Button variant="ghost" aria-expanded={detail} onClick={toggle} icon={detail ? <ChevronDown size={16}/> : <ChevronUp size={16}/>}>Detalle</Button>;

  let label = '', row: React.ReactNode = null, line: React.ReactNode = null, body: React.ReactNode = null;
  if (step === 'armada') {
    const v = a.view, limits = book.limits, loss = a.risk ?? (a.several ? a.measured.seen?.risk.maxLossUsd ?? null : null), over = a.risk != null && limits != null && a.risk > limits.maxLossUsd;
    const why = a.why || book.blocked, price = v ? Math.abs(v.credit) : null, sign = (v?.credit ?? 1) < 0 ? -1 : 1, move = (d: number) => v && price != null && price + d > 0.004 ? () => onPrice(sign * Math.round((price + d) * 100) / 100) : undefined;
    label = 'Idea al frente'; line = book.analysisOnly ? a.why : why;
    row = <>{name(a.structure, a.legs, a.expiration, `${a.expirations.map(e => day(e)).join(' y ')} · ${a.dte} días`)}
      <div className="tm-legs">{a.legs.map((l, i) => <span key={i} className={`tm-leg ${l.type} ${l.side === 'SELL' ? 'sold' : 'bought'}`}><button type="button" aria-label={`${legLabel(l)}: bajar strike`} onClick={() => onStep(i, -1)}><Minus size={12}/></button>{legLabel(l)}{a.several && <em>{day(l.expiration)}</em>}
        <button type="button" aria-label={`${legLabel(l)}: subir strike`} onClick={() => onStep(i, 1)}><Plus size={12}/></button><button type="button" aria-label={`Sacar ${l.side === 'SELL' ? 'venta' : 'compra'} ${l.type === 'C' ? 'call' : 'put'} ${strikeText(l.strike)}`} onClick={() => onDrop(i)}><X size={12}/></button></span>)}</div>
      <div className={'tm-facts' + (a.building ? ' busy' : '')}><Fact name="Cantidad" value="1"/>
        <Price name={v ? v.credit >= 0 ? 'Cobrás' : 'Pagás' : 'Precio'} value={price} busy={a.building} less={move(-0.01)} more={move(0.01)} sub={live ? aside(Math.abs(live.credit)) : oldChain}/>
        <Fact name="Riesgo" value={loss == null ? '—' : num(-loss, 0)} cls="neg" sub={over ? `tope ${num(limits!.maxLossUsd, 0)}` : undefined}/>
        <Fact name="Ganás hasta" value={v ? v.maxGain == null ? 'Sin tope' : num(a.gain, 0) : '—'} cls="pos"/></div>
      <div className="tm-bar-end">{book.analysisOnly ? <Button variant="primary" onClick={onResult}>Ver resultado</Button> : <Button variant="primary" pending={book.busy === 'prepare'} disabled={!!why || a.building || !v || !paper || !!book.busy} onClick={onSend}>Revisar orden</Button>}{detailButton}<button type="button" className="tm-icon" aria-label="Sacar la idea del gráfico" onClick={onClose}><X size={16}/></button></div></>;
    if (detail) {
      const same = atExit(a.outcome, 0);
      body = <>{a.chain && <LegsTable legs={a.legs} chain={a.chain} quoted={v?.legs}/>}
        {v && <div className="tm-facts"><Fact name="Delta" value={num(v.greeks?.delta, 1)}/><Fact name="Theta/día" value={num(v.greeks?.thetaPerDay, 2, true)}/><Fact name="Vega" value={num(v.greeks?.vegaPerVolPoint, 1)}/>
          <Fact name="Ida y vuelta estimada" value={num(v.cost?.totalUsd ?? a.measured.seen?.roundTripUsd, 0)}/><Fact name="Se equilibra en" value={v.breakevens.map(b => num(b, 1)).join(' / ') || '—'}/>
          {a.exits && <><Fact name="Objetivo" value={num(a.exits.tpNet, 0, true)}/><Fact name="Stop" value={num(a.exits.slNet, 0, true)}/></>}
          {a.exitOn && <Fact name="Salida" value={day(a.exitOn)} sub={same == null ? undefined : `${num(same, 0, true)} si SPY no cambia`}/>}</div>}</>;
    }
  } else if (step === 'confirmar') {
    const t = ticket!, v = t.structure, status = paper!.ticketState, opening = t.kind === 'open', price = Math.abs(v.credit), reason = book.frozen || (status?.expired ? 'La orden venció. Volvé y enviala de nuevo.' : ticketBlock(paper!, t));
    const ok: CloseOk = { width: !!status?.needsWidthOk, stale: !!status?.needsStaleOk }, unusual = ok.width || ok.stale, range = status?.limitRange, sign = v.credit < 0 ? -1 : 1;
    // Abrir un crédito se vende; cerrarlo se compra. El signo es el de la orden.
    const verb = v.credit >= 0 ? 'Vender' : 'Comprar';
    const move = (d: number) => { const next = sign * Math.round((price + d) * 100) / 100; return range && next >= range.min - 1e-9 && next <= range.max + 1e-9 ? () => { book.write('limit', () => paperApi.limit(t.id, next)); } : undefined; };
    const legs = opening || !open ? v.legs : open.position.legs, send = `${opening ? 'Enviar' : 'Cerrar'} a ${num(price)}${unusual ? ' igualmente' : ''}`;
    label = opening ? 'Confirmar orden' : 'Confirmar cierre';
    line = reason || [status?.warning, ...(status?.cost?.warnings ?? [])].filter(Boolean).join(' ');
    row = <>{name(open && !opening ? open.position.structure : v.structure, legs, v.expiration, undefined)}
      {opening ? <p className="tm-say">{verb} 1 · {way(v.credit)} {num(price)} · riesgo {num(v.maxLoss + v.costs, 0)} USD · {destination(t.broker)}</p>
        : <><p className="tm-say">{verb} para cerrar · resultado estimado <b className={tone(status?.closeResultUsd).trim()}>{num(status?.closeResultUsd, 0, true)} USD</b> · {destination(t.broker)}</p>
          <Price name="Límite" value={price} busy={!!book.busy || !!book.frozen} less={move(-(range?.step ?? 0.01))} more={move(range?.step ?? 0.01)} sub={live ? aside(Math.abs(live.credit)) : v.credit >= 0 ? 'cobrás' : 'pagás'}/></>}
      <div className="tm-bar-end"><Confirm key={[t.id, v.credit, ok.width, ok.stale].join()} label={send} disabled={!!reason || (!!book.busy && book.busy !== 'confirm')} pending={book.busy === 'confirm'} backOff={!!book.frozen || !!book.busy}
        escape={opening || !t.reason || t.reason === 'MANUAL'} onBack={onBack} onConfirm={() => { book.write('confirm', () => paperApi.confirm(t.id, ok)); }}/>{detailButton}</div></>;
    if (detail) body = <><LegsTable legs={v.legs} chain={null} quoted={v.legs}/><RoundTrip cost={status?.cost} target={opening ? exitsOf(v.credit, paper!.limits, v.costs).tpNet : null}/>
      {opening && <NoExit legs={v.legs.map(l => ({ side: l.side, quantity: 1, multiplier: 100, type: l.type[0] === 'C' ? 'CALL' as const : 'PUT' as const, strike: l.strike, expiration: v.expiration }))} id={t.id} stopNet={exitsOf(v.credit, paper!.limits, v.costs).slNet}/>}
      {status?.exitPlan && <p className="dk-line">{exitText(status.exitPlan)}</p>}</>;
  } else if (step === 'esperando') {
    const p = pending!, v = p.structure, price = v?.credit ?? paper!.pendingState?.limitCredit, cancel = paper!.capabilities?.cancel, opening = p.kind === 'open';
    const state = p.state === 'unknown' ? 'En duda, sin reenvío' : p.state === 'partial' ? 'Ejecutada en parte' : p.cancelAskedAt ? 'Cancelando' : 'Esperando';
    label = 'Orden enviada';
    line = p.state === 'partial' ? 'Revisá las patas ejecutadas en TWS y resolvé la diferencia allí.' : p.state === 'unknown' ? 'No se sabe si se ejecutó. No la mandes de nuevo.' : p.cancelAskedAt ? 'Cancelación pedida: falta que IBKR la confirme.' : !cancel?.can ? cancel?.why : '';
    row = <>{v ? name(v.structure, v.legs, v.expiration, undefined) : <div className="tm-bar-name"><b>{opening ? 'Apertura' : 'Cierre'}</b></div>}
      <p className="tm-say" role="status"><i className={'tm-dot ' + p.state}/>{opening ? '' : 'Cierre · '}{state} · {price == null ? '—' : num(Math.abs(price))} · {since(p.sentAt, now)}</p>
      <div className="tm-bar-end">{p.state === 'unknown' && <Button variant="primary" onClick={onFix}>Destrabar</Button>}
        {!p.cancelAskedAt && p.state !== 'partial' && <TwoStep key={p.ref} primary={false} label="Cancelar" confirm="Sí, cancelar la orden" pending={book.busy === 'cancel'} disabled={!cancel?.can || !!book.frozen || (!!book.busy && book.busy !== 'cancel')} onConfirm={() => { book.repair({ kind: 'cancel', ref: p.ref }); }}/>}</div></>;
  } else if (step === 'ejecutada' || step === 'cerrada') {
    const p = flash!.p.position;
    label = step === 'ejecutada' ? 'Orden ejecutada' : 'Posición cerrada';
    row = <>{name(p.structure, p.legs, p.legs[0]?.expiration ?? '', undefined)}<p className="tm-say tm-done" role="status">✓ {step === 'ejecutada' ? `${p.entryCredit >= 0 ? 'Vendida' : 'Comprada'} a ${num(Math.abs(p.entryCredit))}`
      : p.realizedPnl == null ? 'Cerrada · falta el precio' : <>Cerrada · <b className={tone(p.realizedPnl).trim()}>{num(p.realizedPnl, 0, true)} USD</b></>}</p></>;
  } else {
    const p = open!, v = x!, expiration = v.legs[0]?.expiration ?? '', reason = book.frozen || closeBlock(paper!, p), dead = info?.stopReviewRequired ?? deadStop(exits?.slNet, v.maxRisk);
    label = 'Posición abierta';
    line = [reason, p.exitDueSince ? `Llegó la fecha de salida (${day(p.exitDueSince)}).` : '', dead ? 'El stop no protege. Revisá la posición. Sólo podés preparar un cierre manual.' : ''].filter(Boolean).join(' ');
    row = <>{name(v.structure, v.legs, expiration, `${day(expiration)} · ${v.currentDte} días`)}
      <div className="tm-legs">{a.legs.map((l, i) => <span key={i} className={`tm-leg ${l.type} ${l.side === 'SELL' ? 'sold' : 'bought'}`}>{legLabel(l)}</span>)}</div>
      <div className="tm-facts"><Fact name={stale ? 'Resultado sin actualizar' : 'Resultado'} value={num(v.unrealizedPnl, 0, true)} cls={tone(v.unrealizedPnl)} sub={v.lastValuedAt && (stale || Date.now() - Date.parse(v.lastValuedAt) > OLD_MS) ? stamp(v.lastValuedAt) : null}/>
        {live && <Fact name={v.entryCredit >= 0 ? 'Cerrar cuesta' : 'Cerrar paga'} value={num(Math.abs(live.credit))} sub={live.old ? `de las ${clock(new Date(live.at).toISOString())}` : 'en vivo'}/>}
        <Fact name="Falta al objetivo" value={toTarget == null ? '—' : toTarget <= 0 ? 'Llegó' : num(toTarget, 0)} cls={toTarget != null && toTarget <= 0 ? 'pos' : ''}/>
        <Fact name="Falta al stop" value={dead ? 'Revisar' : toStop == null ? '—' : toStop <= 0 ? 'Llegó' : num(toStop, 0)} cls={toStop != null && toStop <= 0 ? 'neg' : ''}/></div>
      <div className="tm-bar-end">{onHide && <Button variant="ghost" icon={<EyeOff size={16}/>} onClick={onHide}>Ocultar</Button>}
        <Button variant="primary" pending={book.busy === 'close'} disabled={!!reason || !!book.busy} onClick={e => { if (e.detail < 2) book.write('close', () => paperApi.close(v.positionId)); }}>Preparar cierre</Button>{detailButton}</div></>;
    if (detail) {
      const g = a.view?.greeks;
      body = <><LegsTable legs={v.legs} chain={a.chain}/>
        <div className="tm-facts"><Fact name={p.estimatedEntry ? 'Entrada estimada' : 'Entrada'} value={num(v.entryCredit, 2, true)} sub={`${day(v.entryAt)} ${clock(v.entryAt)}`}/><Fact name={v.entryCredit >= 0 ? 'Cerrar cuesta' : 'Cerrar paga'} value={debit == null ? '—' : num(Math.abs(debit))}/>
          <Fact name="Podés perder" value={num(-(info?.riskUsd ?? v.maxRisk), 0)} cls="neg"/><Fact name="Comisiones" value={num(p.costs?.totalUsd, 2)}/>
          <Fact name="Delta" value={num(g?.delta, 1)}/><Fact name="Theta/día" value={num(g?.thetaPerDay, 2, true)}/><Fact name="Vega" value={num(g?.vegaPerVolPoint, 1)}/>
          {p.exitPlan?.effective && <Fact name="Salida" value={day(p.exitPlan.effective)}/>}</div>
        <HoldNow hold={paths.data?.cases.find(c => c.hold)?.hold ?? null} busy={paths.busy} error={paths.error} retry={paths.retry}/>
        {beyondMax(v.unrealizedPnl, info?.riskUsd) && <p className="dk-warn">{beyondMax(v.unrealizedPnl, info?.riskUsd)}</p>}
        <p className="dk-line">{info?.priceSource ?? 'Fuente sin informar'}{v.valuationProblems?.length ? ` · ${v.valuationProblems.join(' ')}` : ''}{Number.isFinite(spot) ? ` · SPY ${num(spot)}` : ''}</p></>;
    }
  }
  const extras = detail && (step === 'armada' || step === 'posicion') && <div className="tm-detail-actions">{!a.several && <Button compact variant="ghost" onClick={onResult}>Resultado</Button>}{more.length > 0 && <MenuButton items={more} label="Más acciones"/>}</div>;
  return <section className={'tm-bar ' + step} aria-label={label} aria-busy={a.building}>
    {body && <div className="tm-detail">{extras}{body}</div>}
    <div className="tm-bar-row">{row}</div>
    {line && <p className="tm-bar-why" role="alert">{line}</p>}
  </section>;
}
