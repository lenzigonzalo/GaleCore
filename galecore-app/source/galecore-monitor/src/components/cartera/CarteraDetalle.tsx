import React, { useEffect, useState } from 'react';
import { Actividad, AmbitoCartera, CarteraDetalle as Detalle, CarteraScope, CuentaCartera, Exposicion, Tenencia, fetchActividad, fetchCarteraDetalle, fetchExposicion } from '../../api/cartera';
import { fmtAmount, fmtShare } from '../../utils/formatters';
import { Segmented } from '../common/Segmented';
import { FigureStrip } from '../common/FigureStrip';
import { DataTable, Column } from '../common/DataTable';
import { Status } from '../common/Status';
import { Button } from '../common/Button';
import { TRADE_SYMBOL } from '../../api/hilo';
import { HelpTip } from '../common/HelpTip';
import { OpcionesTastytrade } from '../../pages/Resumen';
import { Evolucion } from './Evolucion';
import type { Tab } from '../layout/TabNav';
import './CarteraDetalle.css';

/**
 * Detalle de la cartera (WS-0130): todos los brokers, con filtro por cuenta. La misma forma con cualquier filtro (owner
 * 14/12): valor, efectivo y disponible, la exposición por subyacente, cada cuenta con su estado y su cierre contra el
 * broker, el corte por ámbito y moneda, las opciones de Tastytrade (si hay) y las posiciones. Tramo B: la evolución del
 * período (ganancia sin depósitos ni retiros) y sus operaciones. Todo lo calcula la API.
 */
const SCOPES: { value: CarteraScope; label: string }[] = [
  { value: 'all', label: 'Todas' }, { value: 'tastytrade', label: 'Tastytrade' }, { value: 'ibkr', label: 'IBKR' }, { value: 'iol', label: 'IOL' },
];
const usd = (n: number | null | undefined) => fmtAmount(n, 'USD');
const fecha = (iso?: string | null) => iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '';

export function CarteraDetalle({ onSymbol }: { onNavigate: (tab: Tab) => void; onSymbol?: (symbol: string) => Promise<void> }) {
  const [scope, setScope] = useState<CarteraScope>('all');
  const [data, setData] = useState<Partial<Record<CarteraScope, Detalle>>>({});
  const [error, setError] = useState<string | null>(null);
  const [exposicion, setExposicion] = useState<Partial<Record<CarteraScope, Exposicion | null>>>({});
  const [actividad, setActividad] = useState<Partial<Record<CarteraScope, Actividad | null>>>({});

  useEffect(() => {
    let active = true;
    setError(null);
    fetchCarteraDetalle(scope).then(d => { if (active) setData(prev => ({ ...prev, [scope]: d })); })
      .catch(() => { if (active) setError('No se pudo leer la cartera.'); });
    return () => { active = false; };
  }, [scope]);
  useEffect(() => {
    let active = true;
    fetchExposicion(scope).then(e => { if (active) setExposicion(prev => ({ ...prev, [scope]: e })); })
      .catch(() => { if (active) setExposicion(prev => ({ ...prev, [scope]: null })); });
    return () => { active = false; };
  }, [scope]);
  useEffect(() => {
    let active = true;
    fetchActividad(scope).then(a => { if (active) setActividad(prev => ({ ...prev, [scope]: a })); })
      .catch(() => { if (active) setActividad(prev => ({ ...prev, [scope]: null })); });
    return () => { active = false; };
  }, [scope]);

  // Sólo las cuentas que el usuario vinculó: cada uno tiene las suyas, no necesariamente los tres brokers. Una vinculada
  // que hoy no responde queda, apagada; con una sola cuenta el filtro sobra («Todas» sería lo mismo).
  const vinculadas = (data.all?.brokers ?? []).filter(vinculada);
  const conDatos = vinculadas.filter(b => b.status === 'ok' || b.status === 'partial').map(b => b.id);
  const options = SCOPES.filter(o => o.value === 'all' || vinculadas.some(b => b.id === o.value))
    .map(o => ({ ...o, disabled: o.value === 'all' || conDatos.includes(o.value) ? undefined : 'Sin datos de esta cuenta' }));
  const d = data[scope];
  const opciones = (scope === 'all' || scope === 'tastytrade') && conDatos.includes('tastytrade');

  return <div className="cd">
    <header className="cd-head">
      <h1>Cartera</h1>
      {vinculadas.length > 1 && <Segmented label="Cuenta" value={scope} options={options} onChange={setScope}/>}
    </header>
    {error && !d ? <p className="cd-msg" role="alert">{error}</p>
      : !d ? <p className="cd-msg">Leyendo la cartera…</p>
      : vinculadas.length === 0 ? <p className="cd-msg">Todavía no vinculaste ninguna cuenta. Se conectan en Configuración → Cuentas.</p>
      : <Contenido d={d} exposicion={exposicion[scope]} actividad={actividad[scope]} opciones={opciones} onSymbol={onSymbol}/>}
  </div>;
}

