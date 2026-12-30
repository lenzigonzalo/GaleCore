import React, { useRef, useState } from 'react';
import { Button } from '../common/Button';
import { HelpTip } from '../common/HelpTip';
import { Status } from '../common/Status';
import { Allocation, AllocationItem, deskApi, DeskInfo, requestId } from '../../api/desk';
import { instrumentKind, InstrumentExposure } from '../../api/instrumentLinks';
import { tradeError } from '../../api/trade';
import { deskName, Fig } from './Desk';
import type { Stress } from '../../api/explore';
import { JUMP, stressWhy } from './DeskMeasures';
import { clock, day, num, tone, usd } from './format';

/** «1.234,5», «1234.5» y «1234» son números; vacío es null y lo que no se entiende, NaN. */
export function parseAmount(text: string): number | null {
  const t = text.trim().replace(/\s/g, ''); if (!t) return null;
  const plain = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : /^-?\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, '') : t;
  return /^-?\d+(\.\d+)?$/.test(plain) ? Number(plain) : NaN;
}
/** Cuánto capital del mandato hay, qué está en riesgo y qué haría un salto de un día. */
export function CapitalFigures({ info, full = false, stress = null, stressError = '', real }: { info: DeskInfo; /** Ya no entra otra posición. */ full?: boolean; /** El golpe de un día sobre lo abierto. */ stress?: Stress | null; stressError?: string; /** Lo que tenés de SPY en la cartera real, todos los brokers. */ real?: InstrumentExposure | null }) {
  const { capital: c } = info, hit = stress?.rows.find(r => r.shockId === JUMP), shock = stress?.shocks.find(s => s.id === hit?.shockId);
  // Realizado y abierto ya vienen netos, con la comisión de cerrar: una sola cifra, la misma que resta el valor del mandato.
  const net = c.realizedUsd == null || c.openPnlUsd == null ? null : c.realizedUsd + c.openPnlUsd;
  return <div className="dk-capital-figs"><Fig label={c.mandate.example ? 'Capital de ejemplo' : 'Capital asignado'} value={usd(c.mandate.capitalUsd + c.contributedUsd)}/><Fig label="Resultado neto" value={usd(net, 0, true)} cls={tone(net)}/><Fig label={full ? 'Libre, no entra otra' : 'Libre'} value={usd(c.freeUsd)}/><Fig label="Riesgo abierto" value={usd(c.base.openRiskUsd)} sub={c.riskPct == null ? undefined : `${num(c.riskPct, 1)} %`}/>{c.positions.length > 0 && (stressError || stress) && hit?.openUsd == null && <span className="dk-real"><Fig label="Salto 1 día, desde hoy" value="—"/><HelpTip term="Salto 1 día"><p>{stressWhy(stress, stressError)}</p></HelpTip></span>}{hit && hit.openUsd != null && c.positions.length > 0 && <Fig label="Salto 1 día, desde hoy" value={usd(hit.openUsd)} sub={shock && [shock.movePct ? `SPY ${num(shock.movePct, 0)} %` : '', shock.volPoints ? `vol. ${num(shock.volPoints, 0, true)}` : ''].filter(Boolean).join(', ')} cls="neg"/>}{c.possibleRiskUsd != null && <Fig label="Por confirmar" value={'hasta ' + usd(c.possibleRiskUsd)} cls="neg"/>}{real && <span className="dk-real"><Fig label="SPY en tu cartera real" value={real.rows.length === 0 && real.unavailable?.length ? '—' : usd(real.totalUsd)} sub={real.unavailable?.length ? `sin ${real.unavailable.join(', ')}` : undefined}/></span>}</div>;
}

function Row({ name, value, note }: { name: string; value: string; note?: string }) { return <tr><td>{name}</td><td className="num">{value}</td><td>{note}</td></tr>; }

