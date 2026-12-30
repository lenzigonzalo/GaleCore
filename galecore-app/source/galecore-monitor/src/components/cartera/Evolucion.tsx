import React, { useEffect, useState } from 'react';
import { Actividad, GrupoOperacion, Operacion, PeriodoId, Rendimiento } from '../../api/cartera';
import { fmtAmount, fmtChangePct } from '../../utils/formatters';
import { Segmented } from '../common/Segmented';
import { FigureStrip } from '../common/FigureStrip';
import { DataTable, Column } from '../common/DataTable';
import { Status } from '../common/Status';
import { HelpTip } from '../common/HelpTip';
import { NetLiqChart } from '../account/NetLiqChart';
import { Button } from '../common/Button';
import { parseOccSymbol } from '../../utils/streamerSymbol';

/**
 * Evolución de la cartera (WS-0130 tramo B): ganancia y rendimiento del período descontando depósitos y retiros, el
 * valor día por día y las operaciones reales del período. Todo lo calcula la API (`Data/Portfolio/Activity`) con lo que
 * informa cada broker; acá sólo se elige el período y se muestra.
 */
const PERIODOS: { value: PeriodoId; label: string }[] = [
  { value: 'day', label: 'Hoy' }, { value: 'week', label: 'Semana' }, { value: 'month', label: 'Mes' }, { value: 'year', label: 'Año' },
];
const fecha = (iso?: string | null) => iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '';
const NOMBRE: Record<string, string> = { tastytrade: 'Tastytrade', ibkr: 'IBKR', iol: 'IOL' };
/** Operaciones que se ven de entrada; el resto, con «Ver todas». */
const PRIMERAS = 20;

export function Evolucion({ a }: { a: Actividad | null | undefined }) {
  const [periodo, setPeriodo] = useState<PeriodoId>('month');
  return <section className="cd-card" aria-label="Evolución">
    <div className="cd-evo-head">
      <h2>Evolución <HelpTip term="Evolución">Ganancia: valor al final menos valor al inicio, sin contar lo que depositaste ni lo que retiraste. Rendimiento: el de cada día encadenado, contando cada depósito o retiro desde el inicio de su día (el mismo cálculo que hace IBKR). Cada broker informa su valor al cierre de cada día; Hoy es el último día cerrado.</HelpTip></h2>
      <Segmented label="Período" value={periodo} options={PERIODOS} onChange={setPeriodo}/>
    </div>
    {a === undefined ? <p className="cd-msg">Leyendo la evolución…</p>
      : a === null ? <p className="cd-msg" role="alert">No se pudo leer la evolución.</p>
      : <Contenido a={a} periodo={periodo}/>}
  </section>;
}

function Contenido({ a, periodo }: { a: Actividad; periodo: PeriodoId }) {
  const p = a.periods.find(x => x.id === periodo);
  const avisos = [...a.warnings, ...a.brokers.flatMap(b => b.warnings)];
  const control = a.brokers.find(b => b.check && !b.check.ok);
  return <>
    {avisos.map(w => <p key={w} className="cd-evo-warn"><Status tone="warning">{w}</Status></p>)}
    {control?.check && <p className="cd-evo-warn"><Status tone="warning">
      {`${control.name} informa ${fmtChangePct(control.check.brokerTwrPct)} del ${fecha(control.check.from)} al ${fecha(control.check.to)}; GaleCore calcula ${fmtChangePct(control.check.twrPct)}.`}
    </Status></p>}
    {!p?.from || !p.to ? <p className="cd-msg">Sin historia para este período.</p> : <Periodo a={a} p={p}/>}
  </>;
}

