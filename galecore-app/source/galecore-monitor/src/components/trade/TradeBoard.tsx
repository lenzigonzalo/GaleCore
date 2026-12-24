import { Evidence, evidenceIds, metricName } from './MarketEvidence';
import { Horizon, MarketOverview } from './MarketOverview';
import React, { useEffect, useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { HelpTip } from '../common/HelpTip';
import { Segmented } from '../common/Segmented';
import { Status, StatusTone } from '../common/Status';
import type { TradeChain, Metric, Situation, StructureBody, StructureView, TradeSource, TradeState } from '../../api/trade';
import { PercentileBar, Spark, XYChart } from './charts';
import { LEVEL_KINDS, TradeChart } from './TradeChart';
import { OptionsPanel } from './OptionsPanel';
import { clock, day, num, pct, tone } from './format';

type View = 'indicadores' | 'panorama' | 'volatilidad' | 'opciones' | 'relaciones' | 'eventos' | 'datos';
const VIEWS: { id: View; label: string }[] = [{ id: 'panorama', label: 'Panorama' }, { id: 'indicadores', label: 'Indicadores' }, { id: 'volatilidad', label: 'Volatilidad' }, { id: 'opciones', label: 'Opciones' }, { id: 'relaciones', label: 'Relaciones' }, { id: 'eventos', label: 'Eventos' }, { id: 'datos', label: 'Datos' }];
const FAMILIES = ['Precio', 'Volatilidad', 'Macro', 'Interna'];
const KEY = 'galecore:trade:board';
const HEALTH: Record<string, [StatusTone, string]> = { ok: ['ok', 'Al día'], delayed: ['warning', 'Con demora'], stale: ['warning', 'Vencido'], missing: ['error', 'Falta'] };

function saved(): { view: View; kinds: string[]; range: number } {
  const base = { view: 'panorama' as View, kinds: ['media', 'opciones', 'descontado'], range: 126 };
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) || '{}');
    if (stored.horizonVersion !== 2 && Array.isArray(stored.kinds) && !stored.kinds.includes('descontado')) {
      stored.kinds.push('descontado');
    }
    return { ...base, ...stored, horizonVersion: 2 };
  } catch { return base; }
}

/** El precio de una medida, con su unidad. */
const value = (m: Metric) => m.value == null ? '—' : `${num(m.value, m.unit === 'de 11' ? 0 : 2)}${m.unit && m.unit !== 'x' ? ' ' + m.unit : ''}`;

function SituationItem({ s, open, onToggle }: { s: Situation; open: boolean; onToggle: () => void }) {
  return <li className={'tr-sit' + (open ? ' open' : '')}>
    <button type="button" aria-expanded={open} onClick={onToggle}><ChevronRight size={16} aria-hidden="true"/><span><strong>{s.title}</strong>
      <small>{s.family} · {s.new ? <em>nueva</em> : `hace ${s.sessionsActive} ruedas`}</small></span></button>
    {open && <div className="tr-sit-body"><p>{s.fact}</p>
      <dl><dt>Dos lecturas</dt><dd>1. {s.readingA}<br/>2. {s.readingB}</dd><dt>Qué observar</dt><dd>{s.watch}</dd>
        {s.after && <><dt>Antecedentes</dt><dd>{s.after.medianPct == null ? (s.after.episodes === 0 ? 'No hay casos anteriores en la historia disponible.' : `Sólo ${s.after.episodes} ${s.after.episodes === 1 ? 'caso anterior' : 'casos anteriores'}: no alcanza para comparar.`)
          : `En ${s.after.episodes} casos, SPY hizo entre ${pct(s.after.lowPct, 1)} y ${pct(s.after.highPct, 1)} en ${s.after.sessions} ruedas; el del medio, ${pct(s.after.medianPct, 1)}.`}</dd></>}</dl></div>}
  </li>;
}

/**
 * El tablero de SPY: precio arriba, lo que está fuera de lo común a la derecha y todo lo que lo origina abajo. Lo mismo para el mercado de
 * hoy y para la práctica; `side` reemplaza la parte de abajo del riel y `action` es lo que se hace con una estructura armada.
 */