export function CapitalPage({ info, limits, shut, onChange, real }: { real?: InstrumentExposure | null; info: DeskInfo; /** Por qué Paper no deja abrir otra ahora. */ shut?: string | null; limits: { maxLossUsd: number; monthlyLossUsd: number; maxOpen: number }; onChange: (i: DeskInfo) => void }) {
  const c = info.capital, m = c.mandate, missing = 'El bróker no lo informó';
  return <div className="dk-page">
    {c.problems.length > 0 && <p className="dk-warn" role="alert">{c.problems.join(' ')}</p>}
    {info.brokenRecords > 0 && <p className="dk-warn" role="alert">{info.brokenRecords} decisiones guardadas no se pueden leer. Las demás están completas.</p>}
    <section><h2>Qué tengo</h2><table className="ui-table compact"><tbody>
      <Row name="Capital del mandato" value={usd(m.capitalUsd)} note={m.example ? 'Ejemplo, hasta que guardes el tuyo' : `Versión ${m.version} · ${day(m.savedAt)}`}/>
      {c.contributedUsd !== 0 && <Row name="Aportes y retiros" value={usd(c.contributedUsd, 0, true)}/>}
      <Row name="Resultado realizado" value={usd(c.realizedUsd, 2, true)} note={c.realizedUsd == null ? 'Falta el resultado de un cierre' : m.startedAt ? `Desde el ${day(m.startedAt)}` : 'Todo lo cerrado en el libro'}/>
      <Row name="Resultado abierto" value={usd(c.openPnlUsd, 2, true)} note={c.positions[0]?.problem ?? undefined}/>
      <Row name="Efectivo" value={usd(c.base.cashUsd, 2)}/><Row name="Opciones, a precio de cierre" value={usd(c.base.optionsUsd, 2, true)}/><Row name="Valor del mandato" value={usd(c.equityUsd, 2)}/>
    </tbody></table></section>
    <section><h2>Qué puedo usar</h2><table className="ui-table compact"><tbody>
      {(c.freeParts?.length ?? 0) > 1 && c.freeUsd != null && c.freeParts!.map(p => <Row key={p.name} name={p.name} value={usd(p.usd, 2, true)} note={p.name === 'Reserva' ? m.reserveReason ?? undefined : p.name.startsWith('Ancho') ? 'Lo más que puede valer la estructura al vencer' : undefined}/>)}
      <tr className="dk-total"><td><b>Libre para usar</b></td><td className="num"><b>{usd(c.freeUsd, 2)}</b></td><td>{c.freeUsd == null ? c.problems[0] : (c.freeParts?.length ?? 0) > 1 ? 'Es la suma de lo de arriba' : ''}</td></tr>
      <Row name="¿Entra otra posición?" value={c.positions.length >= limits.maxOpen || shut ? 'No' : 'Sí'} note={c.positions.length >= limits.maxOpen ? `Hay ${c.positions.length} abierta y el máximo es ${limits.maxOpen}, aunque quede dinero libre` : shut || `${c.positions.length} de ${limits.maxOpen}`}/>
      <Row name="Por operación" value={usd(m.riskPerTradeUsd ?? limits.maxLossUsd)} note={m.riskPerTradeUsd == null ? 'Límite del piloto' : 'Tu límite'}/>
      <Row name="Riesgo abierto máximo" value={m.openRiskUsd == null ? 'Sin definir' : usd(m.openRiskUsd)}/>
      <Row name="Fondos disponibles en la cuenta" value={usd(c.broker?.availableFunds)} note={c.broker?.availableFunds == null ? missing : 'Cuenta Paper entera; no agranda el mandato'}/>
      <Row name="Margen usado en la cuenta" value={usd(c.broker?.initialMargin)} note={c.broker?.initialMargin == null ? missing : undefined}/>
      <Row name="Patrimonio de la cuenta" value={usd(c.broker?.netLiquidation)} note={c.broker?.netLiquidation == null ? missing : 'Saldo nominal de Paper'}/>
    </tbody></table></section>
    <section><h2>Qué riesgo tengo</h2>{c.positions.length === 0 ? <p>Sin posiciones abiertas. Tope de pérdida en 30 días: {usd(limits.monthlyLossUsd)}.</p> : <table className="ui-table compact"><thead><tr><th>Posición</th><th className="num">P&L</th><th className="num">Riesgo al abrir</th><th className="num">Todavía podés perder</th><th>Valuada</th></tr></thead>
      <tbody>{c.positions.map(p => <tr key={p.positionId}><td>{deskName(p.structure)} {p.strikes} · {day(p.expiration)}</td><td className="num">{usd(p.pnlUsd, 0, true)}</td><td className="num">{usd(p.riskAtOpenUsd)}</td><td className="num">{usd(p.remainingLossUsd)}</td><td>{p.valuedAt ? `${day(p.valuedAt)} ${clock(p.valuedAt)}` : '—'}</td></tr>)}</tbody></table>}</section>
    <section><h2>SPY en tu cartera real</h2>{real === undefined ? <p>Leyendo la cartera.</p> : real === null ? <p>No se pudo leer la cartera.</p> : <>{!!real.unavailable?.length && <p role="status"><Status tone="warning">Sin respuesta de {real.unavailable.join(', ')}: falta su parte</Status></p>}{real.rows.length === 0 && real.missing.length === 0 ? <p>{real.unavailable?.length ? 'Sin SPY en las cuentas que respondieron.' : 'Sin SPY en tus cuentas.'}</p> : <table className="ui-table compact"><tbody>
      {real.rows.map((r, i) => <Row key={i} name={`${r.symbol} · ${instrumentKind(r.broker, r.type).venue}`} value={usd(r.exposureUsd, 0, true)} note={r.method === 'delta' ? 'Por delta' : undefined}/>)}{real.missing.map((r, i) => <Row key={'m' + i} name={r.symbol} value="—" note={r.reason}/>)}
      <Row name={real.unavailable?.length ? 'Total de lo que respondió' : 'Total'} value={usd(real.totalUsd, 0, true)} note="Aparte del mandato: no se suma a Paper"/></tbody></table>}</>}</section>
    <MandateForm key={m.version} info={info} max={limits.maxLossUsd} onChange={onChange}/>
    {!m.example && <MoveForm onChange={onChange} moves={m.moves}/>}
    <AllocationForm saved={info.allocation} onSaved={a => onChange({ ...info, allocation: a })}/>
  </div>;
}

