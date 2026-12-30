import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../common/Button';
import type { ComparisonRow, ExitView, Expiry, Leg, Paper, StructureBody, StructureView, TradeChain, TradeSource, TradeState } from '../../api/trade';
import { tradeError } from '../../api/trade';
import { HelpTip } from '../common/HelpTip';
import { crossing, DeskChart, DeskLeg, DeskView, Horizon } from './DeskChart';
import type { FullLeg } from '../../api/explore';
import { AtExit } from './DeskMeasures';
import type { Paths } from './DeskPaths';
import { Tag } from '../common/Tag';
import { layerOptions } from './layers';
import { compact, num, usd } from './format';
import './Desk.css';

const NAMES: Record<string, string> = { iron_condor: 'Iron condor', put_credit_spread: 'Bull put', call_credit_spread: 'Bear call', call_debit_spread: 'Bull call', put_debit_spread: 'Bear put', reverse_iron_condor: 'Condor inverso', iron_butterfly: 'Iron butterfly', long_call: 'Call comprada', long_put: 'Put comprada', long_strangle: 'Strangle comprado', long_straddle: 'Straddle comprado', call_calendar: 'Calendario de calls', put_calendar: 'Calendario de puts' };
export const deskName = (s: string) => NAMES[s] ?? s;
const strike = (k: number) => num(k, Number.isInteger(k) ? 0 : 1);
export const strikesOf = (legs: { type: string; strike: number }[]) => ['P', 'C'].map(t => legs.filter(l => l.type[0] === t).map(l => l.strike).sort((a, b) => a - b).map(strike).join('/')).filter(Boolean).join(' · ');
export const plan = (l: DeskLeg): Leg => ({ side: l.side as Leg['side'], type: l.type[0] as Leg['type'], strike: l.strike });

export function Fig({ label, value, sub, cls = '', wide }: { label: string; value: React.ReactNode; sub?: React.ReactNode; cls?: string; wide?: boolean }) {
  return <div className={'dk-fig' + (wide ? ' wide' : '')}><span>{label}</span><b className={cls.trim()}>{value}{sub != null && <i>{sub}</i>}</b></div>;
}

type Limits = Paper['limits'];
/** Precio de cierre que dispara cada salida, con el porcentaje que informa la API. Sin límite informado para débitos, no se inventa. */
export function exitsOf(credit: number, limits: Limits, costs: number) {
  const net = (close: number) => (credit - close) * 100 - costs, size = Math.abs(credit);
  const tp = credit >= 0 ? credit * (1 - limits.takeProfitPct / 100) : -size * (1 + limits.takeProfitPct / 100);
  const stop = credit >= 0 ? limits.stopLossPct : limits.debitStopPct;
  const sl = stop == null ? null : credit >= 0 ? credit * (1 + stop / 100) : -size * (1 - stop / 100);
  return { tp, sl, tpNet: net(tp), slNet: sl == null ? null : net(sl) };
}

/**
 * La curva neta de costos para un crédito dado, con sus puntos muertos. «T+0» parte del precio medio: entrar al natural ya cuesta la
 * diferencia con el medio, y la curva lo muestra.
 */
export function netted(v: StructureView, credit = v.credit): StructureView {
  const payoff = v.payoff.map(p => ({ price: p.price, atExpiry: p.atExpiry + (credit - v.credit) * 100 - v.costs, today: p.today == null ? null : p.today + (credit - v.midCredit) * 100 - v.costs }));
  const breakevens = payoff.slice(1).flatMap((b, i) => { const a = payoff[i]; return (a.atExpiry < 0) === (b.atExpiry < 0) ? [] : [a.price + (b.price - a.price) * a.atExpiry / (a.atExpiry - b.atExpiry)]; });
  return { ...v, credit, payoff, breakevens };
}
/** A qué distancia está SPY del strike vendido más cercano, en % de SPY. */
export function toShort(legs: DeskLeg[], spot: number) {
  const gaps = legs.filter(l => l.side === 'SELL').map(l => (l.type[0] === 'C' ? l.strike - spot : spot - l.strike) / spot * 100), gap = gaps.length ? Math.min(...gaps) : null;
  return gap == null ? { label: 'Distancia al strike vendido', value: '—', crossed: false } : gap < 0 ? { label: 'Pasó el strike vendido', value: `por ${num(-gap, 1)} %`, cls: 'neg', crossed: true } : { label: 'Distancia al strike vendido', value: `${num(gap, 1)} %`, crossed: false };
}

