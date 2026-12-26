import React, { useState } from 'react';
import { Button } from '../common/Button';
import type { Paper, Practice, PracticePosition, StructureView, TradeChain } from '../../api/trade';
import { deskName, DeskFocus, exitsOf, Fig, LegsTable, strikesOf, toShort } from './Desk';
import { EXIT, num, tone, usd } from './format';

const date = (d: string | null) => d ? new Date(d + 'T12:00:00').toLocaleDateString('es-AR', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';

/** El tiempo de la práctica: avanzar ruedas, terminar y revelar, o sortear otra. Las fechas quedan ocultas hasta revelar. */
export function PracticeBar({ practice: p, busy, onAdvance, onReveal, onNew }: { practice: Practice; busy: string; onAdvance: (days: number) => void; onReveal: () => void; onNew: () => void }) {
  return <div className="dk-time"><b>{p.revealed ? `${date(p.startDate)} – ${date(p.date)}` : p.day === 0 ? 'Rueda sorteada' : `Rueda +${p.day}`}</b>{p.result != null && !(p.position && p.position.pnl == null) && <b className={'num' + tone(p.result)}>{usd(p.result, 0, true)}</b>}<span/>
    {!p.revealed && <><Button compact pending={busy === 'advance1'} disabled={!!busy || p.atEnd} onClick={() => onAdvance(1)}>+1 rueda</Button><Button compact pending={busy === 'advance5'} disabled={!!busy || p.atEnd} onClick={() => onAdvance(5)}>+5</Button><Button compact variant="ghost" pending={busy === 'reveal'} disabled={!!busy} onClick={onReveal}>Revelar</Button></>}
    {p.revealed && <Button compact variant="primary" pending={busy === 'new'} disabled={!!busy} onClick={onNew}>Otra rueda</Button>}</div>;
}

/** Lo decidido hasta acá y la nota para dejar anotado que no se opera. */
export function PracticeLog({ practice: p, busy, onPass, onNew, onList }: { practice: Practice; busy: string; onPass: (note: string) => Promise<boolean>; onList: () => void; onNew: () => void }) {
  const [note, setNote] = useState('');
  return <div className="dk-log">{p.closed.length > 0 && <table className="dk-table"><thead><tr><th>Cerradas</th><th>Salida</th><th>P&L neto</th></tr></thead><tbody>{p.closed.map((c, i) => <tr key={i}><td>{deskName(c.structure)} {strikesOf(c.legs)}</td><td>{EXIT[c.exitReason ?? ''] ?? '—'}</td><td className={tone(c.pnl).trim()}>{num(c.pnl, 0, true)}</td></tr>)}</tbody></table>}
    {p.steps.length > 0 && <details><summary>Decisiones · {p.steps.length}</summary><ol className="tr-steps">{p.steps.map((s, i) => <li key={i}><b>{s.day === 0 ? 'Inicio' : `Rueda +${s.day}`}</b> {s.action}, SPY {num(s.spot)}{s.pnl != null && `, ${usd(s.pnl, 0, true)}`}{s.note && <q>{s.note}</q>}</li>)}</ol></details>}
    {!p.revealed && !p.position && <details><summary>No operar</summary><div className="dk-pass"><input aria-label="Motivo" placeholder="Motivo" maxLength={600} value={note} onChange={e => setNote(e.target.value)}/><Button compact pending={busy === 'pass'} disabled={!!busy} onClick={() => onPass(note).then(ok => { if (ok) setNote(''); })}>Anotar</Button></div></details>}
    <div className="dk-links">{!p.revealed && <Button compact variant="ghost" pending={busy === 'new'} disabled={!!busy} onClick={onNew}>Sortear otra rueda</Button>}<Button compact variant="ghost" disabled={!!busy} onClick={onList}>Prácticas anteriores</Button></div></div>;
}

function CloseAction({ busy, onClose }: { busy: string; onClose: (note: string) => void }) {
  const [note, setNote] = useState(''), [sure, setSure] = useState(false);
  return sure ? <div className="dk-review"><label>Motivo<input autoFocus maxLength={600} value={note} onChange={e => setNote(e.target.value)}/></label><div><Button disabled={!!busy} onClick={() => setSure(false)}>Volver</Button><Button variant="primary" pending={busy === 'close'} disabled={!!busy} onClick={() => onClose(note)}>Confirmar cierre</Button></div></div>
    : <div className="dk-buttons"><Button disabled={!!busy} onClick={() => setSure(true)}>Cerrar posición</Button></div>;
}

/** La posición de la práctica con el mismo formato que la de Paper. */
export function practiceFocus(p: PracticePosition, revealed: boolean, limits: Paper['limits'], spot: number, busy: string, onClose: (note: string) => void): DeskFocus {
  return { structure: p.structure, legs: p.legs, expiration: null, dte: p.dte, credit: p.credit,
    body: (chain: TradeChain | null, v: StructureView | null) => { const e = v && exitsOf(p.credit, limits, v.costs);
      return <section aria-label="Posición de la práctica"><h2 className="dk-title">{deskName(p.structure)} {strikesOf(p.legs)}<span>{p.dte} DTE</span></h2>
        <div className="dk-big"><Fig label="P&L neto" value={p.pnl == null ? '—' : usd(p.pnl, 0, true)} cls={tone(p.pnl)}/><Fig label="Riesgo" value={num(p.maxRisk, 0)}/><Fig label="A strike corto" {...toShort(p.legs, spot)}/></div>
        {p.problem && <p className="dk-warn">Sin valuar: {p.problem}.</p>}
        <div className="dk-grid4"><Fig label="Entrada" value={num(p.credit, 2, true)}/><Fig label="Take profit" value={e ? num(Math.abs(e.tp)) : '—'} sub={e && num(e.tpNet, 0, true)}/><Fig label="Stop loss" value={e?.sl == null ? '—' : num(Math.abs(e.sl))} sub={e?.slNet == null ? undefined : num(e.slNet, 0, true)}/><Fig label="Salida" value={`${limits.exitDte} DTE`}/>
          <Fig label="Delta" value={num(v?.greeks?.delta, 1)}/><Fig label="Gamma" value={num(v?.greeks?.gamma)}/><Fig label="Theta/día" value={num(v?.greeks?.thetaPerDay, 2, true)}/><Fig label="Vega" value={num(v?.greeks?.vegaPerVolPoint, 1)}/></div>
        <LegsTable legs={p.legs} chain={chain}/></section>; },
    actions: revealed ? undefined : <CloseAction busy={busy} onClose={onClose}/> };
}