/** El mismo contenido reintentado lleva el mismo identificador y no se anota dos veces; si se corrige, es otro pedido. */
export function useRequestId() {
  const last = useRef({ key: '', id: '' });
  return { of: (content: unknown) => { const key = JSON.stringify(content); if (last.current.key !== key) last.current = { key, id: requestId() }; return last.current.id; }, done: () => { last.current = { key: '', id: '' }; } };
}

/** Un formulario que guarda: muestra el motivo si la API lo rechaza y no deja enviar dos veces. */
export function useSave() {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [done, setDone] = useState('');
  const run = async (f: () => Promise<unknown>, ok: string) => { if (busy) return false; setBusy(true); setError(''); setDone(''); try { await f(); setDone(ok); return true; } catch (e) { setError(tradeError(e)); return false; } finally { setBusy(false); } };
  return { busy, error, done, run, setError };
}
export function Result({ s }: { s: { error: string; done: string } }) { return s.error ? <p className="dk-foot neg" role="alert">{s.error}</p> : s.done ? <p className="dk-foot" role="status">{s.done}</p> : null; }

function MandateForm({ info, max, onChange }: { info: DeskInfo; max: number; onChange: (i: DeskInfo) => void }) {
  const m = info.capital.mandate, text = (v: number | null) => v == null ? '' : num(v, Number.isInteger(v) ? 0 : 2), save = useSave();
  const [v, set] = useState({ capital: text(m.capitalUsd), each: text(m.riskPerTradeUsd), all: text(m.openRiskUsd), reserve: text(m.reserveUsd), why: m.reserveReason ?? '' });
  const field = (k: keyof typeof v, label: string, help?: React.ReactNode, wide = false) => <label className={wide ? 'wide' : ''}><span>{label}{help}</span><input value={v[k]} inputMode={wide ? undefined : 'decimal'} maxLength={200} onChange={e => set({ ...v, [k]: e.target.value })}/></label>;
  const submit = () => {
    const [capital, each, all, reserve] = [v.capital, v.each, v.all, v.reserve].map(parseAmount);
    if (capital == null || [capital, each, all, reserve].some(Number.isNaN)) { save.setError('Hay un importe que no se entiende.'); return; }
    save.run(async () => onChange(await deskApi.mandate({ version: m.version, capitalUsd: capital, riskPerTradeUsd: each, openRiskUsd: all, reserveUsd: reserve ?? 0, reserveReason: v.why.trim() || null })), 'Mandato guardado.');
  };
  return <section><h2>{m.example ? 'Adoptar mi mandato' : 'Cambiar el mandato'}<HelpTip term="Mandato"><p>Es una cuenta interna para medir este ejercicio. No reserva fondos en IBKR ni autoriza capital real. Tus límites sólo pueden achicar los del piloto.</p></HelpTip></h2>
    <form className="dk-form" onSubmit={e => { e.preventDefault(); submit(); }}>{field('capital', 'Capital · USD')}{field('each', `Riesgo por operación · hasta ${num(max, 0)}`)}{field('all', 'Riesgo abierto máximo · USD')}{field('reserve', 'Reserva · USD')}{field('why', 'Para qué es la reserva', undefined, true)}
      <Button type="submit" variant="primary" pending={save.busy}>Guardar mandato</Button><Result s={save}/></form></section>;
}