/** `quoted`: los precios con los que se hizo la cuenta que se muestra; la cadena sólo completa IV e interés abierto. */
export function LegsTable({ legs, chain, latest, quoted, onStep }: { legs: DeskLeg[]; chain: TradeChain | null; /** Una lectura posterior: la pata que ahí no cotiza se marca y no muestra las puntas de antes. */ latest?: TradeChain | null; quoted?: StructureView['legs']; onStep?: (i: number, dir: 1 | -1) => void }) {
  return <table className="dk-table dk-legs"><thead><tr><th>Pata</th><th>Strike</th><th>Bid</th><th>Ask</th><th>IV</th><th>Δ</th><th>OI</th></tr></thead><tbody>{legs.map((l, i) => {
    const r = chain?.rows.find(q => q.type === l.type[0] && q.strike === l.strike), q = quoted?.find(x => x.type[0] === l.type[0] && x.strike === l.strike) ?? r, name = `${l.side === 'SELL' ? 'Venta' : 'Compra'} ${l.type[0] === 'C' ? 'call' : 'put'}`, last = latest?.rows.find(z => z.type === l.type[0] && z.strike === l.strike), gone = !!latest && (last?.bid == null || last.ask == null);
    return <tr key={i}><td>{name}{gone && <> <Tag kind="limit">Sin precio</Tag></>}</td><td>{onStep ? <span className="dk-step"><button type="button" aria-label={`${name}: bajar strike`} onClick={() => onStep(i, -1)}>−</button><b>{strike(l.strike)}</b><button type="button" aria-label={`${name}: subir strike`} onClick={() => onStep(i, 1)}>+</button></span> : <b>{strike(l.strike)}</b>}</td>
      <td>{gone ? '—' : num(q?.bid)}</td><td>{gone ? '—' : num(q?.ask)}</td><td>{r?.iv == null ? '—' : num(r.iv * 100, 1)}</td><td>{num(q?.delta)}</td><td>{compact(r?.openInterest)}</td></tr>; })}</tbody></table>;
}

