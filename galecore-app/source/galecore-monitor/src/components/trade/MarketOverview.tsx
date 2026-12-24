import React from 'react';
import type { Expiry, TradeEvent, TradeState } from '../../api/trade';
import { day, num, pct, tone } from './format';
import { amount, deltaUnit, metricName } from './MarketEvidence';
import { Spark } from './charts';
import { HelpTip } from '../common/HelpTip';

export function Horizon({ term, selected, choose, events }: {
  events: TradeEvent[]; term: Expiry[]; selected: Expiry; choose: (label: string) => void;
}) {
  const ivs = term.flatMap(e => e.atmIv == null ? [] : [e.atmIv]);
  const max = ivs.length ? Math.max(...ivs) : 0;
  const min = ivs.length ? Math.min(...ivs) : 0;
  const days = Math.max(...term.map(t => t.dte), 1);
  const x = (d: number) => 3 + 94 * d / days;
  const y = (iv: number) => 64 - 36 * (iv - min) / (max - min || 1);
  return <section className="tr-horizon" aria-label="Horizonte de SPY">
    <label className="tr-field">Vencimiento
      <select value={selected.label} onChange={e => choose(e.target.value)}>
        {term.map(t => <option key={t.label} value={t.label}>{day(t.label, true)} · {t.dte} DTE</option>)}
      </select>
    </label>
    <div>IV ATM<b>{pct(selected.atmIv, 2, false)}</b></div>
    <div>Straddle ATM<b>{selected.straddle == null ? '—' : num(selected.straddle) + ' USD'}</b></div>
    <div>Mov. implícito<b>{selected.straddlePct == null ? '—' : '±' + pct(selected.straddlePct, 2, false)}</b></div>
    <div className="tr-curve" role="group" aria-label="IV ATM por días al vencimiento">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {term.map((t,i) => {
          const prev = term[i-1];
          return prev?.atmIv != null && t.atmIv != null && <line key={t.label} x1={x(prev.dte)} y1={y(prev.atmIv)} x2={x(t.dte)} y2={y(t.atmIv)}/>;
        })}
      </svg>
      {events.filter(e => e.days >= 0 && e.days <= days && ['macro','fed','balance'].includes(e.kind)).map((e,i) =>
        <i key={i} style={{left:x(e.days)+'%'}} title={day(e.date)+' · '+e.name}/>)}
      {term.map(t => <button type="button" key={t.label} className={t.atmIv == null ? 'missing' : ''} aria-pressed={selected.label === t.label}
        style={{left:x(t.dte)+'%', top:(t.atmIv == null ? 50 : y(t.atmIv))+'%'}}
        aria-label={day(t.label,true)+' · IV ATM '+pct(t.atmIv,2,false)}
        title={day(t.label, true) + ' · IV ATM ' + pct(t.atmIv, 2, false)} onClick={() => choose(t.label)}>
        <span>{t.atmIv == null ? '—' : num(t.atmIv, 1)}</span>
        <b>{t.dte+'d'}</b>
      </button>)}
    </div>
  </section>;
}

const groups = [
  ['Volatilidad', ['vol.vix', 'VIX 30d'], ['vol.rv21', 'RV SPY 21r'], ['vol.prima', 'VIX−RV SPY 21r'], ['vol.corta', 'VIX9D / VIX'], ['vol.vvix', 'VVIX']],
  ['Macro', ['macro.corr', 'SPY/TLT 63r'], ['macro.credito', 'HYG resid. 5r'], ['macro.dolar', 'Dólar 5r'], ['macro.oro', 'Oro 5r'], ['macro.bonos', 'Bonos 5r']],
  ['Participación', ['interna.sectores', 'Sobre MM50'], ['interna.iguales', 'RSP−SPY 21r'], ['interna.chicas', 'IWM−SPY 21r'], ['interna.gigantes', 'Gig.−SPY 21r'], ['interna.dispersion', 'Dispersión 5r']],
] as const;

export function MarketOverview({ state, active, select, relations, related }: {
  related: string[]; state: TradeState; active: string; select: (id: string) => void; relations: () => void;
}) {
  const gaps = state.relations.filter(r => r.percentile != null && r.gap != null)
    .sort((a, b) => Math.abs(b.percentile! - 50) - Math.abs(a.percentile! - 50)).slice(0, 6);
  return <>
    <div className="tr-gaps">
      <button type="button" onClick={relations}>Desvíos vs. SPY ↗</button>
      <HelpTip term="Desvíos vs. SPY">Movimiento de 5 ruedas menos el esperado según SPY. Primero los percentiles más extremos del año.</HelpTip>
      {gaps.map(r => <span key={r.symbol} title={r.name + ' · ' + r.state}>{r.symbol} <b className={'num' + tone(r.gap)}>{num(r.gap, 2, true)} {r.unit}</b></span>)}
      {!gaps.length && 'Sin datos'}
    </div>
    <div className="tr-scan tr-metrics">{groups.map(([title, ...rows]) => <section key={title}>
      <h3><strong>{title}</strong><span>Valor</span><span>Δ 1r</span><span className="tr-history">1 año</span><span title="Percentil del último año">P 1a</span></h3>
      {rows.map(([id, name]) => {
        const m = state.metrics.find(item => item.id === id);
        if (!m) return null;
        return <button type="button" key={id} className={related.includes(id) ? "linked" : undefined} aria-pressed={active === id} onClick={() => select(id)}
          title={metricName(m) + ' · Δ en ' + (deltaUnit(m) || 'unidades') + ' · ' + (m.missing || m.definition)}>
          <span>{name}</span>
          <b className="num">{amount(m)}</b>
          <span className={'num' + tone(m.change1)}>{num(m.change1, 2, true)}</span>
          <Spark values={m.series} label={m.name}/>
          <span className="tr-rank" title="Percentil anual">{num(m.percentile,0)}
            {m.percentile != null && <i style={{left:m.percentile+'%'}}/>}</span>
        </button>;
      })}
    </section>)}</div>
  </>;
}
