import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../common/Button';
import { HelpTip } from '../common/HelpTip';
import { FigureStrip } from '../common/FigureStrip';
import { Segmented } from '../common/Segmented';
import type { ComparisonRow, Expiry, Leg, OptionRow, StructureBody, StructureView, TradeChain, TradeSource, TradeState } from '../../api/trade';
import { tradeError } from '../../api/trade';
import { XYChart } from './charts';
import { clock, compact, day, legText, num, structureName, STRUCTURES, tone, usd } from './format';

/** La cuenta de una estructura: cuánto cobra o paga, cuánto puede perder y cómo termina según el precio. */
export function StructureResult({ view, spot, height = 230 }: { view: StructureView; spot: number | null; height?: number }) {
  if (view.problem) return <p className="tr-note warn">No se puede armar: {view.problem}.</p>;
  return <div className="tr-result">
    <p className="tr-legs">{view.legs.map(l => <span key={l.type + l.strike}>{legText(l)}</span>)}</p>
    <FigureStrip label="Cuenta de la estructura" figures={[
      { label: view.credit >= 0 ? 'Cobra' : 'Paga', value: usd(Math.abs(view.credit) * 100) }, { label: 'Pérdida máxima', value: usd(view.maxLoss + view.costs) },
      { label: 'Ganancia máxima', value: view.maxGain == null ? 'Sin tope' : usd(view.maxGain - view.costs) }, { label: view.breakevens.length > 1 ? 'Equilibrios' : 'Equilibrio', value: view.breakevens.map(b => num(b, 1)).join(' y ') || '—' },
      { label: 'Delta', value: num(view.greeks?.delta, 1), missing: 'Falta la volatilidad de una pata' }, { label: 'Theta por día', value: usd(view.greeks?.thetaPerDay, 1, true), missing: 'Falta la volatilidad de una pata' }, { label: 'Vega por punto', value: usd(view.greeks?.vegaPerVolPoint, 1, true), missing: 'Falta la volatilidad de una pata' },
    ]}/>
    <XYChart label="Resultado según el precio de SPY" height={height} zero xFormat={x => num(x, 0)} yFormat={y => num(y, 0)} marks={[...(spot == null ? [] : [{ x: spot, label: 'SPY' }]), ...view.breakevens.map(b => ({ x: b, label: num(b, 1), color: 'var(--text-3)' }))]}
      series={[{ name: 'Al vencimiento, USD', color: 'var(--series-1)', points: view.payoff.map(p => ({ x: p.price, y: p.atExpiry })) }, { name: 'Hoy, teórico', color: 'var(--series-3)', dash: true, points: view.payoff.map(p => ({ x: p.price, y: p.today })) }]}/>
    <p className="tr-muted">Vende al bid y compra al ask. Pérdida y ganancia máximas con {usd(view.costs, 2)} de costos, un contrato.</p>
  </div>;
}

const plan = (l: { side: string; type: string; strike: number }): Leg => ({ side: l.side as Leg['side'], type: l.type[0] as Leg['type'], strike: l.strike });

/**
 * Opciones de un vencimiento y armado de una operación sobre su cadena. Lo usan el mercado de hoy y la práctica; `action` es lo que se
 * puede hacer con la estructura armada en cada caso.
 */