const KEY = 'galecore:trade:desk';
const saved = (): { view: DeskView; range: number; layer: string } => { try { return { view: 'precio', range: 63, layer: '', ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { view: 'precio', range: 63, layer: '' }; } };

/** Lo que ocupa el panel cuando hay algo en marcha (orden preparada, posición) en lugar del armado. */
export interface DeskFocus { structure: string; legs: DeskLeg[]; expiration: string | null; dte: number; credit: number; /** Días hasta la salida que rige. */ exitDays?: number | null; body: (chain: TradeChain | null, view: StructureView | null, paths: Paths) => React.ReactNode; actions?: React.ReactNode; /** La posición abierta que se muestra. */ positionId?: string }

/** Se elige cuándo salir aparte del vencimiento, y no operar es una decisión más. */
export interface DeskPlan { day: number; sessions: number[]; heldDays: number | null; busy: string; onPass?: (note: string, dte: number, exitDays?: number) => Promise<boolean>; passed: boolean }

/** Las patas con todo lo que piden el buscador y los escenarios. */
export const fullLegs = (legs: DeskLeg[], expiration: string): FullLeg[] => legs.map(l => ({ side: l.side, quantity: 1, multiplier: 100, type: l.type[0] === 'C' ? 'CALL' : 'PUT', strike: l.strike, expiration }));
const NO_PATHS: Paths = { data: null, error: '', busy: false, retry: () => undefined };

/**
 * La mesa de Práctica: un gráfico grande y un panel. Se compara, se ajustan los strikes (también arrastrando) y se revisa. Las cuentas las
 * hace la API: cada cambio de strike se vuelve a pedir. No se revela qué día es: todo se cuenta en días.
 */
export function Desk({ state, source, price, limits, top, bottom, review, plan: practice, focus }: {
  state: TradeState; source: TradeSource; price: number; limits: Limits; focus: DeskFocus | null; top?: React.ReactNode; bottom?: React.ReactNode; plan: DeskPlan;
  review: (view: StructureView, body: StructureBody, back: () => void) => React.ReactNode;
}) {
  const [ui, setUi] = useState(saved); useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(ui)); } catch { /* sin guardado */ } }, [ui]);
  const choices = useMemo(() => { const ok = state.term.filter(t => t.dte >= 30 && t.dte <= 45); return ok.length ? ok : state.term; }, [state.term]);
  const [picked, setPicked] = useState(''), held0 = focus ? focus.expiration ?? `${focus.dte} d` : '', heldDte = focus?.dte ?? 0;
  // Lo que está en marcha manda el vencimiento, aunque ya no figure entre los que se ofrecen.
  const fixed = useMemo<Expiry | undefined>(() => !held0 ? undefined : state.term.find(t => t.label === held0) ?? { label: held0, dte: heldDte, atmStrike: null, atmIv: null, straddle: null, straddlePct: null, putIv25: null, callIv25: null, putSkew: null, callSkew: null, putVolume: null, callVolume: null, putOi: null, callOi: null }, [held0, heldDte, state.term]);
  const wanted = fixed ?? choices.find(t => t.label === picked) ?? choices.find(t => t.label === state.move?.label) ?? choices[0], label = wanted?.label ?? '', dte = wanted?.dte ?? 0;
  const [chain, setChain] = useState<TradeChain | null>(null), [rows, setRows] = useState<ComparisonRow[] | null>(null), [error, setError] = useState(''), [selected, setSelected] = useState(''), [draft, setDraft] = useState<Leg[] | null>(null), [custom, setCustom] = useState<StructureView | null>(null), [building, setBuilding] = useState(false), [buildError, setBuildError] = useState(''), [reviewing, setReviewing] = useState(false);
  const asked = useRef(0), built = useRef(0), timer = useRef(0), panel = useRef<HTMLElement>(null);
  const clear = useCallback(() => { built.current++; window.clearTimeout(timer.current); setDraft(null); setCustom(null); setBuilding(false); setBuildError(''); setReviewing(false); }, []);
  useEffect(() => () => { asked.current++; built.current++; window.clearTimeout(timer.current); }, []);

  const base = useCallback((c: TradeChain, structure: string, legs: Leg[]): StructureBody => ({ structure, dte: c.expiry.dte, delta: 0.2, width: 5, legs }), []);
  const build = useCallback((c: TradeChain, structure: string, legs: Leg[], wait: number) => {
    const n = ++built.current; setBuilding(true); setBuildError(''); window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => source.structure(base(c, structure, legs)).then(v => { if (n === built.current) setCustom(v); }, e => { if (n === built.current) { setCustom(null); setBuildError(tradeError(e)); } }).finally(() => { if (n === built.current) setBuilding(false); }), wait);
  }, [source, base]);
  const load = useCallback((e: Expiry | undefined) => {
    if (!e) return; const n = ++asked.current; setChain(null); setRows(null); clear(); setError('');
    source.chain(e).then(async c => { if (n !== asked.current) return; setChain(c); const r = await source.compare(c.expiry); if (n === asked.current) setRows(r); }).catch(x => { if (n === asked.current) setError(tradeError(x)); });
  }, [source, clear]);
  // Avanzar de rueda es otra cadena.
  const session = `${state.prices[state.prices.length - 2]?.c}|${state.spot}`;
  useEffect(() => { load(wanted); }, [load, label, session]); // eslint-disable-line react-hooks/exhaustive-deps

  // La cuenta de lo que ya está en marcha, para poder dibujarla con el precio al que entró.
  const [running, setRunning] = useState<StructureView | null>(null), focusKey = focus ? strikesOf(focus.legs) + focus.credit : '', inMotion = !!focus;
  useEffect(() => {
    setRunning(null); if (!focus || !chain) return; let current = true;
    source.structure(base(chain, focus.structure, focus.legs.map(plan))).then(v => { if (current && !v.problem) setRunning(netted(v, focus.credit)); }, () => undefined);
    return () => { current = false; };
  }, [focusKey, chain, source, base]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (inMotion) { clear(); setSelected(''); } }, [inMotion, clear]);

  // No hay nada elegido de entrada: la pantalla no sugiere una estructura.
  const row = rows?.find(r => r.view.structure === selected) ?? null, chosen = !!selected && (!!row || !!draft), raw = draft ? custom : row?.view ?? null, view = useMemo(() => raw && !raw.problem ? netted(raw) : raw, [raw]), legs: DeskLeg[] = focus ? focus.legs : draft ?? row?.view.legs ?? [];
  // La salida se guarda como rueda de la práctica: al avanzar, lo que falta baja solo.
  const [exitAt, setExitAt] = useState<number | 'venc' | null>(null), { sessions } = practice, ahead = typeof exitAt === 'number' ? exitAt - practice.day : 0;
  const exitDays = focus ? practice.heldDays : exitAt === 'venc' ? dte : ahead > 0 && sessions[ahead - 1] <= dte ? sessions[ahead - 1] : null;
  const pickExit = (days: number) => { if (focus || reviewing) return; const i = sessions.indexOf(days); setExitAt(days >= dte ? 'venc' : i < 0 ? null : i + 1 + practice.day); };
  const [outcome, setOutcome] = useState<ExitView | null>(null), [outcomeError, setOutcomeError] = useState(''), wants = source.exit && chain && !building && exitDays != null && exitDays > 0 ? focus?.structure ?? (view && !view.problem ? view.structure : '') : '', outcomeKey = wants ? `${wants}|${strikesOf(legs)}|${exitDays}|${dte}|${focus?.credit ?? view?.credit}` : '';
  useEffect(() => {
    setOutcomeError(''); if (!outcomeKey || !chain) { setOutcome(null); return; } let current = true;
    const wait = window.setTimeout(() => source.exit!({ ...base(chain, wants, legs.map(plan)), exitDays: exitDays! }).then(v => { if (!current) return; setOutcome(v.problem ? null : v); setOutcomeError(v.problem ? `Sin escenarios: ${v.problem}.` : ''); }, e => { if (current) { setOutcome(null); setOutcomeError(tradeError(e)); } }), 150);
    return () => { current = false; window.clearTimeout(wait); };
  }, [outcomeKey, chain, source, base]); // eslint-disable-line react-hooks/exhaustive-deps
  const move = (i: number, k: number) => {
    if (!chain || !chosen || reviewing || focus) return;
    const now = legs.map(plan), leg = now[i], quote = chain.rows.find(r => r.type === leg.type && r.strike === k), next = now.map((l, j) => j === i ? { ...l, strike: k } : l);
    const pair = now.find((l, j) => j !== i && l.type === leg.type), short = (t: string) => next.find(l => l.side === 'SELL' && l.type === t)?.strike;
    if (!quote || !((quote.bid ?? 0) > 0) || !((quote.ask ?? 0) > 0)) { setBuildError(`${strike(k)} no tiene bid y ask. Sigue ${strike(leg.strike)}.`); return; }
    if (pair && (pair.strike === k || (pair.strike > k) !== (pair.strike > leg.strike))) { setBuildError(`Las patas no pueden cruzarse. Sigue ${strike(leg.strike)}.`); return; }
    if (now.length === 4 && short('P')! >= short('C')!) { setBuildError(`Las patas vendidas no pueden cruzarse. Sigue ${strike(leg.strike)}.`); return; }
    if (row?.view.legs.every((l, j) => l.strike === next[j].strike)) { clear(); return; }
    setDraft(next); build(chain, selected, next, 250);
  };
  const step = (i: number, dir: 1 | -1) => { const t = legs[i].type[0], ks = (chain?.rows ?? []).filter(r => r.type === t).map(r => r.strike).sort((a, b) => a - b), at = ks.indexOf(legs[i].strike), k = ks[at + dir]; if (at >= 0 && k != null) move(i, k); };

  const risk = view ? view.maxLoss + view.costs : null, gain = view?.maxGain == null ? null : view.maxGain - view.costs, exits = view ? exitsOf(view.credit, limits, view.costs) : null, fits = risk != null && risk <= limits.maxLossUsd;
  // El condor inverso no tiene objetivo ni corte definidos: se están investigando, y no se muestran los de otra estructura.
  const inverse = selected === 'reverse_iron_condor', debit = inverse || selected.includes('debit') || selected.startsWith('long_'), sane = !!view && !view.problem && (debit ? view.credit < 0 : view.credit > 0) && (view.maxGain == null || (gain ?? 0) > 0) && (inverse || exits!.tpNet > 0);
  const stop = !view ? '' : view.problem ? `No se puede armar: ${view.problem}.` : !sane ? 'Precio no operable: la salida con ganancia no cubre los costos.' : !fits ? `Riesgo sobre ${usd(limits.maxLossUsd)}.` : exitDays == null ? 'Elegí la salida.' : '';
  const horizon: Horizon | null = wanted ? { label: wanted.label, dte, impliedPct: wanted.straddlePct ?? chain?.expiry.straddlePct ?? null } : null, crossed = exitDays == null ? [] : crossing(state, dte, exitDays), outText = (d: number) => d >= dte ? `Al vencer, en ${dte} días` : `En ${d} días, quedan ${dte - d} al salir`;
  // En una columna, lo que se elige o se escribe pasa a la vista.
  const step0 = focus ? 'marcha' : reviewing ? 'borrador' : chosen ? 'elegida' : '', came = useRef(step0);
  useEffect(() => { if (came.current === step0) return; came.current = step0; if (step0 && window.innerWidth <= 980) panel.current?.scrollIntoView?.({ block: 'start' }); }, [step0]);
  const options = layerOptions(state), layer = options.find(o => o.id === ui.layer && !o.missing)?.id ?? '', [note, setNote] = useState('');
  return <div className="dk">
    <section className="dk-left" aria-label="Gráfico">
      <div className="dk-bar"><div role="group" aria-label="Vista">{([['precio', 'Precio'], ['volatilidad', 'Volatilidad'], ['payoff', 'Payoff'], ['escenarios', 'Escenarios']] as const).map(([v, t]) => <button key={v} type="button" aria-pressed={ui.view === v} onClick={() => setUi({ ...ui, view: v })}>{t}</button>)}</div>
        {ui.view === 'precio' && <><div role="group" aria-label="Período">{([[21, '1M'], [63, '3M'], [126, '6M'], [252, '1A']] as const).map(([v, t]) => <button key={v} type="button" aria-pressed={ui.range === v} onClick={() => setUi({ ...ui, range: v })}>{t}</button>)}</div>
          <select aria-label="Capa" value={layer} onChange={e => setUi({ ...ui, layer: e.target.value })}><option value="">Sin capa</option>{options.map(o => <option key={o.id} value={o.id} disabled={!!o.missing}>{o.name}{o.missing ? ` · ${o.missing}` : ''}</option>)}</select>
          {layer === 'recorridos' && state.move && <HelpTip term="Recorridos comparables"><p>La mitad de los recorridos de {state.move.sessions} ruedas terminó a menos de {num(state.move.medianAbsPct, 1)} % del inicio. Sólo {num(state.move.independent, 0)} períodos no se superponen. Describe el pasado.</p></HelpTip>}</>}
        {wanted && ui.view !== 'volatilidad' && <span className="dk-exit">{ui.view !== 'precio' && crossed.map(e => <i key={e.text} className={e.inside ? 'in' : ''} title={e.inside ? 'Antes de salir' : 'Después de salir'}>{e.text}</i>)}
          <label>Salida<select value={exitDays == null ? '' : String(exitDays)} disabled={!!focus || reviewing} onChange={e => pickExit(Number(e.target.value))}>{exitDays == null && <option value="">Elegir</option>}{focus && exitDays != null && !sessions.includes(exitDays) && exitDays !== dte && <option value={exitDays}>{exitDays <= 0 ? 'Cumplida' : outText(exitDays)}</option>}{sessions.map(d => d < dte && <option key={d} value={d}>{outText(d)}</option>)}<option value={dte}>{outText(dte)}</option></select></label></span>}</div>
      <DeskChart view={ui.view} layer={layer} exitDays={exitDays} sessions={sessions} outcome={outcome} outcomeError={outcomeError} onExit={focus || reviewing ? undefined : pickExit} state={state} price={price} range={ui.range} chain={chain} structure={focus ? running : building ? null : view} legs={legs} horizon={horizon} onMove={focus || reviewing || !chain ? undefined : move}/>
    </section>
    <aside ref={panel} className={'dk-panel' + (focus ? ' busy' : '')} aria-label={focus ? 'Operación en marcha' : 'Armado'}>
      <div className="dk-scroll">{top}
        {focus ? focus.body(chain, running, NO_PATHS) : <>
          <table className={'dk-table dk-pick' + (reviewing ? ' held' : '')}><thead><tr><th><select aria-label="Vencimiento" value={label} disabled={reviewing} onChange={e => setPicked(e.target.value)}>{choices.map(c => <option key={c.label} value={c.label}>{c.dte}d</option>)}</select></th><th>Strikes</th><th>Prima</th><th>Riesgo</th><th>Δ</th><th>Θ</th></tr></thead>
            <tbody>{rows?.map(r => { const on = r === row, v = on && draft ? custom : r.view, pick = () => { if (reviewing) return; clear(); setSelected(on ? '' : r.view.structure); }, loss = v ? v.maxLoss + v.costs : null; return <tr key={r.view.structure} tabIndex={0} aria-selected={on} onClick={pick} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } }}>
              <td>{deskName(r.view.structure)}</td><td>{strikesOf(on ? legs : r.view.legs)}</td><td>{num(v?.credit, 2, true)}</td><td className={loss != null && loss > limits.maxLossUsd ? 'neg' : ''}>{num(loss, 0)}</td><td>{num(v?.greeks?.delta, 1)}</td><td>{num(v?.greeks?.thetaPerDay, 1)}</td></tr>; })}</tbody></table>
          {error ? <p className="dk-warn" role="alert">{error} <Button compact onClick={() => load(wanted)}>Reintentar</Button></p> : !wanted ? <p className="dk-warn" role="status">Sin vencimientos de opciones: no llegó la cadena.</p> : !rows ? <div className="skeleton dk-wait" role="status" aria-label="Leyendo la cadena"/> : rows.length === 0 && <p className="dk-warn">Ninguna estructura tiene todas sus patas cotizadas.</p>}
          {chosen && <div className={building ? 'dk-busy' : ''} aria-busy={building}>
            <div className="dk-big"><Fig label={(view?.credit ?? 0) >= 0 ? 'Cobrás' : 'Pagás'} value={view ? usd(Math.abs(view.credit) * 100) : '—'}/><Fig label="Máx. pérdida" value={risk == null ? '—' : num(-risk, 0)} cls="neg"/><Fig label="Máx. ganancia" value={view && view.maxGain == null ? 'Sin tope' : num(gain, 0)} cls="pos"/></div>
            <LegsTable legs={legs} chain={chain} quoted={view?.legs} onStep={reviewing ? undefined : step}/>
            <div className="dk-grid4"><Fig wide label="Precios de equilibrio" value={view?.breakevens.map(b => num(b, 1)).join(' / ') || '—'}/><Fig label="Take profit" value={exits && !inverse ? num(Math.abs(exits.tp)) : '—'} sub={exits && !inverse && num(exits.tpNet, 0, true)}/><Fig label="Stop loss" value={exits?.sl == null || inverse ? '—' : num(Math.abs(exits.sl))} sub={exits?.slNet == null || inverse ? undefined : num(exits.slNet, 0, true)}/>
              <Fig label="Delta" value={num(view?.greeks?.delta, 1)}/><Fig label="Gamma" value={num(view?.greeks?.gamma)}/><Fig label="Theta/día" value={num(view?.greeks?.thetaPerDay, 2, true)}/><Fig label="Vega" value={num(view?.greeks?.vegaPerVolPoint, 1)}/>
              {draft && row && <div className="dk-edited"><button type="button" disabled={reviewing} onClick={clear}>Restablecer strikes</button></div>}</div>
            <AtExit outcome={outcome} error={outcomeError || (exitDays == null ? 'Elegí la salida.' : '')} when={exitDays == null ? 'a la salida' : exitDays >= dte ? 'al vencer' : `si salís en ${exitDays} días`}/></div>}
        </>}{bottom}</div>
      {focus ? focus.actions && <div className="dk-actions dk-held">{focus.actions}</div> : chosen ? <div className="dk-actions">{reviewing && view ? <>
        <p className="dk-order"><b>1 {deskName(selected)} {strikesOf(legs)}</b><span>{chain?.expiry.dte} días · límite {num(view.credit, 2, true)} · riesgo {num(risk, 0)} / {usd(limits.maxLossUsd)}</span></p>
        {review(view, { ...base(chain!, selected, legs.map(plan)), ...(exitDays != null ? { exitDays } : {}) }, () => setReviewing(false))}</>
        : <><Fig label="Riesgo" value={`${num(risk, 0)} / ${num(limits.maxLossUsd, 0)}`} cls={fits ? '' : 'neg'}/><Fig label="Natural · mid" value={num(view?.credit, 2, true)} sub={num(view?.midCredit, 2, true)}/>
          <Button variant="primary" disabled={!view || building || !!stop} onClick={() => setReviewing(true)}>Revisar orden</Button><p role="status" className={'dk-foot' + (buildError || stop ? ' neg' : '')}>{buildError || stop}</p></>}</div>
        : practice.onPass && wanted && <form className="dk-actions dk-nogo" onSubmit={e => { e.preventDefault(); if (!practice.busy) practice.onPass!(note, dte, exitDays ?? undefined).then(ok => { if (ok) setNote(''); }); }}>
          <input aria-label="Motivo del pase" placeholder="Motivo del pase" maxLength={600} value={note} onChange={e => setNote(e.target.value)}/><Button type="submit" pending={practice.busy === 'pass'} disabled={!!practice.busy || !note.trim()}>No operar</Button>
          {practice.passed && <p role="status" className="dk-foot">Pase registrado.</p>}</form>}
    </aside>
  </div>;
}