function Contenido({ d, exposicion, actividad, opciones, onSymbol }: { onSymbol?: (symbol: string) => Promise<void>; d: Detalle; exposicion?: Exposicion | null; actividad?: Actividad | null; opciones: boolean }) {
  const cuentas = d.brokers.filter(b => vinculada(b) && (d.scope === 'all' || b.id === d.scope));
  // Con un solo ámbito y una sola moneda, el corte repetiría el valor de la cartera.
  const unaCelda = d.markets.length === 1 && (d.markets[0].pesosUsd === 0 || d.markets[0].pesosUsd === d.markets[0].valueUsd);
  // El disponible se suma sólo de los brokers que lo informan; si alguno con datos no lo trae, se nombra en la cifra.
  const sinDisponible = cuentas.filter(b => (b.status === 'ok' || b.status === 'partial') && b.availableUsd == null).map(b => b.name);
  const disponible = d.availableUsd == null ? 'Disponible' : sinDisponible.length ? `Disponible sin ${sinDisponible.join(' ni ')}` : 'Disponible';
  return <>
    <FigureStrip label="Valor de la cartera" figures={[
      { label: 'Valor', value: usd(d.netLiq), main: true },
      { label: 'Efectivo', value: usd(d.cash), delta: exposicion?.cashPct != null ? fmtShare(exposicion.cashPct) : undefined },
      { label: disponible, value: d.availableUsd == null ? undefined : usd(d.availableUsd),
        missing: `${sinDisponible.join(' ni ') || 'El broker'} no informa el disponible para operar` },
    ]}/>
    {d.totalIsDoubtful && <p className="cd-evo-warn"><Status tone="warning">{['MEP dudoso: el valor puede no ser correcto.', ...(d.fxNotes ?? [])].join(' ')}</Status></p>}
    <Evolucion a={actividad}/>
    <div className="cd-grid">
      <section className="cd-card" aria-label="Exposición">
        <h2>Exposición <HelpTip term="Exposición">Acciones, ETF y CEDEAR por su valor de mercado; opciones por delta × cantidad × multiplicador × precio del subyacente. Bonos, letras y fondos no se miden en delta y van aparte.</HelpTip></h2>
        {exposicion === undefined ? <p className="cd-msg">Calculando…</p>
          : exposicion === null ? <p className="cd-msg" role="alert">No se pudo calcular la exposición.</p> : <ExposicionLista e={exposicion} onSymbol={onSymbol}/>}
      </section>
      <div className="cd-col">
        <section className="cd-card" aria-label="Cuentas">
          <h2>Cuentas</h2>
          <ul className="cd-accounts">{cuentas.map(b => <Cuenta key={b.id} b={b}/>)}</ul>
          {d.fxRate != null && d.markets.some(m => m.pesosUsd !== 0) && <p className="cd-fx">Pesos al {d.fxName ?? 'MEP'} {d.fxRate.toLocaleString('es-AR')}</p>}
        </section>
        {d.markets.length > 0 && !unaCelda && <section className="cd-card" aria-label="Por moneda y ámbito">
          <h2>Por moneda y ámbito, en USD <HelpTip term="Por moneda y ámbito">Exterior: lo que se mueve con EE. UU. (acciones, ETF, opciones y CEDEAR) y las cuentas afuera. Local: mercado argentino. Todo en USD; lo que está en pesos, al MEP.</HelpTip></h2>
          <DataTable label="Por moneda y ámbito" compact rows={d.markets} rowKey={m => m.id} columns={AMBITO}/>
        </section>}
      </div>
    </div>
    {opciones && <OpcionesTastytrade/>}
    <section className="cd-card" aria-label="Posiciones">
      <h2>Posiciones</h2>
      {d.holdings.length === 0 ? <p className="cd-msg">Sin posiciones abiertas.</p>
        : <DataTable label="Posiciones" rows={d.holdings} rowKey={h => `${h.broker}:${h.symbol}:${h.kind}`} columns={columnas(d.scope === 'all', d.brokers)}/>}
    </section>
  </>;
}