function Periodo({ a, p }: { a: Actividad; p: Rendimiento }) {
  // Mediodía: una fecha sola se lee como medianoche UTC y en Argentina caería el día anterior.
  const puntos = a.series.filter(x => x.date >= p.from! && x.date <= p.to!).map(x => ({ time: `${x.date}T12:00:00Z`, value: x.valueUsd }));
  const ops = a.operations.filter(g => g.date > p.from! && g.date <= p.to!);
  const [todas, setTodas] = useState(false);
  const [elegida, setElegida] = useState<string | null>(null);
  useEffect(() => { setTodas(false); setElegida(null); }, [p.id]);
  const visibles = todas ? ops : ops.slice(0, PRIMERAS);
  // Sólo entre las que se ven: con «Ver menos», una elegida más allá de las primeras cierra su detalle.
  const abierta = visibles.find(g => clave(g) === elegida);
  const desde = p.id === 'day' ? `Del ${fecha(p.from)} al ${fecha(p.to)}` : `Desde el ${fecha(p.from)}`;
  // Sin cierre de partida no hay ganancia ni %; lo demás del período (flujos, operaciones) sí.
  const medido = p.gainUsd != null;
  const r = a.returns?.find(x => x.id === p.id);
  const comparacion = r && r.twrPct != null ? [
    r.benchmark?.twrPct != null ? `SPY en el mismo período ${fmtChangePct(r.benchmark.twrPct)}` : r.benchmark?.reason ? `Sin comparación con SPY: ${r.benchmark.reason}` : '',
    r.mwrPct != null ? `Ponderado por dinero ${fmtChangePct(r.mwrPct)}` : '',
  ].filter(Boolean).join(' · ') : '';
  // El primer motivo de un período sin número ya es la nota; con reservas, van todos.
  const motivo = p.note ? NOTA[p.note] ?? p.note : null;
  const reservas = r?.status === 'doubtful' ? r.reasons.filter(x => x !== p.note) : [];
  return <>
    <FigureStrip label={`Resultado ${p.label}`} figures={[
      { label: `Ganancia · ${desde}`, value: medido ? fmtAmount(p.gainUsd, 'USD', { signed: true }) : undefined,
        delta: medido && p.twrPct != null ? fmtChangePct(p.twrPct) : undefined, main: true,
        missing: r?.status === 'unavailable' && r.reasons[0] !== 'sin cierre anterior al período' ? r.reasons[0] : 'Falta el valor de la cartera al inicio del período' },
      { label: 'Depositado', value: fmtAmount(p.depositsUsd, 'USD') },
      { label: 'Retirado', value: fmtAmount(p.withdrawalsUsd, 'USD') },
      { label: `Valor al ${fecha(p.to)}`, value: p.endUsd == null ? undefined : fmtAmount(p.endUsd, 'USD'), missing: 'Sin valor del broker para esa fecha' },
    ]}/>
    {comparacion && <p className="cd-evo-ret">{comparacion}</p>}
    {motivo && <p className="cd-evo-warn"><Status tone="info">{motivo}</Status></p>}
    {r?.status === 'unavailable' && r.validFrom && <p className="cd-evo-warn">Se puede medir del {fecha(r.validFrom)} al {fecha(r.validTo)}.</p>}
    {reservas.length > 0 && <p className="cd-evo-warn"><Status tone="warning">Con reservas: {reservas.join(' ')}</Status></p>}
    {p.id !== 'day' && puntos.length > 2 && <NetLiqChart points={puntos} up={p.gainUsd == null ? null : p.gainUsd >= 0} label={`Valor de la cartera, ${p.label}`}/>}
    <h3 className="cd-evo-sub">Operaciones del período</h3>
    {ops.length === 0 ? <p className="cd-msg">Sin operaciones en el período.</p>
      : <DataTable label="Operaciones del período" compact rows={visibles} rowKey={clave} columns={columnas(a.scope === 'all')}
          selected={elegida} onSelect={k => setElegida(k === elegida ? null : k)}/>}
    {ops.length > PRIMERAS && <div className="cd-evo-more">
      <Button variant="neutral" compact onClick={() => setTodas(!todas)}>{todas ? 'Ver menos' : `Ver todas (${ops.length})`}</Button>
    </div>}
    {abierta && <Ejecuciones g={abierta}/>}
  </>;
}

const clave = (g: GrupoOperacion) => `${g.broker}:${g.id}`;
const NOTA: Record<string, string> = {
  'desde el primer cierre con datos': 'La cuenta tiene datos desde después del 1/1: se mide desde su primer cierre.',
  'sin cierre anterior al período': 'No hay valor de la cartera al inicio del período: se ven sus movimientos, sin ganancia.',
  'sin historia del valor': 'El broker no informó el valor día por día: se ven los movimientos, sin ganancia.',
};

/** Cada ejecución o pata de la operación elegida, con su hora, instrumento, cantidad, precio e importe en su moneda. */
function Ejecuciones({ g }: { g: GrupoOperacion }) {
  const hora = (i: Operacion) => i.at
    ? new Date(i.at).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : fecha(i.date);
  return <section className="cd-evo-items" aria-label="Detalle de la operación">
    <h3 className="cd-evo-sub">{`${tipoDe(g)} del ${fecha(g.date)} · ${NOMBRE[g.broker] ?? g.broker}`}</h3>
    <DataTable label="Detalle de la operación" compact rows={g.items} rowKey={i => i.id} columns={[
      { key: 'at', header: 'Hora', render: hora },
      { key: 'instrument', header: 'Instrumento', render: i => i.symbol ? instrumento(i.symbol) : oracion(i.description ?? '') },
      { key: 'side', header: 'Lado', render: i => i.side === 'buy' ? 'Compra' : i.side === 'sell' ? 'Venta' : '' },
      { key: 'qty', header: 'Cantidad', numeric: true, render: i => i.quantity == null ? null : num(Math.abs(i.quantity)) },
      { key: 'price', header: 'Precio', numeric: true, render: i => i.price == null ? null : `${precio(i.price)} ${i.currency}` },
      { key: 'amount', header: 'Importe', numeric: true, render: i => fmtAmount(i.amount, i.currency, { signed: true }) },
    ]}/>
  </section>;
}

