import React, { useEffect, useState } from 'react';
import { LineChart, MessageSquare } from 'lucide-react';
import { fmtCurrency } from '../../utils/formatters';
import { Cartera, Exposicion, fetchExposicion } from '../../api/hoy';
import { Row, brokerState, filasDe, weight } from '../hoy/CarteraUnificada';
import type { ChatRef } from '../lab/LabChatPane';
import { AMBITOS, Ambito, scopeOf } from '../../store/useMesaStore';
import { useMesaWork } from './MesaLayout';

const dia = (iso?: string | null) => iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toLocaleDateString('es-AR', { day: 'numeric', month: 'numeric' }) : '';
const METHOD: Record<string, string> = { value: 'por valor', delta: 'por delta' };
const pct1 = (n: number) => n.toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' %';

/** Corte del ámbito: la fecha más vieja entre sus cuentas con datos. */
export function corteDe(cartera: Cartera | null, scope: string[] | null): string | undefined {
  return (cartera?.brokers ?? []).filter(b => b.status === 'ok' && (!scope || scope.includes(b.id))).map(b => b.asOf).filter((d): d is string => !!d).sort()[0];
}

/** Lo que el trader está mirando, como referencias del chat: el ámbito con su corte y la fila elegida. */
export function refsDe(ambito: Ambito, cartera: Cartera | null, sel: Row | null, extra: ChatRef[] = [], cuenta: string | null = null): ChatRef[] {
  const scope = scopeOf(ambito, (cartera?.brokers ?? []).map(b => b.id));
  const corte = corteDe(cartera, scope);
  const label = AMBITOS.find(a => a.id === ambito)!.label;
  return [
    { id: 'ambito:' + ambito, label: `${label}${corte ? ' · corte ' + dia(corte) : ''}` },
    ...(cuenta && !sel ? [{ id: 'cuenta:' + cuenta, label: cartera?.brokers?.find(b => b.id === cuenta)?.name ?? cuenta }] : []),
    ...(sel ? [{ id: 'sel:' + sel.key, label: sel.symbol ?? 'Efectivo' }] : []),
    ...extra,
  ];
}

/**
 * Detalle de la fila elegida (WS-0118): dónde está, cuánto pesa en el ámbito, la exposición directa que calcula la API
 * y qué sabemos de por qué la tenemos (si no lo sabemos, lo dice). Desde acá se pregunta, se abre el gráfico o la Cartera.
 */