/** Vinculada: el usuario la cargó (aunque hoy falle). Sin vincular, excluida o sin conector todavía, no se muestra. */
const vinculada = (b: CuentaCartera) => b.status !== 'excluded' && b.status !== 'missing' && b.status !== 'soon';

function Cuenta({ b }: { b: CuentaCartera }) {
  const sinDatos = b.status !== 'ok' && b.status !== 'partial';
  return <li className="cd-account">
    <span className="cd-account-name">{b.name}</span>
    <span className="cd-account-value">{sinDatos ? '—' : usd(b.valueUsd)}</span>
    <span className="cd-account-state">
      {sinDatos ? <Status tone="error">{b.message || 'Sin datos'}</Status>
        : b.isClose ? <Status tone="info">Al cierre {fecha(b.reportDate)}</Status>
        : <Status tone="ok">En vivo</Status>}
      {b.check === 'diff' && <Status tone="warning">No cierra con {b.name}: {fmtAmount(b.checkDiffUsd, 'USD', { signed: true })}</Status>}
    </span>
    {b.check === 'diff' && <p className="cd-account-check">{b.name} informa {usd(b.brokerTotalUsd)}; GaleCore suma {usd(b.valueUsd)}.</p>}
  </li>;
}

function ExposicionLista({ e, onSymbol }: { e: Exposicion; onSymbol?: (symbol: string) => Promise<void> }) {
  const [failed, setFailed] = useState<{ symbol: string; text: string } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const max = Math.max(1, ...e.underlyings.map(u => Math.abs(u.pctOfPortfolio ?? 0)), ...e.outsideDelta.map(o => o.pctOfPortfolio ?? 0), e.cashPct ?? 0);
  const bar = (pct?: number | null, tone = '') => <span className="cd-bar" aria-hidden="true">
    <i className={tone + ((pct ?? 0) < 0 ? ' neg' : '')} style={{ width: `${Math.min(100, Math.abs(pct ?? 0) / max * 100)}%` }}/></span>;
  return <>
    {e.underlyings.length === 0 && <p className="cd-msg">Sin acciones ni opciones.</p>}
    <ul className="cd-exp">{e.underlyings.map(u => <li key={u.underlying}>
      <button type="button" className="cd-exp-row" aria-expanded={open === u.underlying} onClick={() => setOpen(open === u.underlying ? null : u.underlying)}>
        <span className="cd-exp-name">{u.underlying}</span>{bar(u.pctOfPortfolio)}
        <span className="cd-exp-value">{usd(u.exposureUsd)}</span><span className="cd-exp-pct">{fmtShare(u.pctOfPortfolio)}</span>
      </button>
      {open === u.underlying && <ul className="cd-exp-rows">{u.rows.map(r => <li key={r.broker + r.symbol}>
        <span>{r.symbol} · {r.broker === 'iol' ? 'IOL' : r.broker === 'ibkr' ? 'IBKR' : 'Tastytrade'}{r.method === 'delta' && r.delta != null ? ` · delta ${r.delta.toLocaleString('es-AR', { maximumFractionDigits: 2 })}` : ''}</span>
        <span className="cd-exp-value">{usd(r.exposureUsd)}</span></li>)}
        {onSymbol && <li><Button compact onClick={() => onSymbol(u.underlying).catch(x => setFailed({ symbol: u.underlying, text: x instanceof Error ? x.message : 'No se pudo abrir.' }))}>{u.underlying === TRADE_SYMBOL ? 'Abrir en Trade' : 'Ver en Mercado'}</Button>{failed?.symbol === u.underlying && <span role="alert">{failed.text}</span>}</li>}</ul>}
    </li>)}</ul>
    {(e.outsideDelta.length > 0 || e.cashUsd !== 0) && <ul className="cd-exp cd-exp-out" aria-label="Fuera del delta">
      {e.outsideDelta.map(o => <li key={o.kind}><div className="cd-exp-row static" title={o.symbols.join(', ')}>
        <span className="cd-exp-name">{o.kind === 'Bono' ? 'Bonos' : o.kind === 'Fondo' ? 'Fondos' : o.kind}</span>{bar(o.pctOfPortfolio, 'out')}
        <span className="cd-exp-value">{usd(o.valueUsd)}</span><span className="cd-exp-pct">{fmtShare(o.pctOfPortfolio)}</span></div></li>)}
      <li><div className="cd-exp-row static"><span className="cd-exp-name">Efectivo</span>{bar(e.cashPct, 'out')}
        <span className="cd-exp-value">{usd(e.cashUsd)}</span><span className="cd-exp-pct">{fmtShare(e.cashPct)}</span></div></li>
    </ul>}
    {e.missing.length > 0 && <p className="cd-missing"><Status tone="warning">Sin calcular: {e.missing.map(m => `${m.symbol} (${m.reason.replace(/\.$/, '').toLowerCase()})`).join(', ')}</Status></p>}
  </>;
}