const num = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 4 });
/** Precio: dos decimales al menos («1,30»), hasta cuatro. */
const precio = (n: number) => n.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 4 });

/** El contrato legible: «SPY 20/11/26 Put 700» para una opción (símbolo OCC); el ticker tal cual para el resto. */
export function instrumento(symbol: string): string {
  const o = /\d{6}[CP]\d{8}$/.test(symbol) ? parseOccSymbol(symbol) : null;
  if (!o) return symbol;
  const [y, m, d] = o.expiration.split('-');
  return `${o.underlying} ${d}/${m}/${y.slice(2)} ${o.side === 'P' ? 'Put' : 'Call'} ${num(o.strike)}`;
}

const TIPO: Record<string, string> = {
  deposit: 'Depósito', withdrawal: 'Retiro', dividend: 'Dividendo', interest: 'Interés', tax: 'Retención', fee: 'Cargo',
  transfer: 'Transferencia', corporate_action: 'Evento corporativo', amortization: 'Amortización', fx: 'Cambio de moneda', other: 'Otro',
};

/** Compra, Venta u Orden (patas en los dos sentidos); el resto, por su tipo. */
export function tipoDe(g: GrupoOperacion): string {
  if (g.kind !== 'trade') return TIPO[g.kind] ?? g.kind;
  const sides = new Set(g.items.map(i => i.side));
  return sides.size === 1 && sides.has('sell') ? 'Venta' : sides.size === 1 && sides.has('buy') ? 'Compra' : 'Orden';
}

/** Texto del broker en mayúsculas («PAXOS ACCOUNT MAINTENANCE FEE») pasado a oración. */
const oracion = (t: string) => t === t.toUpperCase() && /[A-Z]{3}/.test(t) ? t.charAt(0) + t.slice(1).toLowerCase() : t;

/**
 * El instrumento (el contrato, no sólo el subyacente) y, si la orden tuvo varias ejecuciones o patas, cuántas; el detalle
 * de cada una se abre eligiendo la fila. Una compra o venta suelta, con cantidad y precio en su moneda; un movimiento en
 * pesos, con su importe en pesos (la columna está en dólares).
 */
export function detalleDe(g: GrupoOperacion): string {
  const i = g.items[0];
  const simbolos = Array.from(new Set(g.items.map(x => x.symbol).filter((x): x is string => !!x)));
  if (g.items.length < 2) {
    if (g.kind === 'trade' && i?.symbol && i.quantity != null && i.price != null)
      return `${instrumento(i.symbol)} · ${num(Math.abs(i.quantity))} a ${precio(i.price)} ${i.currency}`;
    const pesos = i && i.currency !== 'USD' ? fmtAmount(i.amount, i.currency, { signed: true }) : null;
    const activo = i?.symbol ? instrumento(i.symbol) : g.underlying;
    const texto = activo ?? (i?.description && i.description !== tipoDe(g) ? oracion(i.description) : '');
    return [texto, pesos].filter(Boolean).join(' · ');
  }
  if (simbolos.length < 2) return `${simbolos[0] ? instrumento(simbolos[0]) : g.underlying ?? ''} · ${g.items.length} ejecuciones`;
  return `${patas(simbolos)} · ${simbolos.length} patas`;
}

/** Patas de un mismo subyacente, vencimiento y tipo, juntas: «SPY 20/11/26 Put 700 / 680»; si no, cada una entera. */
function patas(simbolos: string[]): string {
  const partes = simbolos.map(instrumento).map(n => n.split(' '));
  const base = (x: string[]) => x.slice(0, 3).join(' ');
  const juntas = partes.every(x => x.length === 4 && base(x) === base(partes[0]));
  return juntas ? `${base(partes[0])} ${partes.map(x => x[3]).join(' / ')}` : partes.map(x => x.join(' ')).join(' / ');
}

function columnas(conCuenta: boolean): Column<GrupoOperacion>[] {
  return [
    { key: 'date', header: 'Fecha', render: g => fecha(g.date) },
    ...(conCuenta ? [{ key: 'broker', header: 'Cuenta', render: (g: GrupoOperacion) => NOMBRE[g.broker] ?? g.broker }] : []),
    { key: 'kind', header: 'Tipo', render: tipoDe },
    { key: 'detail', header: 'Detalle', render: detalleDe },
    { key: 'amount', header: 'Importe USD', numeric: true, render: g => g.amountUsd == null ? null
      : <span className={g.amountUsd > 0 ? 'pos' : g.amountUsd < 0 ? 'neg' : undefined}>{fmtAmount(g.amountUsd, '', { signed: true }).trim()}</span> },
  ];
}
