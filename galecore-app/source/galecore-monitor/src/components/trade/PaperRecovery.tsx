import React, { useState } from 'react';
import type { Paper, PaperPosition, PaperRepair } from '../../api/trade';
import { Button } from '../common/Button';
import { useAsking } from './TwoStep';
import { clock, day, legText, num, structureName } from './format';

export type RepairProps = {
  disabled: boolean; busy: string; error: string;
  repair: (action: PaperRepair) => Promise<boolean>;
};
const labels = {
  cancel: 'Cancelar orden', resolve: 'Destrabar orden', unblock: 'Revisar inconsistencia',
  verify: 'Verificar liquidación', outside: 'Cerrada desde TWS', entry: 'Confirmar precio de entrada', price: 'Cargar resultado',
};

function Review({ kind, target = '', question, position, explanation, disabled, busy, error, repair }: RepairProps & {
  /** La orden o el bloqueo que está a la vista: si cambió, la API lo rechaza. */
  kind: PaperRepair['kind']; target?: string; question?: boolean; position?: PaperPosition; explanation: string;
}) {
  const [editing, edit] = useState(false);
  const [mode, setMode] = useState(position?.estimatedEntry ? 'net' : 'debit');
  const [answer, setAnswer] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [review, setReview] = useState(false);
  const [attempt, setAttempt] = useState('');
  const armed = useAsking(editing && review, () => setReview(false));
  const net = (kind === 'price' && mode === 'net') || (kind === 'unblock' && answer === 'yes');
  const verify = kind === 'verify';
  const numeric = net || verify || kind === 'entry' || kind === 'price' || (kind === 'outside' && !position?.estimatedEntry);
  const label = net ? 'Resultado neto con costos · USD' : verify ? 'Cierre oficial de SPY · USD' :
    kind === 'entry' ? 'Crédito por acción · USD' : 'Débito por acción · USD' + (kind === 'outside' ? ' (opcional)' : '');
  const n = Number(amount.trim().replace(',', '.'));
  const valid = (!question || !!answer) && (!numeric || (kind === 'outside' && !amount.trim()) ||
    (/^[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(amount.trim()) && Number.isFinite(n) && (!verify || n > 0)))
    && (!net || note.trim().length >= 10) && (!verify || note.trim().length >= 5);
  const signature = JSON.stringify([kind, amount, note, answer, mode]);
  const override = attempt === signature && (verify ? error.includes('Revisalo y confirmalo') : net && error.includes('confirmá el resultado'));
  const submit = async () => {
    if (!valid || disabled || busy) return;
    if (!review) { setReview(true); return; }
    if (!armed) return;
    const result = net ? { pnlUsd: n, note: note.trim(), confirm: override } : {};
    let action: PaperRepair;
    switch (kind) {
      case 'price': action = { kind, positionId: position!.position.positionId, ...(net ? result : { debit: n }) }; break;
      case 'verify': action = { kind, spyClose: n, source: note.trim(), confirm: override }; break;
      case 'entry': action = { kind, credit: n }; break;
      case 'outside': action = { kind, positionId: position!.position.positionId, debit: numeric && amount.trim() ? n : undefined }; break;
      case 'unblock': action = { kind, seenAt: target, resultMissing: question ? answer === 'yes' : undefined, ...result }; break;
      default: action = { kind, ref: target };
    }
    setAttempt(signature);
    if (await repair(action)) edit(false);
  };
  if (!editing) return <Button compact disabled={disabled || !!busy} onClick={() => { edit(true); setReview(false); setAttempt(''); }}>{labels[kind]}</Button>;
  return <div className="pp-review">
    <h3>{labels[kind]}</h3><p>{explanation}</p>
    <fieldset disabled={review || disabled || !!busy}>
      {question && <label className="tr-field">¿Falta anotar un resultado?
        <select value={answer} onChange={e => setAnswer(e.target.value)}><option value="">Elegir</option><option value="yes">Sí</option><option value="no">No</option></select>
      </label>}
      {kind === 'price' && !position?.estimatedEntry && <label className="tr-field">Registrar
        <select value={mode} onChange={e => { setMode(e.target.value); setAmount(''); }}>
          <option value="debit">Precio de cierre</option><option value="net">Resultado en dólares</option>
        </select></label>}
      {numeric && <label className="tr-field">{label}<input inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)}/></label>}
      {(net || verify) && <label className="tr-field">{verify ? 'Fuente · 5 a 300 caracteres' : 'Motivo · 10 a 500 caracteres'}
        <input maxLength={verify ? 300 : 500} value={note} onChange={e => setNote(e.target.value)}/></label>}
    </fieldset>
    {review && kind === 'outside' && (!numeric || !amount.trim()) && <p>Quedará sin resultado hasta que lo cargues.</p>}
    {override && <p role="alert">{error}</p>}
    <div className="tr-row">
      {review && <Button compact disabled={!!busy} onClick={() => setReview(false)}>Editar</Button>}
      <Button compact variant="primary" disabled={disabled || !!busy || !valid || (review && !armed)} pending={busy === kind} onClick={submit}>
        {!review ? 'Revisar' : override ? 'Confirmar excepción' : 'Confirmar · ' + labels[kind]}</Button>
      <Button compact disabled={!!busy} onClick={() => edit(false)}>Volver</Button>
    </div>
  </div>;
}