const AMBITO: Column<AmbitoCartera>[] = [
  { key: 'name', header: 'Ámbito', render: m => m.id === 'us' ? 'Exterior' : 'Local' },
  // Todo en USD (lo dice el título): «Pesos» es lo que está en pesos, pasado a dólares al MEP, no un monto en ARS.
  { key: 'usd', header: 'Dólares', numeric: true, render: m => fmtAmount(m.valueUsd - m.pesosUsd, '').trim() },
  { key: 'ars', header: 'Pesos', numeric: true, render: m => fmtAmount(m.pesosUsd, '').trim() },
  { key: 'total', header: 'Total', numeric: true, render: m => fmtAmount(m.valueUsd, '').trim() },
  { key: 'pct', header: '%', numeric: true, render: m => m.pct == null ? null : fmtShare(m.pct) },
];

function columnas(conCuenta: boolean, brokers: CuentaCartera[]): Column<Tenencia>[] {
  const nombre = (id: string) => brokers.find(b => b.id === id)?.name ?? id;
  return [
    { key: 'symbol', header: 'Activo', render: h => <span className="cd-asset"><b>{h.symbol}</b>{h.description && h.description !== h.symbol && <span>{h.description}</span>}</span> },
    { key: 'kind', header: 'Tipo' },
    ...(conCuenta ? [{ key: 'broker', header: 'Cuenta', render: (h: Tenencia) => nombre(h.broker) }] : []),
    { key: 'quantity', header: 'Cantidad', numeric: true, render: h => h.quantity == null ? null : h.quantity.toLocaleString('es-AR', { maximumFractionDigits: 4 }) },
    { key: 'value', header: 'Valor USD', numeric: true, render: h => h.marketValueUsd == null ? null : fmtAmount(h.marketValueUsd, '').trim() },
    { key: 'weight', header: 'Peso', numeric: true, render: h => h.weightPct == null ? null : fmtShare(h.weightPct) },
    { key: 'pnl', header: 'Resultado USD', numeric: true, render: h => h.pnlUsd == null ? null
      : <span className={h.pnlUsd > 0 ? 'pos' : h.pnlUsd < 0 ? 'neg' : undefined}>{fmtAmount(h.pnlUsd, '', { signed: true }).trim()}</span> },
  ];
}