export function Detalle({ row, cartera, ambito, onAsk, onChart }: { row: Row | null; cartera: Cartera | null; ambito: Ambito;
  onAsk: () => void; onChart?: (symbol: string) => void }) {
  const work = useMesaWork();
  const [expo, setExpo] = useState<Exposicion | null>(null);
  const [expoError, setExpoError] = useState(false);
  const cash = row?.symbol == null;
  useEffect(() => {
    setExpo(null); setExpoError(false);
    if (!row?.symbol) return;
    let active = true;
    fetchExposicion(row.symbol).then(e => { if (active) setExpo(e); }).catch(() => { if (active) setExpoError(true); });
    return () => { active = false; };
  }, [row?.symbol]);
  if (!row || !cartera) return <p className="mz-quiet">Elegí una fila de la cartera para ver su detalle.</p>;

  const brokers = cartera.brokers ?? [];
  const bname = (id: string) => brokers.find(b => b.id === id)?.name ?? id;
  const scope = scopeOf(ambito, brokers.map(b => b.id));
  const inScope = (id: string) => !scope || scope.includes(id);
  const total = scope ? brokers.filter(b => inScope(b.id)).reduce((a, b) => a + (b.totalUsd ?? 0), 0) : cartera.totalUsd ?? 0;
  const lines = cash
    ? (cartera.cash ?? []).filter(c => inScope(c.broker ?? '') && (c.amountUsd ?? 0) >= 1).map(c => ({ k: `${c.broker}:${c.currency}`, broker: c.broker ?? '', what: (c.currency ?? '') + ' disponible', usd: c.amountUsd ?? 0 }))
    : (cartera.positions ?? []).filter(p => p.symbol === row.symbol && inScope(p.broker)).map(p => ({ k: `${p.broker}:${p.type}`, broker: p.broker, what: p.description || p.type, usd: p.marketValueUsd ?? 0 }));
  const sum = lines.reduce((a, l) => a + l.usd, 0);
  const label = AMBITOS.find(a => a.id === ambito)!.label;

  return <div className="mz-detail">
    <header>
      <h2>{cash ? 'Efectivo' : row.asset}</h2>
      {!cash && row.detail && <p className="mz-quiet">{row.detail}</p>}
    </header>
    <div className="mz-kpi"><strong>{fmtCurrency(sum)}</strong><span>{weight(sum, total)} de {label}</span></div>

    {!cash && row.symbol && work && <div className="mz-chart" aria-label={'Gráfico de ' + row.symbol}>{work.renderChart(row.symbol)}</div>}
    <h3>{cash ? 'Por cuenta' : 'Dónde está'}</h3>
    {lines.map(l => <div className="mz-line" key={l.k}><span>{bname(l.broker)} <em>{l.what}</em></span><span className="n">{fmtCurrency(l.usd)}</span></div>)}
    {cash && <p className="mz-quiet">Función: sin definir. Cada cuenta es caja aparte; no se suma para comprar en otra.</p>}

    {!cash && <>
      <h3>Exposición directa</h3>
      {expoError ? <p className="mz-quiet">No se pudo leer la exposición.</p>
        : !expo ? <p className="mz-quiet">Leyendo…</p>
        : expo.totalUsd ? <>
          <div className="mz-line"><span>Toda la cartera</span><span className="n">{fmtCurrency(expo.totalUsd)} · {pct1(expo.pctOfPortfolio)}</span></div>
          {expo.rows.map((r, i) => <div className="mz-line sub" key={i}><span>{bname(r.broker)} <em>{r.symbol} · {METHOD[r.method] ?? r.method}</em></span><span className="n">{fmtCurrency(r.exposureUsd)}</span></div>)}
          {[...expo.missing, ...expo.notes].map((n, i) => <p className="mz-quiet" key={i}>{n}</p>)}
        </> : <p className="mz-quiet">Sin exposición directa medida.</p>}
      <h3>Por qué la tenemos</h3>
      <p className="mz-quiet">Sin motivo registrado.</p>
    </>}

    <div className="mz-actions">
      <button type="button" className="mz-btn primary" onClick={onAsk}><MessageSquare size={15}/> Preguntar</button>
      {!cash && row.symbol && onChart && <button type="button" className="mz-btn" onClick={() => onChart(row.symbol!)}><LineChart size={15}/> Abrir en Mercado</button>}
    </div>
  </div>;
}

const hora = (iso?: string | null) => iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toLocaleString('es-AR', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '';

/**
 * Resumen de una cuenta (WS-0118): reemplaza el «Detalle por cuenta» viejo, que sólo leía Tastytrade. Sale de la cartera
 * consolidada (las tres cuentas): total, peso en el patrimonio, estado y hora del dato, efectivo y sus posiciones.
 */
export function CuentaDetalle({ id, cartera, onAsk, onRow }: { id: string; cartera: Cartera; onAsk: () => void; onRow: (row: Row) => void }) {
  const b = cartera.brokers?.find(x => x.id === id);
  if (!b) return <p className="mz-quiet">Esa cuenta no está en la cartera.</p>;
  const [tone, estado] = brokerState(b);
  const { rows } = filasDe(cartera, [id]);
  const caja = rows.filter(r => r.symbol == null);
  const pos = rows.filter(r => r.symbol != null);
  const total = b.totalUsd ?? 0;
  return <div className="mz-detail">
    <header><h2>{b.name}</h2><p className="mz-quiet"><span className={'cu-pill ' + tone}>{estado}</span>{b.asOf ? ` · dato del ${hora(b.asOf)}` : ''}</p></header>
    <div className="mz-kpi"><strong>{b.totalUsd != null ? fmtCurrency(total) : '—'}</strong><span>{weight(total, cartera.totalUsd ?? 0)} del patrimonio</span></div>
    {b.message && <p className="mz-quiet">{b.message}</p>}
    <h3>Efectivo</h3>
    {caja.length ? caja.map(r => <div className="mz-line" key={r.key}><span>{r.asset}</span><span className="n">{fmtCurrency(r.usd)} · {weight(r.usd, total)}</span></div>)
      : <p className="mz-quiet">Sin efectivo informado.</p>}
    <h3>Posiciones · {pos.length}</h3>
    {pos.map(r => <button type="button" className="mz-line mz-line-btn" key={r.key} onClick={() => onRow(r)}><span>{r.asset} <em>{r.type}</em></span><span className="n">{fmtCurrency(r.usd)} · {weight(r.usd, total)}</span></button>)}
    <div className="mz-actions"><button type="button" className="mz-btn primary" onClick={onAsk}><MessageSquare size={15}/> Preguntar</button></div>
  </div>;
}
