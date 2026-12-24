import React, { useState } from 'react';
import { Button } from '../common/Button';
import { HelpTip } from '../common/HelpTip';
import { EXIT, legText, num, structureName, tone, usd } from './format';
import type { Practice, StructureBody, StructureView } from '../../api/trade';

/** Decidir sobre una rueda histórica sin saber cuál es: abrir (desde Opciones), no operar, avanzar, cerrar y revelar. */
export function PracticePanel({ practice: p, busy, error, onPass, onAdvance, onClose, onReveal, onNew }: {
  practice: Practice; busy: string; error: string; onPass: (note: string) => void; onAdvance: (days: number) => void; onClose: (note: string) => void; onReveal: () => void; onNew: () => void;
}) {
  const [note, setNote] = useState('');
  const send = (f: (n: string) => void) => { f(note); setNote(''); };
  return <section className="tr-practice"><h2>{p.revealed ? `Era el ${date(p.startDate)}` : p.day === 0 ? 'Rueda sorteada' : `${p.day} ${p.day === 1 ? 'rueda' : 'ruedas'} después`}{!p.revealed && <HelpTip term="Rueda sorteada">Las fechas quedan ocultas hasta que reveles. El precio es el real: si reconocés la época, contalo como repaso.</HelpTip>}</h2>
    {p.revealed ? <p>Terminaste el {date(p.date)}. {p.result == null ? 'No operaste.' : <>Resultado: <b className={tone(p.result)}>{usd(p.result, 0, true)}</b>.</>}</p>
      : null}
    {p.position ? <div className="tr-pos"><strong>{structureName(p.position.structure)}</strong><p className="tr-legs">{p.position.legs.map(l => <span key={l.type + l.strike}>{legText(l)}</span>)}</p>
      <p className={'tr-big' + tone(p.position.pnl)}>{p.position.pnl == null ? 'Sin valuar' : usd(p.position.pnl, 0, true)}</p>
      <p className="tr-muted">{p.position.problem ? `Hoy no se pudo valuar: ${p.position.problem}. ` : ''}Quedan {p.position.dte} días. Puede perder {usd(p.position.maxRisk)}.</p></div>
      : !p.revealed && <p>Sin posición. Para abrir una, armala en Opciones.</p>}
    {error && <p className="tr-note warn" role="alert">{error}</p>}
    {!p.revealed && <><div className="tr-decide"><label className="tr-field block">{p.position ? 'Por qué cerrar' : 'Por qué no operar'}<textarea rows={2} maxLength={600} value={note} onChange={e => setNote(e.target.value)}/></label>
      {p.position ? <Button compact pending={busy === 'close'} disabled={!!busy} onClick={() => send(onClose)}>Cerrar posición</Button> : <Button compact pending={busy === 'pass'} disabled={!!busy} onClick={() => send(onPass)}>Anotar que no opero</Button>}</div>
      <h3>Avanzar el tiempo</h3><div className="tr-row"><Button compact variant="primary" pending={busy === 'advance1'} disabled={!!busy || p.atEnd} onClick={() => onAdvance(1)}>1 rueda</Button><Button compact pending={busy === 'advance5'} disabled={!!busy || p.atEnd} onClick={() => onAdvance(5)}>5 ruedas</Button></div></>}
    <div className="tr-row">{!p.revealed && <Button compact variant="ghost" pending={busy === 'reveal'} disabled={!!busy} onClick={onReveal}>Terminar y revelar</Button>}<Button compact variant={p.revealed ? 'primary' : 'ghost'} pending={busy === 'new'} disabled={!!busy} onClick={onNew}>Otra rueda</Button></div>
    {p.closed.length > 0 && <ul className="tr-list">{p.closed.map((c, i) => <li key={i}>{structureName(c.structure)}: <b className={tone(c.pnl)}>{usd(c.pnl, 0, true)}</b>. {EXIT[c.exitReason ?? ''] ?? ''}</li>)}</ul>}
    {p.steps.length > 0 && <details><summary>Lo que hiciste ({p.steps.length})</summary><ol className="tr-steps">{p.steps.map((s, i) => <li key={i}><b>{s.day === 0 ? 'Inicio' : `Rueda ${s.day}`}</b> {s.action}, SPY {num(s.spot)}{s.pnl != null && `, ${usd(s.pnl, 0, true)}`}{s.note && <q>{s.note}</q>}</li>)}</ol></details>}
  </section>;
}
const date = (d: string | null) => d ? new Date(d + 'T12:00:00').toLocaleDateString('es-AR', { day: 'numeric', month: 'long', year: 'numeric' }) : '—';

/** Lo que sigue a armar una estructura en la práctica. */
export function PracticeOpen({ view, body, practice, busy, onOpen }: { view: StructureView; body: StructureBody; practice: Practice; busy: string; onOpen: (b: StructureBody) => void }) {
  const [note, setNote] = useState('');
  const reason = practice.revealed ? 'Esta práctica ya terminó.' : practice.position ? 'Ya hay una posición abierta.' : view.maxLoss + view.costs > 500 ? `Puede perder ${usd(view.maxLoss + view.costs)}; el máximo es 500 USD.` : '';
  return <div className="tr-action"><label className="tr-field block">Por qué<textarea rows={2} maxLength={600} value={note} onChange={e => setNote(e.target.value)} placeholder="Qué ves y qué esperás"/></label>
    <Button variant="primary" pending={busy === 'open'} disabled={!!busy || !!reason} onClick={() => onOpen({ ...body, note })}>Abrir en la práctica</Button>{reason && <p className="tr-note warn">{reason}</p>}</div>;
}