/** La invalidación propuesta: el cierre de SPY que cruza el equilibrio al vencer. Si hoy ya se cumple, como en los débitos, no se propone: la escribe el trader. */
export function invalidText(view: StructureView, spot: number) {
  const be = [...view.breakevens].sort((a, b) => a - b), up = ['put_credit_spread', 'call_debit_spread'].includes(view.structure);
  if (be.length === 2) return view.credit > 0 && spot > be[0] && spot < be[1] ? `SPY cierra fuera de ${num(be[0], 1)}–${num(be[1], 1)}` : '';
  return be.length === 1 && (up ? spot > be[0] : spot < be[0]) ? `SPY cierra ${up ? 'bajo' : 'sobre'} ${num(be[0], 1)}` : '';
}

/** Lo que se escribe antes de dejar lista la orden o abrir en la práctica. La invalidación viene propuesta con los break-evens. */
export function ReviewForm({ view, spot, busy, pending, blocked, action, invalidation, onSubmit, back }: { view: StructureView; spot: number; busy: boolean; pending: boolean; blocked: string; action: string; invalidation?: boolean; onSubmit: (thesis: string, invalid: string) => void; back: () => void }) {
  const [thesis, setThesis] = useState('');
  const [invalid, setInvalid] = useState(() => invalidText(view, spot));
  const ready = !blocked && (!invalidation || (!!thesis.trim() && !!invalid.trim()));
  return <form className="dk-review" onSubmit={e => { e.preventDefault(); if (ready && !busy) onSubmit(thesis, invalid); }}>
    <label>Tesis<input autoFocus maxLength={600} value={thesis} onChange={e => setThesis(e.target.value)}/></label>
    {invalidation && <label>Invalidación<input maxLength={300} value={invalid} onChange={e => setInvalid(e.target.value)}/></label>}
    {blocked && <p className="dk-warn">{blocked}</p>}
    <div><Button disabled={busy} onClick={back}>Volver</Button><Button type="submit" variant="primary" pending={pending} disabled={busy || !ready}>{action}</Button></div></form>;
}
