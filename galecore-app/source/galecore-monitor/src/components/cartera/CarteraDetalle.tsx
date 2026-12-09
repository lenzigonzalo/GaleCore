import React, { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { CarteraDetalle as Detalle, CarteraScope, CuentaCartera, Exposicion, Tenencia, fetchCarteraDetalle, fetchExposicion } from '../../api/cartera';
import { fmtAmount, fmtShare } from '../../utils/formatters';
import { Segmented } from '../common/Segmented';
import { FigureStrip } from '../common/FigureStrip';
import { DataTable, Column } from '../common/DataTable';
import { Status } from '../common/Status';
import { HelpTip } from '../common/HelpTip';
import { Resumen } from '../../pages/Resumen';
import type { Tab } from '../layout/TabNav';
import './CarteraDetalle.css';

/**
 * Detalle de la cartera (WS-0130): todos los brokers, con filtro por cuenta. Valor y efectivo, cada cuenta con su estado
 * y su cierre contra el broker, la exposición por subyacente y las posiciones. Todo lo calcula la API; Tastytrade
 * conserva su vista propia (capital, griegas, spreads y avisos por strike).
 */
const SCOPES: { value: CarteraScope; label: string }[] = [
  { value: 'all', label: 'Todas' }, { value: 'tastytrade', label: 'Tastytrade' }, { value: 'ibkr', label: 'IBKR' }, { value: 'iol', label: 'IOL' },
];
const usd = (n: number | null | undefined) => fmtAmount(n, 'USD');
const fecha = (iso?: string | null) => iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '';

export function CarteraDetalle({ onNavigate }: { onNavigate: (tab: Tab) => void }) {
  const [scope, setScope] = useState<CarteraScope>('all');
  const [data, setData] = useState<Partial<Record<CarteraScope, Detalle>>>({});
  const [error, setError] = useState<string | null>(null);
  const [exposicion, setExposicion] = useState<Exposicion | null | undefined>();

  useEffect(() => {
    if (scope === 'tastytrade') return;
    let active = true;
    setError(null);
    fetchCarteraDetalle(scope).then(d => { if (active) setData(prev => ({ ...prev, [scope]: d })); })
      .catch(() => { if (active) setError('No se pudo leer la cartera.'); });
    return () => { active = false; };
  }, [scope]);
  useEffect(() => {
    let active = true;
    fetchExposicion().then(e => { if (active) setExposicion(e); }).catch(() => { if (active) setExposicion(null); });
    return () => { active = false; };
  }, []);

  // Una cuenta sin conectar no se ofrece como filtro (se dice en Cuentas, con su estado).
  const conectadas = data.all?.brokers.filter(b => b.status === 'ok' || b.status === 'partial').map(b => b.id);
  const options = SCOPES.map(o => ({ ...o, disabled: o.value === 'all' || !conectadas || conectadas.includes(o.value) ? undefined : 'Sin datos de esta cuenta' }));
  const d = scope === 'tastytrade' ? undefined : data[scope];

  return <div className="cd">
    <header className="cd-head">
      <h1>Cartera</h1>
      <Segmented label="Cuenta" value={scope} options={options} onChange={setScope}/>
    </header>
    {scope === 'tastytrade' ? <Resumen onNavigate={onNavigate}/>
      : error && !d ? <p className="cd-msg" role="alert">{error}</p>
      : !d ? <p className="cd-msg">Leyendo la cartera…</p>
      : <Contenido d={d} exposicion={scope === 'all' ? exposicion : undefined} onTastytrade={() => setScope('tastytrade')}/>}
  </div>;
}

function Contenido({ d, exposicion, onTastytrade }: { d: Detalle; exposicion?: Exposicion | null; onTastytrade: () => void }) {
  const cuentas = d.brokers.filter(b => b.status !== 'excluded' && (d.scope === 'all' || b.id === d.scope));
  const spreads = d.scope === 'all' ? d.positions.length : 0;
  return <>
    <FigureStrip label="Valor de la cartera" figures={[
      { label: 'Valor', value: usd(d.netLiq), main: true },
      { label: 'Efectivo', value: usd(d.cash), delta: exposicion?.cashPct != null ? fmtShare(exposicion.cashPct) : undefined },
    ]}/>
    <div className={'cd-grid' + (exposicion === undefined ? ' single' : '')}>
      {exposicion !== undefined && <section className="cd-card" aria-label="Exposición">
        <h2>Exposición <HelpTip term="Exposición">Acciones, ETF y CEDEAR por su valor de mercado; opciones por delta × cantidad × multiplicador × precio del subyacente. Bonos, letras y fondos no se miden en delta y van aparte.</HelpTip></h2>
        {exposicion === null ? <p className="cd-msg" role="alert">No se pudo calcular la exposición.</p> : <ExposicionLista e={exposicion}/>}
      </section>}
      <section className="cd-card" aria-label="Cuentas">
        <h2>Cuentas</h2>
        <ul className="cd-accounts">{cuentas.map(b => <Cuenta key={b.id} b={b}/>)}</ul>
        {d.fxRate != null && <p className="cd-fx">Pesos al {d.fxName ?? 'MEP'} {d.fxRate.toLocaleString('es-AR')}</p>}
      </section>
    </div>
    <section className="cd-card" aria-label="Posiciones">
      <h2>Posiciones</h2>
      {spreads > 0 && <button type="button" className="cd-link" onClick={onTastytrade}>
        {spreads === 1 ? '1 spread de opciones' : `${spreads} spreads de opciones`} en Tastytrade <ChevronRight size={16}/></button>}
      {d.holdings.length === 0 ? <p className="cd-msg">Sin posiciones abiertas.</p>
        : <DataTable label="Posiciones" rows={d.holdings} rowKey={h => `${h.broker}:${h.symbol}:${h.kind}`} columns={columnas(d.scope === 'all', d.brokers)}/>}
    </section>
  </>;
}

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

function ExposicionLista({ e }: { e: Exposicion }) {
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
        <span className="cd-exp-value">{usd(r.exposureUsd)}</span></li>)}</ul>}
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
