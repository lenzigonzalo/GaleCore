import React from 'react';
import { fmtCurrency } from '../../utils/formatters';
import { Cartera, CarteraBroker } from '../../api/hoy';
import './CarteraUnificada.css';

/**
 * Piezas de la cartera unificada (WS-0107/0118), compartidas por la Mesa y la Cartera: las filas (posiciones y efectivo
 * de las cuentas del ámbito, en USD como los da la API; ARS al MEP), la distribución por tipo y la tabla. Una sola tabla
 * con el mismo comportamiento en las dos vistas: la Mesa muestra las primeras, la Cartera todas y agrupadas.
 */
const TYPE: Record<string, string> = { ACCIONES: 'Acción', CEDEARS: 'CEDEAR', 'TIT. PUBLICOS': 'Bono', 'Fondo Común de Inversión': 'FCI', Equity: 'Acción', STK: 'Acción · ETF', ETF: 'ETF', 'Equity Option': 'Opción', Efectivo: 'Efectivo' };
const TONE: Record<string, string> = { Acción: 'blue', 'Acción · ETF': 'blue', ETF: 'blue', CEDEAR: 'violet', Bono: 'amber', FCI: 'gray', Opción: 'teal', Efectivo: 'green' };
const hour = (iso?: string | null) => iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
export function brokerState(b: CarteraBroker): [string, string] {
  if (b.status !== 'ok') return ['off', 'sin datos'];
  return b.isClose ? ['close', 'al cierre'] : ['live', 'en vivo'];
}
// Peso con un decimal; «<0,1 %» cuando redondear escondería una tenencia chica (UX A4). Un saldo negativo (deuda,
// descubierto) pesa en negativo: no se esconde como «0 %».
export const weight = (n: number, total: number) => {
  if (!total || n === 0) return '0 %';
  const w = Math.abs(n / total * 100);
  const sign = n < 0 ? '−' : '';
  return w < 0.1 ? sign + '<0,1 %' : sign + w.toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' %';
};
const signed = (n?: number | null) => n == null ? '' : (n > 0 ? '+' : '') + fmtCurrency(n);
export const Pill = ({ tone, children }: { tone: string; children: React.ReactNode }) => <span className={'cu-pill ' + tone}>{children}</span>;

/** Una fila de la tabla. `key` es estable (cuenta + activo): la selección no se pierde si la lista se reordena. */
export interface Row { key: string; asset: string; symbol: string | null; detail?: string; type: string; broker: string; currency: string; usd: number; pnl?: number | null }

/** Filas del ámbito (scope null = todas las cuentas) y su total: Global usa el total de la API; un ámbito, la suma de sus cuentas. */
export function filasDe(cartera: Cartera, scope: string[] | null): { rows: Row[]; total: number } {
  const inScope = (b: string) => !scope || scope.includes(b);
  const rows: Row[] = [
    ...(cartera.positions ?? []).filter(p => inScope(p.broker)).map(p => ({ key: `p:${p.broker}:${p.symbol}:${p.type}`, asset: p.symbol, symbol: p.symbol, detail: p.description,
      type: TYPE[p.type] ?? p.type, broker: p.broker, currency: p.currency ?? 'USD', usd: p.marketValueUsd ?? 0, pnl: p.pnlUsd })),
    ...(cartera.cash ?? []).filter(c => Math.abs(c.amountUsd ?? 0) >= 1 && inScope(c.broker ?? '')).map(c => ({ key: `c:${c.broker}:${c.currency}`, asset: (c.currency ?? '') + ' disponible', symbol: null,
      type: 'Efectivo', broker: c.broker ?? '', currency: c.currency ?? '', usd: c.amountUsd ?? 0, pnl: null })),
  ].sort((a, b) => b.usd - a.usd);
  const total = scope ? (cartera.brokers ?? []).filter(b => inScope(b.id)).reduce((a, b) => a + (b.totalUsd ?? 0), 0) : cartera.totalUsd ?? 0;
  return { rows, total };
}

/** Distribución por tipo: una barra apilada y su leyenda. Clic en un tipo filtra la tabla; otro clic lo suelta. */
export function Distribucion({ rows, total, filtro, onFiltro }: { rows: Row[]; total: number; filtro: string | null; onFiltro: (tipo: string | null) => void }) {
  const byType = Object.entries(rows.reduce<Record<string, number>>((a, r) => ({ ...a, [r.type]: (a[r.type] ?? 0) + r.usd }), {})).sort((a, b) => b[1] - a[1]);
  return <div className="cu-dist" role="group" aria-label="Distribución por tipo">
    <div className="cu-stack" aria-hidden="true">{byType.map(([t, v]) => <i key={t} className={(TONE[t] ?? 'gray') + (filtro && filtro !== t ? ' dim' : '')} style={{ flexGrow: v }} title={`${t} · ${weight(v, total)}`} onClick={() => onFiltro(filtro === t ? null : t)}/>)}</div>
    <ul className="cu-legend">{byType.map(([t, v]) => <li key={t}>
      <button type="button" aria-pressed={filtro === t} className={filtro === t ? 'on' : filtro ? 'dim' : ''} onClick={() => onFiltro(filtro === t ? null : t)}>
        <span className={'cu-dot ' + (TONE[t] ?? 'gray')}/>{t}<b>{weight(v, total)}</b></button></li>)}</ul>
  </div>;
}

