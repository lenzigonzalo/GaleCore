import React, { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { fmtCurrency } from '../../utils/formatters';
import { Cartera, CarteraBroker } from '../../api/hoy';
import './CarteraUnificada.css';

// Boceto WS-0118 (06/12, v2 con feedback del owner): todo en una vista, brokers y exposición por tipo de activo lado a
// lado, tabla compacta con pills. Montos en USD como los da la API (ARS al MEP). La agrupación por tipo la hace el
// front sólo para el boceto: al acordarlo pasa a la API (API-first).
const TYPE: Record<string, string> = { ACCIONES: 'Acción', CEDEARS: 'CEDEAR', 'TIT. PUBLICOS': 'Bono', 'Fondo Común de Inversión': 'FCI', Equity: 'Acción', STK: 'Acción · ETF', ETF: 'ETF', 'Equity Option': 'Opción', Efectivo: 'Efectivo' };
const TONE: Record<string, string> = { Acción: 'blue', 'Acción · ETF': 'blue', ETF: 'blue', CEDEAR: 'violet', Bono: 'amber', FCI: 'gray', Opción: 'teal', Efectivo: 'green' };
const hour = (iso?: string | null) => iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
export function brokerState(b: CarteraBroker): [string, string] {
  if (b.status !== 'ok') return ['off', 'sin datos'];
  return b.isClose ? ['close', 'al cierre'] : ['live', 'en vivo'];
}
const pct = (n: number, total: number) => total ? Math.round(n / total * 100) : 0;
// Peso con un decimal; «<0,1 %» cuando redondear escondería una tenencia chica (UX A4).
export const weight = (n: number, total: number) => {
  if (!total || n <= 0) return '0 %';
  const w = n / total * 100;
  return w < 0.1 ? '<0,1 %' : w.toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' %';
};
const signed = (n?: number | null) => n == null ? '' : (n > 0 ? '+' : '') + fmtCurrency(n);
export const Pill = ({ tone, children }: { tone: string; children: React.ReactNode }) => <span className={'cu-pill ' + tone}>{children}</span>;

interface Row { key: string; asset: string; detail?: string; type: string; broker: string; usd: number; pnl?: number | null }

export function CarteraUnificada({ cartera, onDetail }: { cartera: Cartera; onDetail: () => void }) {
  const [filter, setFilter] = useState<string | null>(null);
  const brokers = cartera.brokers ?? [];
  const name = (id: string) => brokers.find(b => b.id === id)?.name ?? id;
  const all: Row[] = [
    ...(cartera.positions ?? []).map((p, i) => ({ key: 'p' + i, asset: p.symbol, detail: p.description, type: TYPE[p.type] ?? p.type, broker: p.broker, usd: p.marketValueUsd ?? 0, pnl: p.pnlUsd })),
    ...(cartera.cash ?? []).filter(c => (c.amountUsd ?? 0) >= 1).map((c, i) => ({ key: 'c' + i, asset: (c.currency ?? '') + ' disponible', type: 'Efectivo', broker: c.broker ?? '', usd: c.amountUsd ?? 0, pnl: null })),
  ];
  const total = cartera.totalUsd ?? 0;
  const byType = Object.entries(all.reduce<Record<string, number>>((a, r) => ({ ...a, [r.type]: (a[r.type] ?? 0) + r.usd }), {})).sort((a, b) => b[1] - a[1]);
  const rows = all.filter(r => !filter || r.broker === filter).sort((a, b) => b.usd - a.usd);
  return <div className="cu">
    <div className="cu-grid">
      <div className="cu-box">
        <div className="cu-head"><span>Total</span><strong className="cu-total">{fmtCurrency(total)}</strong></div>
        <ul className="cu-brokers">{brokers.map(b => { const [cls, txt] = brokerState(b); return <li key={b.id}>
          <button type="button" disabled={b.status !== 'ok'} className={filter === b.id ? 'on' : ''} title={b.message ?? hour(b.asOf)} onClick={() => setFilter(filter === b.id ? null : b.id)}>
            <span className="cu-bname">{b.name}</span><span className="cu-bval">{b.totalUsd != null ? fmtCurrency(b.totalUsd) : '—'}</span><Pill tone={cls}>{txt}</Pill></button></li>; })}</ul>
        {cartera.fx?.rate && <p className="cu-note">Pesos al {cartera.fx.name ?? 'MEP'} {cartera.fx.rate.toLocaleString('es-AR')} · {hour(cartera.fx.asOf)}</p>}
      </div>
      <div className="cu-box">
        <div className="cu-head"><span>Exposición por tipo</span></div>
        <ul className="cu-bars">{byType.map(([t, v]) => <li key={t}>
          <span className="cu-blabel">{t}</span><span className="cu-bar"><i className={TONE[t] ?? 'gray'} style={{ width: pct(v, total) + '%' }}/></span><span className="cu-bval">{weight(v, total)}</span></li>)}</ul>
      </div>
    </div>
    <div className="cu-tablehead"><span>Posiciones{filter ? ' · ' + name(filter) : ''}</span>
      {filter && <button type="button" className="cu-more" onClick={() => setFilter(null)}>Ver todas</button>}
      <button type="button" className="cu-more" onClick={onDetail}>Detalle por broker <ChevronRight size={14}/></button></div>
    <table className="cu-table">
      <colgroup><col/><col style={{ width: 96 }}/><col style={{ width: 110 }}/><col style={{ width: 110 }}/><col style={{ width: 80 }}/><col style={{ width: 100 }}/></colgroup>
      <thead><tr><th>Activo</th><th>Tipo</th><th>Cuenta</th><th className="n">Valor USD</th><th className="n">Peso</th><th className="n">Resultado</th></tr></thead>
      <tbody>{rows.map(r => <tr key={r.key}>
        <td title={r.detail}><span className="cu-sym">{r.asset}</span>{r.detail && r.detail !== r.asset && <span className="cu-desc">{r.detail}</span>}</td>
        <td className="cu-sub">{r.type}</td><td className="cu-sub">{name(r.broker)}</td>
        <td className="n">{fmtCurrency(r.usd)}</td><td className="n">{weight(r.usd, total)}</td>
        <td className={'n ' + (r.pnl == null ? '' : r.pnl < 0 ? 'neg' : 'pos')}>{signed(r.pnl)}</td></tr>)}</tbody>
    </table>
  </div>;
}
