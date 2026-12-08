import React, { useEffect, useState } from 'react';
import { ChevronRight, MessageSquare } from 'lucide-react';
import { fmtCurrency } from '../../utils/formatters';
import { Cambios, Cartera, Historia, fetchCambios, fetchHistoria } from '../../api/hoy';
import { NetLiqChart } from '../account/NetLiqChart';
import { Resumen } from '../../pages/Resumen';
import { AGRUPAR, Agrupar, Row, Tabla, brokerState, filasDe } from '../hoy/CarteraUnificada';
import { useMesaStore } from '../../store/useMesaStore';
import { useFichas } from './useFichas';
import { MesaLayout, useMesaWork } from './MesaLayout';
import { Detalle } from './Detalle';
import { useOfferRefs } from '../lab/chatRefs';
import { refCuenta, refPosicion } from './refs';
import './Mesa.css';

/**
 * La Mesa (WS-0118): el escritorio diario con el equipo. A la izquierda la situación y la cartera (resumen: la vista
 * completa es Cartera); a la derecha, en pestañas que conservan su estado, lo que preparó la mesa, el detalle de lo
 * elegido y el chat. Montos y exposición vienen de la API; el front sólo suma lo que ya da (subtotal de un ámbito).
 */
// Una fecha de día («2026-12-04») es ese día en cualquier huso: leída como UTC, en Argentina caía el anterior.
const dia = (iso?: string | null) => !iso ? '' : /^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${Number(iso.slice(8, 10))}/${Number(iso.slice(5, 7))}`
  : !Number.isNaN(Date.parse(iso)) ? new Date(iso).toLocaleDateString('es-AR', { day: 'numeric', month: 'numeric' }) : '';

/** Cuentas como pestañas: Todos y una por cuenta conectada, cada una con su patrimonio y la vigencia de su dato. */
function CuentasTabs({ cartera, cuenta, onCuenta }: { cartera: Cartera; cuenta: string | null; onCuenta: (id: string | null) => void }) {
  const brokers = (cartera.brokers ?? []).filter(b => b.status !== 'excluded');
  const faltan = brokers.filter(b => b.status !== 'ok').length;
  const tab = (id: string | null, name: string, value: number | null | undefined, meta: string, off = false) =>
    <button key={id ?? 'todos'} type="button" role="tab" aria-selected={cuenta === id} disabled={off} className={'mz-acct' + (cuenta === id ? ' on' : '')} onClick={() => onCuenta(id)}>
      <span>{name}</span><strong>{value != null ? fmtCurrency(value) : '—'}</strong><small className={off ? 'warn' : ''}>{meta}</small></button>;
  return <div className="mz-accts" role="tablist" aria-label="Cuenta">
    {tab(null, 'Todos', cartera.totalUsd, faltan ? `falta ${faltan} de ${brokers.length}` : `${brokers.length} cuentas`)}
    {brokers.map(b => { const [, estado] = brokerState(b); return tab(b.id, b.name, b.totalUsd, b.status !== 'ok' ? 'sin datos' : b.isClose && (b.reportDate || b.asOf) ? `cierre ${dia(b.reportDate || b.asOf)}` : estado, b.status !== 'ok'); })}
  </div>;
}

/**
 * Evolución del patrimonio de lo elegido (fotos diarias de la API, WS-0120: incluye aportes y retiros, no es
 * rendimiento). Un día cuenta sólo si tiene dato de todas las cuentas elegidas. Con pocas fotos lo dice, no inventa.
 */
function Evolucion({ scope, total }: { scope: string[] | null; total: number }) {
  const [historia, setHistoria] = useState<Historia | null>(null);
  useEffect(() => { let on = true; fetchHistoria(365).then(h => { if (on) setHistoria(h); }).catch(() => { if (on) setHistoria({ points: [], note: '' }); }); return () => { on = false; }; }, []);
  const puntos = (historia?.points ?? []).map(p => {
    const bs = p.brokers.filter(x => !scope || scope.includes(x.broker));
    const ok = bs.length > 0 && bs.every(x => x.totalUsd != null) && (scope ? bs.length === scope.length : p.complete);
    return ok ? { time: p.date.length === 10 ? p.date + 'T12:00:00' : p.date, value: bs.reduce((a, x) => a + (x.totalUsd ?? 0), 0) } : null;
  }).filter((p): p is { time: string; value: number } => !!p);
  const serie = puntos.length ? [...puntos, { time: new Date().toISOString(), value: total }] : [];
  const delta = serie.length > 1 ? total - serie[0].value : null;
  if (!historia) return <div className="mz-evo"><p className="mz-quiet">Leyendo la evolución…</p></div>;
  return <div className="mz-evo">
    {delta != null && <p className="mz-evo-head"><span className={delta >= 0 ? 'pos' : 'neg'}>{delta >= 0 ? '+' : '−'}{fmtCurrency(Math.abs(delta))}</span> desde el {dia(serie[0].time)} <em>· incluye aportes y retiros</em></p>}
    {serie.length > 2 ? <NetLiqChart points={serie} up={(delta ?? 0) >= 0} label="Evolución del patrimonio"/>
      : <p className="mz-quiet">{puntos.length ? `Hay ${puntos.length === 1 ? 'una foto diaria completa' : puntos.length + ' fotos diarias completas'} (desde el ${dia(puntos[0].time)}); la curva se arma con cada cierre.` : 'Todavía no hay fotos diarias completas de estas cuentas.'}</p>}
  </div>;
}

/**
 * Inicio (WS-0118, MVP 08/12): Todos o una cuenta, su evolución y sus posiciones. Tastytrade muestra su vista de
 * producción (capital, griegas, spreads). Sin panel fijo: Detalle y Chat se abren a pedido.
 */
export function Mesa({ visible = true }: { visible?: boolean }) {
  const work = useMesaWork();
  const fichas = useFichas();
  const { cartera, carteraError, sel, cuenta } = useMesaStore();
  const { loadCartera, select, selectCuenta, setSide, closeSide } = useMesaStore.getState();
  const [agrupar, setAgrupar] = useState<Agrupar>('ninguno');
  const [cambios, setCambios] = useState<Cambios | null>(null);
  useEffect(() => { void loadCartera(); }, [loadCartera]);
  useEffect(() => { let on = true; fetchCambios().then(c => { if (on) setCambios(c); }).catch(() => { if (on) setCambios(null); }); return () => { on = false; }; }, []);
  const scope = cuenta ? [cuenta] : null;
  const { rows, total } = cartera ? filasDe(cartera, scope) : { rows: [], total: 0 };
  const brokerName = (id: string) => cartera?.brokers?.find(b => b.id === id)?.name ?? id;
  const elegirFila = (r: Row) => { const again = sel?.key === r.key; select(again ? null : r); if (again) closeSide('mesa'); else setSide('mesa', 'detalle'); };
  const elegirCuenta = (id: string | null) => { select(null); selectCuenta(id); closeSide('mesa'); };
  // Qué cambió (cantidades entre las dos últimas fotos de cierre), sólo de las cuentas elegidas.
  const cambiosEn = (cambios?.changes ?? []).filter(c => !scope || scope.includes(c.broker));
  const cambio = (r: Row) => cambiosEn.find(c => c.broker === r.broker && c.symbol === r.symbol);
  const salieron = cambiosEn.filter(c => c.kind === 'baja');
  const pendiente = fichas.pending[0];
  const cuentaRef = cartera ? refCuenta(cartera, cuenta) : null;
  const selRef = cartera && sel ? refPosicion(sel, cartera, total, cuenta) : null;
  useOfferRefs('inicio', [cuentaRef, selRef].filter((r): r is NonNullable<typeof r> => !!r), visible);
  const preguntar = () => { if (selRef) work?.askAbout(selRef); else if (cuentaRef) work?.askAbout(cuentaRef); setSide('mesa', 'chat'); };
  const nota = [cambios?.from && cambios?.to ? `Cambios: cierre ${dia(cambios.from)} → ${dia(cambios.to)}${cambiosEn.length ? '' : ', sin cambios'}` : '',
    cartera?.fx?.rate ? `ARS al ${cartera.fx.name ?? 'MEP'} ${cartera.fx.rate.toLocaleString('es-AR')}` : ''].filter(Boolean).join(' · ');

  const main = <div className="mz">
    {pendiente && <button type="button" className="mz-pending" onClick={() => work?.openDecision(pendiente.ficha.id)}>
      <b>Para decidir{fichas.pending.length > 1 ? ` · ${fichas.pending.length}` : ''}</b><span>{pendiente.ficha.decision}</span><ChevronRight size={15}/></button>}
    {cartera && cartera.totalUsd != null ? <>
      <div className="mz-top">
        <CuentasTabs cartera={cartera} cuenta={cuenta} onCuenta={elegirCuenta}/>
        {work && <button type="button" className="mz-btn" onClick={() => setSide('mesa', 'chat')}><MessageSquare size={15}/> Chat</button>}
      </div>
      {cuenta === 'tastytrade' ? <div className="mz-account"><Resumen/></div> : <>
        <Evolucion scope={scope} total={total}/>
        <section className="mz-sec" aria-label="Posiciones">
          <div className="mz-controls">
            <h2>Posiciones</h2>
            <label>Agrupar por <select value={agrupar} onChange={e => setAgrupar(e.target.value as Agrupar)}>{AGRUPAR.filter(a => !(cuenta && a.id === 'cuenta')).map(a => <option key={a.id} value={a.id}>{a.label}</option>)}</select></label>
            {nota && <span className="mz-quiet mz-right">{nota}</span>}
          </div>
          <Tabla rows={rows} total={total} brokerName={brokerName} agrupar={agrupar} selected={sel?.key ?? null} onSelect={elegirFila} hideCuenta={!!cuenta} cambio={cambio}/>
          {salieron.map(c => <p key={c.broker + c.symbol} className="mz-quiet">Salió <b>{c.symbol}</b> de {brokerName(c.broker)}{c.amountUsd != null ? ` · ${fmtCurrency(c.amountUsd)}` : ''}</p>)}
        </section>
      </>}
    </> : <p className="mz-quiet">{carteraError ? 'No se pudo leer la cartera.' : 'Leyendo la cartera…'}</p>}
  </div>;

  return <MesaLayout view="mesa" visible={visible} onDemand main={main} panes={[
    { id: 'detalle', label: 'Detalle', content: <Detalle row={sel} cartera={cartera} ambito="global" cuenta={cuenta} onAsk={preguntar} onChart={work?.openChart}/> },
  ]}/>;
}