/** Cuentas del ámbito con su estado (en vivo / al cierre / sin datos); clic filtra la tabla. */
export function Cuentas({ cartera, scope, filtro, onFiltro }: { cartera: Cartera; scope: string[] | null; filtro: string | null; onFiltro: (id: string | null) => void }) {
  const brokers = (cartera.brokers ?? []).filter(b => !scope || scope.includes(b.id));
  return <div className="cu-accounts">
    <ul className="cu-brokers">{brokers.map(b => { const [cls, txt] = brokerState(b); return <li key={b.id}>
      <button type="button" disabled={b.status !== 'ok'} aria-pressed={filtro === b.id} className={filtro === b.id ? 'on' : ''} title={b.message ?? hour(b.asOf)} onClick={() => onFiltro(filtro === b.id ? null : b.id)}>
        <span className="cu-bname">{b.name}</span><span className="cu-bval">{b.totalUsd != null ? fmtCurrency(b.totalUsd) : '—'}</span><Pill tone={cls}>{txt}</Pill></button></li>; })}</ul>
    {cartera.fx?.rate && <p className="cu-note">Pesos al {cartera.fx.name ?? 'MEP'} {cartera.fx.rate.toLocaleString('es-AR')} · {hour(cartera.fx.asOf)}</p>}
  </div>;
}

export type Agrupar = 'ninguno' | 'activo' | 'tipo' | 'cuenta' | 'moneda';
export const AGRUPAR: { id: Agrupar; label: string }[] = [{ id: 'ninguno', label: 'Posición' }, { id: 'activo', label: 'Activo' }, { id: 'tipo', label: 'Tipo' }, { id: 'cuenta', label: 'Cuenta' }, { id: 'moneda', label: 'Moneda' }];

/** La tabla de posiciones: filas seleccionables (clic, Enter o espacio), agrupables, pesos sobre el total del ámbito. */
export function Tabla({ rows, total, brokerName, selected, onSelect, agrupar = 'ninguno', limite, hideCuenta = false, cambio }: { rows: Row[]; total: number; brokerName: (id: string) => string;
  selected?: string | null; onSelect?: (row: Row) => void; agrupar?: Agrupar; limite?: number;
  /** Con una sola cuenta elegida, la columna Cuenta sobra. */ hideCuenta?: boolean;
  /** Qué cambió en la fila entre las dos últimas fotos de cierre (lo da la API). */ cambio?: (row: Row) => { kind: string; difference?: number } | undefined }) {
  const shown = limite ? rows.slice(0, limite) : rows;
  const groupKey = (r: Row) => agrupar === 'activo' ? (r.symbol ?? 'Efectivo') : agrupar === 'tipo' ? r.type : agrupar === 'cuenta' ? brokerName(r.broker) : agrupar === 'moneda' ? r.currency || '—' : '';
  const groups = agrupar === 'ninguno' ? [{ name: '', rows: shown }]
    : Object.entries(shown.reduce<Record<string, Row[]>>((a, r) => ({ ...a, [groupKey(r)]: [...(a[groupKey(r)] ?? []), r] }), {}))
      .map(([name, list]) => ({ name, rows: list })).sort((a, b) => b.rows.reduce((s, r) => s + r.usd, 0) - a.rows.reduce((s, r) => s + r.usd, 0));
  const chg = (r: Row) => { const c = cambio?.(r); if (!c) return null;
    const txt = c.kind === 'alta' ? 'nueva' : c.difference != null ? (c.difference > 0 ? '+' : '−') + Math.abs(c.difference).toLocaleString('es-AR') : 'cambió';
    return <span className="cu-chg" title="Cambio de cantidad entre las dos últimas fotos de cierre">{txt}</span>; };
  const row = (r: Row) => <tr key={r.key} className={(onSelect ? 'cu-row' : '') + (selected === r.key ? ' sel' : '')} aria-selected={onSelect ? selected === r.key : undefined}
    tabIndex={onSelect ? 0 : undefined} onClick={onSelect ? () => onSelect(r) : undefined}
    onKeyDown={onSelect ? e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(r); } } : undefined}>
    <td title={r.detail}><span className="cu-sym">{r.asset}</span>{chg(r)}{r.detail && r.detail !== r.asset && <span className="cu-desc">{r.detail}</span>}</td>
    <td className="cu-sub">{r.type}</td>{!hideCuenta && <td className="cu-sub">{brokerName(r.broker)}</td>}
    <td className="n">{fmtCurrency(r.usd)}</td><td className="n">{weight(r.usd, total)}</td>
    <td className={'n ' + (r.pnl == null ? '' : r.pnl < 0 ? 'neg' : 'pos')}>{signed(r.pnl)}</td></tr>;
  return <table className="cu-table">
    <colgroup><col/><col style={{ width: 104 }}/>{!hideCuenta && <col style={{ width: 104 }}/>}<col style={{ width: 96 }}/><col style={{ width: 72 }}/><col style={{ width: 84 }}/></colgroup>
    <thead><tr><th>Activo</th><th>Tipo</th>{!hideCuenta && <th>Cuenta</th>}<th className="n">Valor USD</th><th className="n">Peso</th><th className="n" title="Resultado no realizado que informa cada cuenta">Resultado</th></tr></thead>
    {groups.map(g => <tbody key={g.name || 'todas'}>
      {g.name && <tr className="cu-group"><th colSpan={hideCuenta ? 2 : 3} scope="rowgroup">{g.name}</th>
        <td className="n">{fmtCurrency(g.rows.reduce((s, r) => s + r.usd, 0))}</td><td className="n">{weight(g.rows.reduce((s, r) => s + r.usd, 0), total)}</td><td/></tr>}
      {g.rows.map(row)}</tbody>)}
  </table>;
}