export function OptionsPanel({ horizon, choose, state, source, action }: {
  horizon?: Expiry; choose: (label: string) => void; state: TradeState; source: TradeSource; action: (view: StructureView, body: StructureBody) => React.ReactNode;
}) {
  const choices = state.term;
  const [picked, setPicked] = useState<Expiry | null>(null);
  const [chain, setChain] = useState<TradeChain | null>(null);
  const [error, setError] = useState(''), [loading, setLoading] = useState(false);
  const [desk, setDesk] = useState<ComparisonRow[] | null>(null), [deskError, setDeskError] = useState('');
  const [bars, setBars] = useState<'volume' | 'openInterest'>('volume');
  const [preset, setPreset] = useState('iron_condor'), [delta, setDelta] = useState(0.2), [width, setWidth] = useState(5);
  const [legs, setLegs] = useState<Leg[]>([]);
  const [view, setView] = useState<StructureView | null>(null), [body, setBody] = useState<StructureBody | null>(null), [building, setBuilding] = useState(false);
  const ask = useRef(0), table = useRef<HTMLDivElement>(null);
  const load = useCallback((e: Expiry | null) => {
    const n = ++ask.current; setChain(null); setLoading(true); setError(''); setDesk(null); setDeskError('');
    source.chain(e).then(c => { if (n !== ask.current) return;
      if (e && state.mode === 'live' && e.label !== c.expiry.label) {
        setError('La cadena recibida corresponde a otro vencimiento (' + day(c.expiry.label, true) + ').');
        return;
      }
      setChain(c);
      source.compare(c.expiry).then(d => { if (n === ask.current) setDesk(d); }, x => { if (n === ask.current) setDeskError(tradeError(x)); }); }, x => { if (n === ask.current) setError(tradeError(x)); }).finally(() => { if (n === ask.current) setLoading(false); });
  }, [source, state.mode]);
  // En la práctica, avanzar de rueda cambia la cadena: se vuelve a pedir y se descarta lo armado.
  const session = state.mode === 'practice' ? state.prices[state.prices.length - 2]?.c + '|' + state.spot : 'live';
  useEffect(() => { setPicked(horizon ?? null); setLegs([]); setView(null); load(horizon ?? null); }, [load, session, horizon?.label]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (chain && table.current) { const row = table.current.querySelector<HTMLElement>('tr.atm'); if (row) table.current.scrollTop = row.offsetTop - table.current.clientHeight / 2; } }, [chain?.expiry.label]); // eslint-disable-line react-hooks/exhaustive-deps

  const build = async (next: StructureBody) => {
    setBuilding(true); setBody(next);
    try { const v = await source.structure(next); setView(v); setError(''); if (!v.problem) setLegs(v.legs.map(plan)); }
    catch (x) { setView(null); setError(tradeError(x)); } finally { setBuilding(false); }
  };
  const base = { dte: chain?.expiry.dte ?? 0, expiration: state.mode === 'live' ? chain?.expiry.label : undefined, delta, width };
  const toggle = (leg: Leg) => {
    const same = legs.find(l => l.type === leg.type && l.strike === leg.strike);
    const next = same ? (same.side === leg.side ? legs.filter(l => l !== same) : legs.map(l => l === same ? leg : l)) : [...legs, leg];
    if (next.length > 4) { setError('Una estructura tiene hasta 4 patas.'); return; }
    setLegs(next); setError('');
    if (next.length) build({ ...base, structure: 'custom', legs: next }); else { setView(null); setBody(null); }
  };
  const strikes = useMemo(() => {
    const map = new Map<number, { C?: OptionRow; P?: OptionRow }>();
    chain?.rows.forEach(r => map.set(r.strike, { ...map.get(r.strike), [r.type]: r }));
    return Array.from(map.entries()).sort((a, b) => a[0] - b[0]);
  }, [chain]);
  const atm = chain?.expiry.atmStrike, spot = chain?.spot ?? state.spot, e = chain?.expiry;
  const quote = (r: OptionRow | undefined, side: 'BUY' | 'SELL') => {
    const price = side === 'SELL' ? r?.bid : r?.ask;
    if (!r || price == null) return <span className="tr-muted">—</span>;
    const on = legs.some(l => l.type === r.type && l.strike === r.strike && l.side === side);
    return <button type="button" className={'tr-quote' + (on ? ' on' : '')} aria-pressed={on} disabled={price <= 0} title={`${side === 'SELL' ? 'Vender' : 'Comprar'} ${r.type === 'C' ? 'call' : 'put'} ${num(r.strike, 0)}`}
      onClick={() => toggle({ side, type: r.type, strike: r.strike })}>{num(price)}</button>;
  };
  const curve = (type: 'C' | 'P') => strikes.filter(([k]) => type === 'P' ? k <= spot : k >= spot).map(([k, r]) => ({ x: k, y: r[type]?.iv != null ? r[type]!.iv! * 100 : null })).filter(p => p.y != null && Math.abs(p.x / spot - 1) < 0.1);
  const barsOf = (type: 'C' | 'P') => strikes.filter(([k]) => Math.abs(k / spot - 1) < 0.1).map(([k, r]) => ({ x: k, y: r[type]?.[bars] ?? 0 }));

  return <div className="tr-options">
    <div className="tr-row">
      <label className="tr-field">Vencimiento
        <select value={(picked ?? e)?.label ?? ''} onChange={x => { const next = choices.find(c => c.label === x.target.value) ?? null; if (horizon && next) { choose(next.label); return; } setPicked(next); setLegs([]); setView(null); load(next); }}>
          {e && !choices.some(c => c.label === e.label) && <option value={e.label}>{day(e.label)} · {e.dte} días</option>}
          {choices.map(c => <option key={c.label} value={c.label}>{state.mode === 'live' ? `${day(c.label)} · ` : ''}{c.dte} días{c.dte >= 30 && c.dte <= 45 ? '' : ' (fuera de 30 a 45)'}</option>)}
        </select></label>
      {loading && <span className="tr-muted" role="status">Leyendo la cadena…</span>}
      {chain?.asOf && !loading && <span className="tr-muted">Leída a las {clock(chain.asOf)} ARG</span>}
      {chain?.notes.map(n => <span key={n} className="tr-muted">{n}</span>)}
    </div>
    {error && <p className="tr-note warn" role="alert">{error} <Button compact onClick={() => load(picked)}>Reintentar</Button></p>}
    {e && <FigureStrip label="Resumen del vencimiento" figures={[
      { label: 'Volatilidad central', value: e.atmIv == null ? undefined : `${num(e.atmIv, 1)} pts`, missing: 'Sin cotización en el strike central' }, { label: 'Movimiento descontado', value: e.straddlePct == null ? undefined : `±${num(e.straddlePct)} %`, missing: 'Sin straddle cotizado' },
      { label: 'Extra por la put de delta 25', value: e.putSkew == null ? undefined : `${num(e.putSkew, 1, true)} pts`, missing: 'Sin put de delta 25' }, { label: 'Extra por la call de delta 25', value: e.callSkew == null ? undefined : `${num(e.callSkew, 1, true)} pts`, missing: 'Sin call de delta 25' },
      { label: 'Volumen puts / calls', value: `${compact(e.putVolume)} / ${compact(e.callVolume)}` }, { label: 'Interés abierto puts / calls', value: `${compact(e.putOi)} / ${compact(e.callOi)}` },
    ]}/>}
    <section className="tr-desk"><h3>Qué paga cada estructura, en USD <HelpTip term="Qué paga cada estructura">Un contrato, al precio ejecutable y con costos. «Ganó», «Promedio» y «Peor 10 %»: cómo habría terminado al vencimiento si SPY repitiera, desde hoy, cada recorrido de igual plazo de hasta tres años atrás, sin su tendencia. Los recorridos se superponen: son unos {desk?.[0]?.history?.independent ?? 'pocos'} independientes. Orienta, no demuestra una ventaja.</HelpTip></h3>
      {deskError ? <p className="tr-note warn">{deskError}</p> : !desk ? <div className="skeleton" style={{ height: 180 }}/> : desk.length === 0 ? <p className="tr-muted">Ninguna estructura tiene todas sus patas cotizadas.</p>
        : <table className="ui-table compact"><thead><tr><th>Estructura</th><th>Patas</th><th className="num">Cobra o paga</th><th className="num">Gana hasta</th><th className="num">Pierde hasta</th><th className="num">Equilibrio</th><th className="num">Ganó</th><th className="num">Promedio</th><th className="num">Peor 10 %</th></tr></thead>
          <tbody>{desk.map(r => { const pick = () => build({ ...base, structure: r.view.structure, width: r.width, legs: r.view.legs.map(plan) }); return <tr key={r.view.structure} tabIndex={0} className="tr-pick" aria-selected={view?.structure === r.view.structure} onClick={pick} onKeyDown={x => { if (x.key === 'Enter' || x.key === ' ') { x.preventDefault(); pick(); } }}>
            <td>{structureName(r.view.structure)}{!r.fits && <span className="tr-note warn"> pasa el tope</span>}</td><td>{r.view.legs.map(l => legText(l)).join('  ')}</td><td className="num">{num(r.view.credit * 100, 0, true)}</td><td className="num">{num(r.rewardUsd, 0)}</td><td className="num">{num(r.riskUsd, 0)}</td><td className="num">{r.view.breakevens.map(b => num(b, 1)).join(' y ')}</td>
            <td className="num">{r.history ? `${num(r.history.winShare, 0)} %` : '—'}</td><td className={'num' + tone(r.history?.averageUsd)}>{num(r.history?.averageUsd, 0, true)}</td><td className="num">{num(r.history?.worstTenthUsd, 0, true)}</td></tr>; })}</tbody></table>}</section>
    <div className="tr-options-grid">
      <div className="tr-chain" ref={table} tabIndex={0} aria-label="Cadena de opciones, clic en un precio para sumar la pata">
        <table className="ui-table compact"><thead><tr><th className="num">Vol.</th><th className="num">Delta</th><th className="num">Bid call</th><th className="num">Ask call</th><th className="tr-strike">Strike</th><th className="num">Bid put</th><th className="num">Ask put</th><th className="num">Delta</th><th className="num">Vol.</th></tr></thead>
          <tbody>{strikes.map(([k, r]) => <tr key={k} className={k === atm ? 'atm' : undefined}>
            <td className="num">{compact(r.C?.volume)}</td><td className="num">{num(r.C?.delta)}</td><td className="num">{quote(r.C, 'SELL')}</td><td className="num">{quote(r.C, 'BUY')}</td><th scope="row" className="tr-strike">{num(k, k % 1 ? 1 : 0)}</th>
            <td className="num">{quote(r.P, 'SELL')}</td><td className="num">{quote(r.P, 'BUY')}</td><td className="num">{num(r.P?.delta)}</td><td className="num">{compact(r.P?.volume)}</td></tr>)}</tbody></table>
        {!chain && !error && <div className="skeleton" style={{ height: 300 }}/>}
      </div>
      <div className="tr-build">
        <h3>Armar a medida</h3>
        <div className="tr-row">
          <label className="tr-field">Estructura<select value={preset} onChange={x => { setPreset(x.target.value); setDelta(STRUCTURES.find(s => s.value === x.target.value)!.delta); }}>{STRUCTURES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}</select></label>
          <label className="tr-field">Delta<input type="number" min={0.05} max={0.6} step={0.05} value={delta} onChange={x => setDelta(Number(x.target.value))}/></label>
          <label className="tr-field">Ancho, puntos<input type="number" min={1} max={20} step={1} value={width} onChange={x => setWidth(Number(x.target.value))}/></label>
          <Button compact pending={building} disabled={!chain} onClick={() => build({ ...base, structure: preset })}>Calcular</Button>
          {legs.length > 0 && <Button compact variant="ghost" onClick={() => { setLegs([]); setView(null); setBody(null); }}>Limpiar</Button>}
        </div>
        {view ? <><h4>{structureName(view.structure)}, {view.dte} días</h4><StructureResult view={view} spot={spot}/>{body && !view.problem && action(view, { ...body, legs: view.legs.map(plan) })}</>
          : <p className="tr-muted">Elegí una estructura de arriba o tocá precios en la cadena: bid vende, ask compra.</p>}
      </div>
      <div><h3>Volatilidad por strike</h3><XYChart label="Volatilidad implícita por strike" xFormat={x => num(x, 0)} yFormat={y => num(y, 1)} marks={[{ x: spot, label: 'SPY' }]} series={[{ name: 'Puts', color: 'var(--series-2)', points: curve('P') }, { name: 'Calls', color: 'var(--series-1)', points: curve('C') }]}/></div>
      <div><div className="tr-row spread"><h3>{bars === 'volume' ? 'Volumen por strike' : 'Interés abierto por strike'}</h3><Segmented label="Qué mostrar por strike" value={bars} options={[{ value: 'volume', label: 'Volumen' }, { value: 'openInterest', label: 'Interés abierto' }]} onChange={setBars}/></div>
        <XYChart label="Contratos por strike" xFormat={x => num(x, 0)} yFormat={y => compact(y)} marks={[{ x: spot, label: 'SPY' }]} series={[]} bars={[{ name: 'Puts', color: 'var(--series-2)', points: barsOf('P') }, { name: 'Calls', color: 'var(--series-1)', points: barsOf('C') }]}/></div>
    </div>
  </div>;
}