export function TradeBoard({ state, source, livePrice, side, action }: {
  state: TradeState; source: TradeSource; livePrice: number | null; side?: React.ReactNode;
  action: (view: StructureView, body: StructureBody) => React.ReactNode;
}) {
  const [ui, setUi] = useState(saved);
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(ui)); } catch { /* sin guardado */ } }, [ui]);
  const [metricId, setMetricId] = useState<string>('vol.vix');
  const [openId, setOpenId] = useState<string | null>(null);
  const metric = state.metrics.find(m => m.id === metricId) ?? null;
  const flagged = useMemo(() => new Set(state.situations.flatMap(s => s.metrics)), [state.situations]);
  const by = (id: string) => state.metrics.find(m => m.id === id);
  const line = (id: string) => { const m = by(id); return (m?.series ?? []).map((y, i) => ({ x: i, y })); };
  const label = (x: number) => day(state.prices[Math.round(x) + state.prices.length - (by('vol.vix')?.series.length ?? 0)]?.t);
  const market = state.mode === 'live';
  const [expiry, setExpiry] = useState('');
  const selected = market ? state.term.find(t => t.label === expiry)
    ?? state.term.find(t => t.label === state.move?.label)
    ?? state.term.find(t => t.dte >= 30 && t.dte <= 45) ?? state.term[0] : undefined;
  const target = selected?.dte ?? state.move?.dte ?? 45;
  const showMove = !selected || selected.label === state.move?.label;
  const [chain, setChain] = useState<TradeChain | null>(null);
  const other = !showMove && ui.view !== 'opciones';
  useEffect(() => {
    setChain(null);
    if (!other || !selected) return;
    let current = true;
    source.chain(selected).then(c => {
      if (current && c.expiry.label === selected.label) setChain(c);
    }, () => { /* No se reutilizan niveles de otra fecha. */ });
    return () => { current = false; };
  }, [source, selected, other]);
  const walls = chain?.expiry.label === selected?.label ? chain : null;
  const levels = showMove ? state.levels : state.levels.filter(l => !['opciones','descontado'].includes(l.kind));
  const wallValues = [['Muro de calls', walls?.callWall], ['Muro de puts', walls?.putWall], ['Gamma cero', walls?.gammaZero]] as const;
  const chartLevels = !showMove && walls ? [...levels, ...wallValues.flatMap(([name, price]) =>
    price == null ? [] : [{ name, price, kind: 'opciones', distancePct: null }])] : levels;
  const focus = state.situations.find(s => s.id === openId);
  const related = focus ? evidenceIds(focus) : [];
  const scan = market && ui.view === 'panorama';
  const upcoming = state.events.filter(e => e.days >= 0 && e.days <= target)
    .sort((a,b) => Number(a.kind === 'feriado') - Number(b.kind === 'feriado') || a.days - b.days);

  return <div className={'tr-board' + (market ? ' tr-market' : '') + (scan ? ' scanning' : '')}>
    {selected && ui.view !== 'opciones' && <Horizon events={state.events} term={state.term} selected={selected} choose={setExpiry}/>}
    <div className="tr-main">
      <section className={'tr-price' + (ui.view === 'opciones' ? ' short' : '')} aria-label="Precio de SPY">
        <div className="tr-row spread">
          <div className="tr-toggles" role="group" aria-label="Niveles en el gráfico">{LEVEL_KINDS.filter(k => (k.value !== 'descontado' || showMove) && (k.value !== 'opciones' || showMove || walls)).map(k => { const on = ui.kinds.includes(k.value); return <button key={k.value} type="button" aria-pressed={on} onClick={() => setUi({ ...ui, kinds: on ? ui.kinds.filter(x => x !== k.value) : [...ui.kinds, k.value] })}><i style={{ background: `var(${k.token})` }}/>{k.label}</button>; })}{!showMove && !walls && <span className="tr-muted">Sin muros para esta fecha</span>}</div>
          <Segmented label="Período" value={String(ui.range)} options={[{ value: '63', label: '3 meses' }, { value: '126', label: '6 meses' }, { value: '252', label: '1 año' }]} onChange={v => setUi({ ...ui, range: Number(v) })}/>
        </div>
        <TradeChart expiry={selected} levels={chartLevels} state={state} metric={ui.view === 'opciones' && !focus ? null : metric} kinds={!showMove ? ui.kinds.filter(k => k !== 'descontado') : ui.kinds} range={ui.range} livePrice={livePrice}/>
      </section>
      <div className="tr-tabs" role="tablist" aria-label="Detalle del mercado">{VIEWS.filter(v => market || v.id !== 'indicadores').map(v => <button key={v.id} type="button" role="tab" aria-selected={ui.view === v.id} onClick={() => setUi({ ...ui, view: v.id })}>{v.label}</button>)}</div>
      <section key={ui.view} className="tr-detail" role="tabpanel" aria-label={VIEWS.find(v => v.id === ui.view)!.label}>
        {scan && <MarketOverview related={related} state={state} active={metricId} select={setMetricId} relations={() => setUi({ ...ui, view: 'relaciones' })}/>}
        {(ui.view === 'indicadores' || (!market && ui.view === 'panorama')) && <div className="tr-families">{FAMILIES.map(f => <table key={f} className="ui-table compact tr-metrics"><thead><tr><th>{f}</th><th className="num">Valor</th><th className="num">1 rueda</th><th className="num">5 ruedas</th><th>Percentil 1 a</th><th>Historia 1 a</th></tr></thead>
          <tbody>{state.metrics.filter(m => m.family === f).map(m => <tr key={m.id} tabIndex={0} className={related.includes(m.id) ? "linked" : undefined} aria-selected={m.id === metricId} onClick={() => setMetricId(m.id)} onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setMetricId(m.id); } }}>
            <td><div className="tr-cell"><span className={'tr-name' + (flagged.has(m.id) ? ' tr-flag' : '')}>{metricName(m)}</span><span className="tr-help" onClick={e => e.stopPropagation()}><HelpTip term={metricName(m)}>{m.definition}</HelpTip></span></div></td>
            <td className="num" title={m.missing ?? undefined}>{value(m)}</td><td className="num">{num(m.change1, 2, true)}</td><td className="num">{num(m.change5, 2, true)}</td><td><PercentileBar value={m.percentile}/></td><td><Spark values={m.series} label={`${m.name}, último año`}/></td></tr>)}</tbody></table>)}</div>}

        {ui.view === 'volatilidad' && <div className="tr-two">
          <div><h3>Lo que se cobra contra lo que se movió</h3><XYChart label="VIX y volatilidad realizada en el último año" height={260} xFormat={label} yFormat={y => num(y, 0)} series={[{ name: 'VIX', color: 'var(--series-1)', points: line('vol.vix') }, { name: 'Realizada 21 ruedas', color: 'var(--series-3)', points: line('vol.rv21') }, { name: 'Realizada 10 ruedas', color: 'var(--series-2)', points: line('vol.rv10') }]}/></div>
          <div><h3>Volatilidad por vencimiento</h3><XYChart label="Volatilidad implícita del strike central por vencimiento" height={260} xFormat={x => `${num(x, 0)} d`} yFormat={y => num(y, 1)} series={[{ name: 'SPY, strike central', color: 'var(--series-1)', dots: true, points: state.term.map(t => ({ x: t.dte, y: t.atmIv })) }]}
            marks={state.events.filter(e => e.kind === 'fed' || e.kind === 'macro').map(e => ({ x: e.days, label: e.name.replace('Decisión de la ', '').replace(/.*\((.*)\)/, '$1'), color: 'var(--warning)' }))}/></div>
          {state.move && <div className="tr-move"><h3>Referencia histórica a {state.move.dte} días</h3><p><strong>±{num(state.move.impliedPct)} %</strong> {state.move.insideShare == null ? 'Sin historia suficiente para comparar.' : <>SPY se movió menos que eso en {num(state.move.insideShare, 0)} de cada 100 plazos de {state.move.sessions} ruedas de los últimos tres años. El movimiento típico fue ±{num(state.move.medianAbsPct)} %.</>}</p>
            {state.move.independent > 0 && <p className="tr-muted">Son unos {state.move.independent} períodos que no se superponen: orienta, no prueba.</p>}</div>}
        </div>}

        {ui.view === 'opciones' && <OptionsPanel horizon={selected} choose={setExpiry} state={state} source={source} action={action}/>}

        {ui.view === 'relaciones' && <div className="tr-two wide">
          <div><h3>Quién acompaña a SPY <HelpTip term="Quién acompaña a SPY">Cuánto se movió cada uno en 5 ruedas y cuánto solía moverse cuando SPY hacía lo mismo, según las 126 ruedas previas. «Se separa»: la diferencia está entre el 2,5 % más extremo del año.</HelpTip></h3>
            <table className="ui-table compact"><thead><tr><th>Mercado</th><th className="num">Se movió</th><th className="num">Se esperaba</th><th className="num">Diferencia</th><th>Percentil 1 a</th><th>Relación</th></tr></thead><tbody>{[...state.relations].sort((a, b) => Math.abs((b.percentile ?? 50) - 50) - Math.abs((a.percentile ?? 50) - 50)).map(r => <tr key={r.symbol}>
              <td>{r.name} <span className="tr-muted">{r.symbol}</span></td><td className="num">{num(r.actual, 2, true)} {r.unit}</td><td className="num">{num(r.expected, 2, true)}</td><td className="num">{num(r.gap, 2, true)}</td><td><PercentileBar value={r.percentile}/></td><td><Status tone={r.state === 'se separa' ? 'warning' : r.state === 'se aleja' ? 'info' : 'off'}>{r.state}</Status></td></tr>)}</tbody></table></div>
          <div><h3>Mercados</h3><table className="ui-table compact"><thead><tr><th>Mercado</th><th className="num">Último</th><th className="num">1 rueda</th><th className="num">5 ruedas</th><th className="num">21 ruedas</th><th className="num">Contra SPY</th><th>3 meses</th></tr></thead><tbody>{state.markets.map(m => <tr key={m.symbol}>
            <td>{m.name === m.symbol ? m.name : <>{m.name} <span className="tr-muted">{m.symbol}</span></>}</td><td className="num">{num(m.last)}</td><td className={'num' + tone(m.ret1)}>{pct(m.ret1)}</td><td className={'num' + tone(m.ret5)}>{pct(m.ret5)}</td><td className={'num' + tone(m.ret21)}>{pct(m.ret21)}</td><td className="num">{m.vsSpy21 == null ? '—' : `${num(m.vsSpy21, 1, true)} pp`}</td><td><Spark values={m.spark} label={`${m.name}, 3 meses`}/></td></tr>)}</tbody></table></div>
        </div>}

        {ui.view === 'eventos' && <div className="tr-two"><div><h3>Próximos 60 días, contra un vencimiento a {target}</h3><table className="ui-table compact"><thead><tr><th>Evento</th><th>Fecha</th><th className="num">Faltan</th><th>Antes del venc.</th><th>Fuente</th></tr></thead><tbody>{state.events.map((e, i) => <tr key={i}>
            <td>{e.name}</td><td>{e.date ? `${day(e.date)}${e.time ? `, ${e.time} NY` : ''}` : '—'}</td><td className="num">{e.days} d</td><td>{e.days <= target ? 'Sí' : <span className="tr-muted">No</span>}</td><td className="tr-muted">{e.source}</td></tr>)}</tbody></table></div>
          <div><h3>Niveles</h3><table className="ui-table compact"><thead><tr><th>Nivel</th><th className="num">Precio</th><th className="num">Distancia</th></tr></thead><tbody>{chartLevels.map(l => <tr key={l.name}><td>{l.name}</td><td className="num">{num(l.price)}</td><td className="num">{pct(l.distancePct)}</td></tr>)}</tbody></table></div></div>}

        {ui.view === 'datos' && <div className="tr-two"><div><h3>Fuentes</h3><table className="ui-table compact"><thead><tr><th>Dato</th><th>Estado</th><th>De cuándo</th><th>Detalle</th></tr></thead><tbody>{state.health.map(h => <tr key={h.name}><td>{h.name}</td><td><Status tone={HEALTH[h.state][0]}>{HEALTH[h.state][1]}</Status></td><td>{h.asOf ? h.asOf.length > 10 ? `${clock(h.asOf)} ARG` : day(h.asOf) : '—'}</td><td className="tr-wrap">{h.note ?? ''}</td></tr>)}</tbody></table></div>
          <div><h3>Lo que falta</h3><ul className="tr-list">{state.missing.map(m => <li key={m}>{m}</li>)}</ul></div></div>}
      </section>
    </div>
    <aside className="tr-side">
      {side}
      <section><h2>{state.situations.length === 1 ? '1 situación activa' : `${state.situations.length} situaciones activas`} <HelpTip term="Situaciones activas">P indica percentil anual. El cambio de una rueda hacia el extremo de activación se muestra como intensificación y en sentido opuesto como normalización. Una medida entra cuando cae en el 2,5 % más alto o más bajo del último año y sale cuando vuelve a la zona normal. Describe el mercado: no es una señal para operar.</HelpTip></h2>
        {state.situations.length === 0 ? <p>Nada fuera de lo común en esta rueda.</p> : <ul className="tr-sits">{[...state.situations].sort((a, b) => Number(b.new) - Number(a.new) || a.sessionsActive - b.sessionsActive).map(s => market ? <Evidence key={s.id} metrics={state.metrics} active={metricId} select={setMetricId}
          s={s} open={openId === s.id} toggle={() => {
            setOpenId(openId === s.id ? null : s.id);
            if (s.metrics[0] && openId !== s.id) setMetricId(s.metrics[0]);
          }}/> : <SituationItem key={s.id} s={s} open={openId === s.id} onToggle={() => { setOpenId(openId === s.id ? null : s.id); if (s.metrics[0]) setMetricId(s.metrics[0]); }}/>)}</ul>}
        <p className="tr-muted tr-count">Cambios extremos en esta rueda: {state.extremeChanges} de {state.measuredChanges} medidas.</p></section>
      <section className="tr-agenda"><h2>Eventos · {target} días</h2>{target > 60 && <p className="tr-muted">Cobertura de 60 días</p>}{upcoming.length === 0 ? <p className="tr-muted">Sin eventos con fecha conocida.</p> : <ul className="tr-events">{upcoming.map((e, i) => <li key={i} className={e.kind}><b>{e.date ? day(e.date) : `en ${e.days} d`}</b><span>{e.name}</span><small>{e.time ? `${e.time} NY` : ''}</small></li>)}</ul>}</section>
    </aside>
  </div>;
}