export function Recovery({ paper, ...props }: RepairProps & { paper: Paper }) {
  const { book, capabilities, account } = paper;
  const { pending, blocked, open } = book;
  const hold = open?.settlement;
  const local = book.broker === 'simulado';
  const cancel = capabilities?.cancel;
  const missing = book.closed.filter(c => c.position.realizedPnl == null);
  return <>
    {pending && <section className="pp-attention" key={pending.ref + pending.state}>
      <h2>{pending.kind === 'open' ? 'Apertura' : 'Cierre'} · {pending.state === 'working' ? 'esperando ejecución' : pending.state === 'sending' ? 'enviando' : pending.state === 'received' ? 'recibida, esperando a IBKR' : pending.state === 'partial' ? 'ejecución parcial' : 'sin confirmar'}</h2>
      <p className="num">{pending.ref} · {day(pending.sentAt)} {clock(pending.sentAt)} ARG
        {pending.structure && ' · ' + structureName(pending.structure.structure) + ' · límite ' + num(pending.structure.credit) + ' USD/acción'}</p>
      {pending.structure && <p className="tr-legs">
        {pending.structure.legs.map(l => <span key={l.type+l.strike}>{legText(l)}</span>)}
        <span>{day(pending.structure.expiration,true)}</span>
      </p>}
      {pending.cancelAskedAt && <p>Cancelación solicitada a las {clock(pending.cancelAskedAt)} ARG · falta confirmación.</p>}
      {pending.kind === 'open' && paper.possibleRiskUsd != null && <p>Riesgo posible hasta saber el resultado: {num(paper.possibleRiskUsd, 0)} USD.</p>}
      {pending.state === 'unknown' && <p>Sin reenvío. La cuenta decide si se ejecutó. Destrabe disponible después de dos minutos.</p>}
      {pending.state === 'partial' ? <p>Revisá las patas ejecutadas en TWS. Resolvé la diferencia allí antes de desbloquear.</p> :
        <div className="pp-actions">
          {pending.state === 'unknown' && <Review {...props} kind="resolve" target={pending.ref} disabled={props.disabled || capabilities?.monitor.can === false}
            explanation={'Comprobar ' + pending.ref + ' con el destino. Si no se puede verificar, seguirá pendiente. No se reenvía.'}/>}
          {!pending.cancelAskedAt && <Review {...props} kind="cancel" target={pending.ref} disabled={props.disabled || !cancel?.can}
            explanation={'Pedir la cancelación de ' + pending.ref + '. Si ya se ejecutó, prevalece la ejecución.'}/>}
        </div>}
      {!cancel?.can && pending.state !== 'partial' && <p>{cancel?.why || 'Cancelación sin autorización informada.'}</p>}
    </section>}
    {blocked && <section className="pp-attention" key={blocked.at + blocked.order?.ref}>
      <h2>Entradas bloqueadas · {day(blocked.at)} {clock(blocked.at)} ARG</h2>
      <p>{blocked.detail} {blocked.order?.ref}</p>
      <Review {...props} kind="unblock" target={blocked.at} disabled={props.disabled || !!pending} question={!!blocked.order} explanation="Confirmá que revisaste la cuenta. GaleCore volverá a comprobarla antes de desbloquear."/>
    </section>}
    {open && <React.Fragment key={open.position.positionId}>
      {hold?.state === 'pendiente_de_verificacion' && <section className="pp-attention">
        <h2>Liquidación pendiente · SPY {day(open.position.legs[0]?.expiration,true)}</h2>
        <p>{hold.detail} El riesgo sigue reservado.</p>
        <p>{hold.seenClose != null && 'Cierre en duda ' + num(hold.seenClose) + ' USD · '}{hold.checks} controles · {hold.nextCheckAt ? 'Próximo ' + day(hold.nextCheckAt) + ' ' + clock(hold.nextCheckAt) + ' ARG' : 'Revisión manual'}</p>
        {local && <Review {...props} kind="verify" explanation="Usá el cierre verificado del día del vencimiento e indicá la fuente."/>}
      </section>}
      {account?.state === 'cerrada_afuera' && !local && <section className="pp-attention">
        <h2>Cierre externo por conciliar</h2>
        <Review {...props} disabled={props.disabled || !!pending} kind="outside" position={open} explanation="Registrar el cierre ya realizado en TWS. IBKR debe confirmar que no quedan patas abiertas."/>
      </section>}
      {open.estimatedEntry && <section className="pp-attention"><h2>Precio de entrada estimado</h2>
        <Review {...props} kind="entry" explanation="Ingresá el crédito definitivo de TWS por acción. Puede cambiar el riesgo informado."/></section>}
    </React.Fragment>}
    {missing.map(c => {
      const x = c.position;
      const reserve = paper.results?.reserves.find(r => r.positionId === x.positionId);
      const tws = c.settlement?.state === 'pendiente_de_broker' || (x.exitReason === 'EXPIRATION' && c.broker === 'ibkr-paper');
      const mismatch = tws && c.broker !== book.broker;
      return <section className="pp-attention" key={x.positionId}>
        <h2>{tws ? 'Liquidación pendiente de TWS' : 'Resultado pendiente'} · {structureName(x.structure)} · {day(x.exitAt,true)}</h2>
        <p>{c.broker === 'simulado' ? 'Simulación local' : 'IBKR Paper'} · {c.orderRef || x.positionId} · {c.settlement?.detail || 'Cierre sin precio informado.'}</p>
        {reserve && <p>Reserva · {num(reserve.reservedUsd)} USD · {reserve.reason}</p>}
        {mismatch && <p>Elegí IBKR Paper para conciliar la cuenta.</p>}
        <Review {...props} disabled={props.disabled || mismatch} kind="price" position={c}
          explanation={(c.estimatedEntry ? 'Entrada estimada. Usá el resultado neto de TWS. ' : '') + 'Se registra una sola vez.'}/>
      </section>;
    })}
  </>;
}