function MoveForm({ moves, onChange }: { moves: DeskInfo['capital']['mandate']['moves']; onChange: (i: DeskInfo) => void }) {
  const empty = { usd: '', from: '', to: '', reason: '', until: '' }, [v, set] = useState(empty), ids = useRequestId(), save = useSave();
  const submit = () => { const amount = parseAmount(v.usd); if (!amount) { save.setError('Falta el importe. Un retiro va con signo menos.'); return; } save.run(async () => { onChange(await deskApi.move({ id: ids.of([v, amount]), usd: amount, from: v.from, to: v.to, reason: v.reason, until: v.until || undefined })); ids.done(); set(empty); }, 'Movimiento anotado.'); };
  return <section><h2>Aportes y retiros</h2>{moves.length > 0 && <table className="ui-table compact"><tbody>{moves.map(x => <tr key={x.id}><td>{day(x.at, true)}</td><td className="num">{usd(x.usd, 0, true)}</td><td>{x.from} → {x.to}</td><td>{x.reason}</td><td>{x.until && `hasta el ${day(x.until, true)}`}</td></tr>)}</tbody></table>}
    <form className="dk-form" onSubmit={e => { e.preventDefault(); submit(); }}><label><span>Importe · USD, negativo si retirás</span><input inputMode="decimal" value={v.usd} onChange={e => set({ ...v, usd: e.target.value })}/></label><label><span>Desde</span><input maxLength={200} value={v.from} onChange={e => set({ ...v, from: e.target.value })}/></label><label><span>Hacia</span><input maxLength={200} value={v.to} onChange={e => set({ ...v, to: e.target.value })}/></label><label><span>Vigente hasta</span><input type="date" value={v.until} onChange={e => set({ ...v, until: e.target.value })}/></label><label className="wide"><span>Motivo</span><input maxLength={200} value={v.reason} onChange={e => set({ ...v, reason: e.target.value })}/></label>
      <Button type="submit" pending={save.busy}>Anotar movimiento</Button><Result s={save}/></form></section>;
}

const EXAMPLE: AllocationItem[] = [{ name: 'Largo plazo', usd: 30_000, invested: true }, { name: 'Estrategia SHADOW', usd: 10_000, invested: false }, { name: 'SPY opciones', usd: 10_000, invested: false }];
function AllocationForm({ saved, onSaved }: { saved: Allocation | null; onSaved: (a: Allocation) => void }) {
  const [total, setTotal] = useState(num(saved?.totalUsd ?? 50_000, 0)), [items, setItems] = useState((saved?.items ?? EXAMPLE).map(i => ({ ...i, text: num(i.usd, 0) }))), save = useSave();
  const edit = (i: number, patch: object) => setItems(items.map((x, j) => j === i ? { ...x, ...patch } : x));
  const amount = parseAmount(total) ?? NaN, sum = items.reduce((a, x) => a + (parseAmount(x.text) ?? NaN), 0), left = amount - sum;
  return <section><h2>{saved ? 'Reparto del patrimonio' : 'Reparto del patrimonio · ejemplo'}</h2>
    <form className="dk-form split" onSubmit={e => { e.preventDefault(); save.run(async () => onSaved(await deskApi.allocate(amount, items.map(x => ({ name: x.name, usd: parseAmount(x.text) ?? NaN, invested: x.invested })))), 'Reparto guardado.'); }}>
      <label className="wide"><span>Total · USD</span><input inputMode="decimal" value={total} onChange={e => setTotal(e.target.value)}/></label>
      {items.map((x, i) => <div key={i} className="dk-share"><input aria-label={`Destino ${i + 1}`} maxLength={60} value={x.name} onChange={e => edit(i, { name: e.target.value })}/><input aria-label={`Importe de ${x.name || 'destino ' + (i + 1)}`} inputMode="decimal" value={x.text} onChange={e => edit(i, { text: e.target.value })}/><select aria-label={`Estado de ${x.name || 'destino ' + (i + 1)}`} value={x.invested ? 'si' : 'no'} onChange={e => edit(i, { invested: e.target.value === 'si' })}><option value="si">Invertido</option><option value="no">Reservado</option></select><Button compact variant="ghost" onClick={() => setItems(items.filter((_, j) => j !== i))}>Quitar</Button></div>)}
      <p className={'dk-foot' + (left < 0 ? ' neg' : '')} role="status">{Number.isNaN(left) ? 'Falta un importe.' : left < 0 ? `Te pasás por ${usd(-left)}.` : `Sin asignar ${usd(left)}.`}</p>
      <div className="dk-buttons"><Button onClick={() => setItems([...items, { name: '', usd: 0, text: '', invested: false }])}>Agregar destino</Button><Button type="submit" pending={save.busy} disabled={!(left >= 0)}>Guardar reparto</Button></div><Result s={save}/></form></section>;
}
