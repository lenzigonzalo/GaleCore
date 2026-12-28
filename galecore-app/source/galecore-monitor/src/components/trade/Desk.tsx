import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useCurrentUserStore } from '../../store/useCurrentUserStore';
import { Button } from '../common/Button';
import type { ComparisonRow, ExitView, Expiry, Leg, Paper, StructureBody, StructureView, TradeChain, TradeSource, TradeState } from '../../api/trade';
import { tradeError } from '../../api/trade';
import type { Decision, DecisionKind, Layers } from '../../api/desk';
import { HelpTip } from '../common/HelpTip';
import { crossing, DeskChart, DeskLeg, DeskView, Horizon } from './DeskChart';
import { DecideForm, DIRECTION, Save } from './DeskDecide';
import type { ChatRef } from '../lab/chatRefs';
import type { ChatOrigin } from '../../api/hilo';
import { DeskImpact } from './DeskImpact';
import { DayMark, layerOptions } from './layers';
import { clock, compact, day, num, tone, usd } from './format';
import './Desk.css';

const NAMES: Record<string, string> = { iron_condor: 'Iron condor', put_credit_spread: 'Bull put', call_credit_spread: 'Bear call', call_debit_spread: 'Bull call', put_debit_spread: 'Bear put', reverse_iron_condor: 'Condor inverso' };
export const deskName = (s: string) => NAMES[s] ?? s;
const strike = (k: number) => num(k, Number.isInteger(k) ? 0 : 1);
export const strikesOf = (legs: { type: string; strike: number }[]) => ['P', 'C'].map(t => legs.filter(l => l.type[0] === t).map(l => l.strike).sort((a, b) => a - b).map(strike).join('/')).filter(Boolean).join(' · ');
const plan = (l: DeskLeg): Leg => ({ side: l.side as Leg['side'], type: l.type[0] as Leg['type'], strike: l.strike });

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
/** Lo que falta hasta el strike vendido más cercano, en % de SPY; negativo si ya lo cruzó. */
export function toShort(legs: DeskLeg[], spot: number) {
  const gaps = legs.filter(l => l.side === 'SELL').map(l => (l.type[0] === 'C' ? l.strike - spot : spot - l.strike) / spot * 100), gap = gaps.length ? Math.min(...gaps) : null;
  return gap == null ? { value: '—' } : gap < 0 ? { value: `${num(-gap, 1)} %`, sub: 'ITM', cls: 'neg' } : { value: `${num(gap, 1)} %` };
}

/** `quoted`: los precios con los que se hizo la cuenta que se muestra; la cadena sólo completa IV e interés abierto. */
export function LegsTable({ legs, chain, quoted, onStep }: { legs: DeskLeg[]; chain: TradeChain | null; quoted?: StructureView['legs']; onStep?: (i: number, dir: 1 | -1) => void }) {
  return <table className="dk-table dk-legs"><thead><tr><th>Pata</th><th>Strike</th><th>Bid</th><th>Ask</th><th>IV</th><th>Δ</th><th>OI</th></tr></thead><tbody>{legs.map((l, i) => {
    const r = chain?.rows.find(q => q.type === l.type[0] && q.strike === l.strike), q = quoted?.find(x => x.type[0] === l.type[0] && x.strike === l.strike) ?? r, name = `${l.side === 'SELL' ? 'Venta' : 'Compra'} ${l.type[0] === 'C' ? 'call' : 'put'}`;
    return <tr key={i}><td>{name}</td><td>{onStep ? <span className="dk-step"><button type="button" aria-label={`${name}: bajar strike`} onClick={() => onStep(i, -1)}>−</button><b>{strike(l.strike)}</b><button type="button" aria-label={`${name}: subir strike`} onClick={() => onStep(i, 1)}>+</button></span> : <b>{strike(l.strike)}</b>}</td>
      <td>{num(q?.bid)}</td><td>{num(q?.ask)}</td><td>{r?.iv == null ? '—' : num(r.iv * 100, 1)}</td><td>{num(q?.delta)}</td><td>{compact(r?.openInterest)}</td></tr>; })}</tbody></table>;
}

const KEY = 'galecore:trade:desk';
const saved = (): { view: DeskView; range: number; layer: string } => { try { return { view: 'precio', range: 63, layer: '', ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { view: 'precio', range: 63, layer: '' }; } };

/** Lo que ocupa el panel cuando hay algo en marcha (orden preparada, posición) en lugar del armado. */
export interface DeskFocus { structure: string; legs: DeskLeg[]; expiration: string | null; dte: number; credit: number; body: (chain: TradeChain | null, view: StructureView | null) => React.ReactNode; actions?: React.ReactNode; reviewable?: boolean }

/** Sólo en Práctica: se elige cuándo salir aparte del vencimiento, y no operar es una decisión más. */
export interface DeskPlan { day: number; sessions: number[]; heldDays: number | null; busy: string; onPass?: (note: string, dte: number, exitDays?: number) => Promise<boolean>; passed: boolean }

/** Sólo en vivo: las capas, el registro de decisiones y el borrador que se retoma. */
export interface DeskLive { layers: Layers | null; layersError: string; operations: DayMark[]; waits: DayMark[] | null; decisions?: Decision[]; resume: { sequence: number; decision: Decision } | null; canDecide: boolean;
  decide: (kind: DecisionKind, fields: Parameters<Save>[1], context: { structure: string; view: StructureView | null; rows: ComparisonRow[]; expiration: string; dataAt: string | null }) => Promise<unknown>; ask?: (text: string, refs?: ChatRef[]) => void;
  /** Las ideas en curso. */ theses?: Decision[]; /** Abrir el chat del que salió una decisión. */ onOrigin?: (o: ChatOrigin) => void; /** Una rueda pedida desde otra sección. */ goTo?: { date: string; sequence: number; /** Último pedido atendido: volver de Práctica no lo repite. */ seen: React.MutableRefObject<number> } }
/** Lo que recibe el paso siguiente al armado. */
export interface ReviewContext { rows: ComparisonRow[]; exitDays: number | null; exits: ReturnType<typeof exitsOf> | null; dataAt: string | null; draft: Decision | null }
/** La idea en vivo sobrevive a cambiar de pestaña; sólo en memoria. */
let keptIdea: { picked: string; selected: string; draft: Leg[] | null; exitAt: number | 'venc' | null; who: string | null } | null = null;
const whoami = () => useCurrentUserStore.getState().user?.userId ?? null;
const epoch = () => Math.floor(Date.parse(new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' })) / 86_400_000);

/**
 * La mesa: un gráfico grande y un panel. Se compara, se ajustan los strikes (también arrastrando) y se revisa; `review` es lo que
 * sigue en cada modo. Las cuentas las hace la API: cada cambio de strike se vuelve a pedir.
 */
export function Desk({ state, source, price, limits, focus, top, bottom, blocked, review, plan: practice, desk }: {
  state: TradeState; source: TradeSource; price: number; limits: Limits; focus?: DeskFocus | null; top?: React.ReactNode; bottom?: React.ReactNode; blocked: string; plan?: DeskPlan; desk?: DeskLive;
  review: (view: StructureView, body: StructureBody, back: () => void, context: ReviewContext) => React.ReactNode;
}) {
  const live = state.mode === 'live';
  const [ui, setUi] = useState(saved), [idea] = useState(live && keptIdea?.who === whoami() ? keptIdea : null);
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(ui)); } catch { /* sin guardado */ } }, [ui]);
  const choices = useMemo(() => { const ok = state.term.filter(t => t.dte >= 30 && t.dte <= 45); return ok.length ? ok : state.term; }, [state.term]);
  const [picked, setPicked] = useState(idea?.picked ?? '');
  const held0 = focus ? focus.expiration ?? `${focus.dte} d` : '', heldDte = focus?.dte ?? 0;
  // Lo que está en marcha manda el vencimiento, aunque ya no figure entre los que se ofrecen.
  const fixed = useMemo<Expiry | undefined>(() => !held0 ? undefined : state.term.find(t => t.label === held0) ?? { label: held0, dte: heldDte, atmStrike: null, atmIv: null, straddle: null, straddlePct: null, putIv25: null, callIv25: null, putSkew: null, callSkew: null, putVolume: null, callVolume: null, putOi: null, callOi: null }, [held0, heldDte, state.term]);
  const wanted = fixed ?? choices.find(t => t.label === picked) ?? choices.find(t => t.label === state.move?.label) ?? choices[0];
  const [chain, setChain] = useState<TradeChain | null>(null), [rows, setRows] = useState<ComparisonRow[] | null>(null), [error, setError] = useState('');
  const [selected, setSelected] = useState(practice ? '' : idea?.selected ?? 'iron_condor');
  const [draft, setDraft] = useState<Leg[] | null>(idea?.draft ?? null), [custom, setCustom] = useState<StructureView | null>(null), [building, setBuilding] = useState(false), [buildError, setBuildError] = useState('');
  const [pin, setPin] = useState<string | null>(null), [missingDay, setMissingDay] = useState('');
  const [reviewing, setReviewing] = useState(false), [deciding, setDeciding] = useState<Exclude<DecisionKind, 'borrador'> | null>(null), [resumed, setResumed] = useState<Decision | null>(null), wants0 = useRef<Decision | null>(null);
  const asked = useRef(0), built = useRef(0), timer = useRef(0), held = useRef(false); held.current = reviewing;
  const clear = useCallback(() => { built.current++; window.clearTimeout(timer.current); setDraft(null); setCustom(null); setBuilding(false); setBuildError(''); setReviewing(false); setDeciding(null); setResumed(null); }, []);
  useEffect(() => () => { asked.current++; built.current++; window.clearTimeout(timer.current); }, []);

  const base = useCallback((c: TradeChain, structure: string, legs: Leg[]): StructureBody => ({ structure, dte: c.expiry.dte, expiration: live ? c.expiry.label : undefined, delta: 0.2, width: 5, legs }), [live]);
  const build = useCallback((c: TradeChain, structure: string, legs: Leg[], wait: number) => {
    const n = ++built.current; setBuilding(true); setBuildError(''); window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => source.structure(base(c, structure, legs)).then(v => { if (n === built.current) setCustom(v); }, e => { if (n === built.current) { setCustom(null); setBuildError(tradeError(e)); } }).finally(() => { if (n === built.current) setBuilding(false); }), wait);
  }, [source, base]);

  // Retomar un borrador: las mismas patas, con los precios de ahora. Si su vencimiento ya no se ofrece, se dice.
  const restore = useCallback((c: TradeChain, r: ComparisonRow[]) => {
    const d = wants0.current, a = d?.alternatives.find(x => x.chosen); wants0.current = null; if (!d || !a || c.expiry.label !== a.expiration) return;
    const legs = a.legs.map(plan), row = r.find(x => x.view.structure === a.structure);
    if (!row) { setBuildError('La estructura del borrador no se puede armar ahora.'); return; }
    setSelected(a.structure); if (strikesOf(row.view.legs) !== strikesOf(legs)) { setDraft(legs); build(c, a.structure, legs, 0); }
    setResumed(d); setReviewing(true);
  }, [build]);
  const label = wanted?.label ?? '', edit = useRef<{ structure: string; legs: Leg[] } | null>(null);
  edit.current = draft ? { structure: selected, legs: draft } : null;
  const load = useCallback((e: Expiry | undefined, fresh: boolean) => {
    if (!e || (!fresh && held.current)) return;
    const n = ++asked.current; if (fresh) { setChain(null); setRows(null); clear(); } setError('');
    source.chain(e).then(async c => {
      if (n !== asked.current || (!fresh && held.current)) return;
      if (live && c.expiry.label !== e.label) { setError(`Llegó la cadena de otro vencimiento (${day(c.expiry.label, true)}).`); return; }
      if (fresh) setChain(c);
      const r = await source.compare(c.expiry); if (n !== asked.current || (!fresh && held.current)) return;
      // Al renovar, cadena y comparación cambian juntas: nunca precios nuevos con cuentas viejas.
      setChain(c); setRows(r); if (wants0.current && live) restore(c, r); else if (!fresh && edit.current) build(c, edit.current.structure, edit.current.legs, 0);
    }).catch(x => { if (n === asked.current) setError(tradeError(x)); });
  }, [source, live, clear, build, restore]);
  // En la práctica, avanzar de rueda es otra cadena. En vivo, se renueva sola con cada lectura mientras el mercado está abierto.
  const session = live ? '' : `${state.prices[state.prices.length - 2]?.c}|${state.spot}`;
  useEffect(() => { load(wanted, true); }, [load, label, session]); // eslint-disable-line react-hooks/exhaustive-deps
  const resume = desk?.resume;
  useEffect(() => {
    if (!resume) return; const a = resume.decision.alternatives.find(x => x.chosen), e = choices.find(t => t.label === a?.expiration);
    if (!a || !e) { setBuildError('El vencimiento del borrador ya no se ofrece. Armalo de nuevo o descartalo.'); return; }
    clear(); wants0.current = resume.decision; if (resume.decision.plan) setExitAt(Math.floor(Date.parse(resume.decision.plan.exitOn) / 86_400_000)); setPicked(e.label);
    if (e.label === label && chain && rows) restore(chain, rows);
  }, [resume?.sequence]); // eslint-disable-line react-hooks/exhaustive-deps
  // Abrir una rueda desde el chat o el calendario: el período se agranda lo necesario; si no está en la historia, se dice.
  const goTo = desk?.goTo;
  useEffect(() => {
    if (!goTo || goTo.seen.current === goTo.sequence) return; goTo.seen.current = goTo.sequence; const i = state.prices.findIndex(b => b.t === goTo.date);
    if (i < 0) { setMissingDay(`El ${day(goTo.date, true)} no está en las ruedas del gráfico.`); return; }
    const back = state.prices.length - i, range = [21, 63, 126, 252].find(r => r >= back);
    if (!range) { setMissingDay(`El ${day(goTo.date, true)} es anterior al último año.`); return; }
    setMissingDay(''); setUi(u => ({ ...u, view: 'precio', range: Math.max(u.range, range) })); setPin(goTo.date);
  }, [goTo?.sequence]); // eslint-disable-line react-hooks/exhaustive-deps
  const first = useRef(state.generatedAt);
  useEffect(() => { if (first.current === state.generatedAt) return; first.current = state.generatedAt; if (live && state.marketPhase === 'abierto') load(wanted, false); }, [state.generatedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  // La cuenta de lo que ya está en marcha, para poder dibujarla con el precio al que entró.
  const [running, setRunning] = useState<StructureView | null>(null), focusKey = focus ? strikesOf(focus.legs) + focus.credit : '';
  useEffect(() => {
    setRunning(null); if (!focus || !chain) return; let current = true;
    source.structure(base(chain, focus.structure, focus.legs.map(plan))).then(v => { if (current && !v.problem) setRunning(netted(v, focus.credit)); }, () => undefined);
    return () => { current = false; };
  }, [focusKey, chain, source, base]); // eslint-disable-line react-hooks/exhaustive-deps

  const free = !!practice, inMotion = !!focus; useEffect(() => { if (inMotion) { clear(); if (free) setSelected(''); } }, [inMotion, clear, free]);
  // En Práctica no hay nada elegido de entrada: la pantalla no sugiere una estructura.
  const row = rows?.find(r => r.view.structure === selected) ?? (free ? null : rows?.[0]) ?? null;
  const raw = draft ? custom : row?.view ?? null, view = useMemo(() => raw && !raw.problem ? netted(raw) : raw, [raw]), legs: DeskLeg[] = focus ? focus.legs : draft ?? row?.view.legs ?? [];
  // La salida se guarda como rueda de la práctica: al avanzar, lo que falta baja solo.
  const [exitAt, setExitAt] = useState<number | 'venc' | null>(idea?.exitAt ?? null), dte = wanted?.dte ?? 0, sessions = practice?.sessions ?? desk?.layers?.sessions ?? [], plans = !!practice || !!desk;
  useEffect(() => { if (live) keptIdea = { picked, selected, draft, exitAt, who: whoami() }; }, [live, picked, selected, draft, exitAt]);
  const ahead = practice && typeof exitAt === 'number' ? exitAt - practice.day : 0, chosen = exitAt === 'venc' ? dte : ahead > 0 && sessions[ahead - 1] <= dte ? sessions[ahead - 1] : null;
  // En vivo se propone la salida del piloto (21 días antes de vencer) y se guarda como fecha: pasar de día no la corre.
  const rule = dte - limits.exitDte, planned0 = [...sessions].reverse().find(d => d <= rule) ?? (rule > 0 ? rule : null), dated = exitAt === 'venc' ? dte : typeof exitAt === 'number' && exitAt - epoch() > 0 && exitAt - epoch() <= dte ? exitAt - epoch() : planned0;
  const exitDays = practice ? focus ? practice.heldDays : chosen : desk ? focus ? rule : dated : null;
  const pickExit = (days: number) => { if (!plans || focus || reviewing) return; if (!practice) { setExitAt(days >= dte ? 'venc' : epoch() + days); return; } const i = sessions.indexOf(days); setExitAt(days >= dte ? 'venc' : i < 0 ? null : i + 1 + practice.day); };
  const [outcome, setOutcome] = useState<ExitView | null>(null), [outcomeError, setOutcomeError] = useState(''), wants = plans && source.exit && chain && !building && exitDays != null && exitDays > 0 ? focus?.structure ?? (view && !view.problem ? view.structure : '') : '';
  const outcomeKey = wants ? `${wants}|${strikesOf(legs)}|${exitDays}|${dte}|${focus?.credit ?? view?.credit}` : '';
  useEffect(() => {
    setOutcomeError(''); if (!outcomeKey || !chain) { setOutcome(null); return; } let current = true;
    const wait = window.setTimeout(() => source.exit!({ ...base(chain, wants, legs.map(plan)), exitDays: exitDays!, ...(focus && !practice ? { entryCredit: focus.credit } : {}) }).then(v => { if (!current) return; setOutcome(v.problem ? null : v); setOutcomeError(v.problem ? `Sin escenarios: ${v.problem}.` : ''); }, e => { if (current) { setOutcome(null); setOutcomeError(tradeError(e)); } }), 150);
    return () => { current = false; window.clearTimeout(wait); };
  }, [outcomeKey, chain, source, base]); // eslint-disable-line react-hooks/exhaustive-deps
  const crossed = plans && exitDays != null ? crossing(state, dte, exitDays) : [];
  const [note, setNote] = useState(''), passing = practice?.onPass && !focus && !row && !!wanted;
  const move = (i: number, k: number) => {
    if (!chain || !row || reviewing || focus) return;
    const now = legs.map(plan), leg = now[i], quote = chain.rows.find(r => r.type === leg.type && r.strike === k), next = now.map((l, j) => j === i ? { ...l, strike: k } : l);
    const pair = now.find((l, j) => j !== i && l.type === leg.type), short = (t: string) => next.find(l => l.side === 'SELL' && l.type === t)?.strike;
    if (!quote || !((quote.bid ?? 0) > 0) || !((quote.ask ?? 0) > 0)) { setBuildError(`${strike(k)} no tiene bid y ask. Sigue ${strike(leg.strike)}.`); return; }
    if (pair && (pair.strike === k || (pair.strike > k) !== (pair.strike > leg.strike))) { setBuildError(`Las patas no pueden cruzarse. Sigue ${strike(leg.strike)}.`); return; }
    if (now.length === 4 && short('P')! >= short('C')!) { setBuildError(`Las patas vendidas no pueden cruzarse. Sigue ${strike(leg.strike)}.`); return; }
    if (row.view.legs.every((l, j) => l.strike === next[j].strike)) { clear(); return; }
    setSelected(row.view.structure); setDraft(next); build(chain, row.view.structure, next, 250);
  };
  const step = (i: number, dir: 1 | -1) => { const t = legs[i].type[0], ks = (chain?.rows ?? []).filter(r => r.type === t).map(r => r.strike).sort((a, b) => a - b), at = ks.indexOf(legs[i].strike), k = ks[at + dir]; if (at >= 0 && k != null) move(i, k); };

  const risk = view ? view.maxLoss + view.costs : null, gain = view?.maxGain == null ? null : view.maxGain - view.costs, exits = view ? exitsOf(view.credit, limits, view.costs) : null;
  const fits = risk != null && risk <= limits.maxLossUsd, history = draft ? null : row?.history;
  // El condor inverso no tiene objetivo ni corte definidos: se están investigando, y no se muestran los de otra estructura.
  const inverse = row?.view.structure === 'reverse_iron_condor';
  const debit = inverse || (row?.view.structure ?? '').includes('debit'), sane = !!view && !view.problem && (debit ? view.credit < 0 : view.credit > 0) && (gain ?? 0) > 0 && (inverse || exits!.tpNet > 0);
  const stop = !view ? '' : view.problem ? `No se puede armar: ${view.problem}.` : !sane ? 'Precio no operable: la salida con ganancia no cubre los costos.' : !fits ? `Riesgo sobre ${usd(limits.maxLossUsd)}.` : practice && exitDays == null ? 'Elegí la salida.' : '';
  const horizon: Horizon | null = wanted ? { label: wanted.label, dte: wanted.dte, impliedPct: wanted.straddlePct ?? chain?.expiry.straddlePct ?? null } : null;
  const read = clock(chain?.asOf), shownView: DeskView = ui.view === 'impacto' && !desk ? 'precio' : ui.view;
  const options = layerOptions({ practice: !live, layers: desk?.layers ?? null, error: desk?.layersError ?? '', chain, state, operations: desk?.operations ?? [], waits: desk ? desk.waits : [] }), layer = options.find(o => o.id === ui.layer && !o.missing)?.id ?? '', series = desk?.layers?.layers.find(l => l.id === layer) ?? null;
  const implied = horizon?.impliedPct, e0 = chain?.expiry, context = { structure: focus?.structure ?? row?.view.structure ?? '', view: focus ? null : view, rows: rows ?? [], expiration: label, dataAt: chain?.asOf ?? null };

  return <div className="dk">
    <section className="dk-left" aria-label="Gráfico">
      {missingDay && <p className="dk-warn" role="status">{missingDay} <Button compact onClick={() => setMissingDay('')}>Cerrar</Button></p>}
      <div className="dk-bar"><div role="group" aria-label="Vista">{([['precio', 'Precio'], ['volatilidad', 'Volatilidad'], ['payoff', 'Payoff'], ['escenarios', 'Escenarios'], ...(desk ? [['impacto', 'Antes y después']] as const : [])] as const).map(([v, t]) => <button key={v} type="button" aria-pressed={shownView === v} onClick={() => setUi({ ...ui, view: v })}>{t}</button>)}</div>
        {shownView === 'precio' && <><div role="group" aria-label="Período">{([[21, '1M'], [63, '3M'], [126, '6M'], [252, '1A']] as const).map(([v, t]) => <button key={v} type="button" aria-pressed={ui.range === v} onClick={() => setUi({ ...ui, range: v })}>{t}</button>)}</div>
          <select aria-label="Capa" value={layer} onChange={e => setUi({ ...ui, layer: e.target.value })}><option value="">Sin capa</option>{options.map(o => <option key={o.id} value={o.id} disabled={!!o.missing}>{o.name}{o.missing ? ` · ${o.missing}` : ''}</option>)}</select>
          {series && <HelpTip term={series.name}><p>{series.question}</p><p>{series.source}. {series.lag}.</p>{series.problem && <p>{series.problem}</p>}<p>Sirve para contrastar la idea. No dispara nada.</p></HelpTip>}
          {layer === 'recorridos' && state.move && <HelpTip term="Recorridos comparables"><p>La mitad de los recorridos de {state.move.sessions} ruedas terminó a menos de {num(state.move.medianAbsPct, 1)} % del inicio. Sólo {num(state.move.independent, 0)} períodos no se superponen. Describe el pasado.</p></HelpTip>}
          {layer === 'gamma' && <HelpTip term="Niveles de gamma"><p>Estimados con el interés abierto de ayer y un supuesto sobre quién vendió cada opción. No son soportes comprobados.</p></HelpTip>}
          {live && implied != null && <span className="dk-tip">±{num(implied, 1)} %<HelpTip term="Rango implícito"><p>Hasta el {day(horizon!.label)}, {dte} días. Es el precio medio del straddle{e0?.atmStrike ? ` de ${strike(e0.atmStrike)}` : ' ATM'} dividido por SPY{e0?.atmIv ? `, con volatilidad ${num(e0.atmIv, 1)} %` : ''}. Cadena de las {read} ARG.</p><p>En el medio del plazo se reparte con la raíz del tiempo. Es lo que se paga hoy, no un pronóstico.</p></HelpTip></span>}</>}
        {plans && wanted && shownView !== 'volatilidad' && <span className="dk-exit">{shownView !== 'precio' && crossed.map(e => <i key={e.text} className={e.inside ? 'in' : ''} title={e.inside ? 'Antes de salir' : 'Después de salir'}>{e.text}</i>)}
          <label>Salida<select value={exitDays == null ? '' : String(exitDays)} disabled={!!focus || reviewing} onChange={e => pickExit(Number(e.target.value))}>{exitDays == null && <option value="">Elegir</option>}{(focus || !practice) && exitDays != null && !sessions.includes(exitDays) && exitDays !== dte && <option value={exitDays}>{exitDays <= 0 ? 'Cumplida' : `${exitDays} d`}</option>}{sessions.map((d, i) => d < dte && <option key={d} value={d}>{i + 1} {i ? 'ruedas' : 'rueda'} · {d} d</option>)}<option value={dte}>Al vencer · {dte} d</option></select></label></span>}</div>
      {shownView === 'impacto' && desk ? <div className="dk-chart">{focus ? <p className="dk-empty">Hay una operación en marcha: no se suma otra. Su efecto está en Ver capital.</p> : <DeskImpact view={building ? null : view} legs={legs.map(plan)} exitDays={exitDays} expiration={label} onAsk={desk.ask}/>}</div> : <DeskChart view={shownView} layer={layer} series={series} past={desk?.layers?.pastEvents ?? []} marks={layer === 'operaciones' ? desk?.operations ?? [] : layer === 'esperas' ? desk?.waits ?? [] : []} notes={[...(desk?.operations ?? []), ...(desk?.waits ?? [])]} decisions={desk?.decisions} onAsk={desk?.ask} onOrigin={desk?.onOrigin} news={!!desk} pin={pin} onPin={setPin} exitDays={exitDays} sessions={sessions} outcome={outcome} outcomeError={outcomeError} onExit={plans && !focus && !reviewing ? pickExit : undefined} state={state} price={price} range={ui.range} chain={chain} structure={focus ? running : building ? null : view} legs={legs} horizon={horizon} onMove={focus || reviewing || !chain ? undefined : move}/>}
    </section>
    <aside className="dk-panel" aria-label={focus ? 'Operación en marcha' : 'Armado'}>
      <div className="dk-scroll">{top}
        {focus ? focus.body(chain, running) : <>
          <table className={'dk-table dk-pick' + (reviewing ? ' held' : '')}><thead><tr><th><select aria-label="Vencimiento" value={label} disabled={reviewing} onChange={e => setPicked(e.target.value)}>{choices.map(c => <option key={c.label} value={c.label}>{live ? `${day(c.label)} · ` : ''}{c.dte}d</option>)}</select></th><th>Strikes</th><th>Prima</th><th>Riesgo</th><th>Δ</th><th>Θ</th></tr></thead>
            <tbody>{rows?.map(r => { const on = r === row, v = on && draft ? custom : r.view, pick = () => { if (reviewing || (on && !free)) return; clear(); setSelected(on ? '' : r.view.structure); }, loss = v ? v.maxLoss + v.costs : null; return <tr key={r.view.structure} tabIndex={0} aria-selected={on} onClick={pick} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } }}>
              <td>{deskName(r.view.structure)}</td><td>{strikesOf(on ? legs : r.view.legs)}</td><td>{num(v?.credit, 2, true)}</td><td className={loss != null && loss > limits.maxLossUsd ? 'neg' : ''}>{num(loss, 0)}</td><td>{num(v?.greeks?.delta, 1)}</td><td>{num(v?.greeks?.thetaPerDay, 1)}</td></tr>; })}</tbody></table>
          {error ? <p className="dk-warn" role="alert">{error} <Button compact onClick={() => load(wanted, true)}>Reintentar</Button></p> : !wanted ? <p className="dk-warn" role="status">Sin vencimientos de opciones: no llegó la cadena.</p> : !rows ? <div className="skeleton dk-wait" role="status" aria-label="Leyendo la cadena"/> : rows.length === 0 && <p className="dk-warn">Ninguna estructura tiene todas sus patas cotizadas.</p>}
          {row && <div className={building ? 'dk-busy' : ''} aria-busy={building}>
            <div className="dk-big"><Fig label={(view?.credit ?? 0) >= 0 ? 'Cobrás' : 'Pagás'} value={view ? usd(Math.abs(view.credit) * 100) : '—'}/><Fig label="Máx. pérdida" value={risk == null ? '—' : num(-risk, 0)} cls="neg"/><Fig label="Máx. ganancia" value={num(gain, 0)} cls="pos"/></div>
            <LegsTable legs={legs} chain={chain} quoted={view?.legs} onStep={reviewing ? undefined : step}/>
            <div className="dk-grid4"><Fig wide label="Break-even" value={view?.breakevens.map(b => num(b, 1)).join(' / ') || '—'}/><Fig label="Take profit" value={exits && !inverse ? num(Math.abs(exits.tp)) : '—'} sub={exits && !inverse && num(exits.tpNet, 0, true)}/><Fig label="Stop loss" value={exits?.sl == null || inverse ? '—' : num(Math.abs(exits.sl))} sub={exits?.slNet == null || inverse ? undefined : num(exits.slNet, 0, true)}/>
              <Fig label="Delta" value={num(view?.greeks?.delta, 1)}/><Fig label="Gamma" value={num(view?.greeks?.gamma)}/><Fig label="Theta/día" value={num(view?.greeks?.thetaPerDay, 2, true)}/><Fig label="Vega" value={num(view?.greeks?.vegaPerVolPoint, 1)}/>
              {draft ? <div className="dk-edited"><button type="button" disabled={reviewing} onClick={clear}>Restablecer strikes</button><span>Sin histórico comparable</span></div>
                : <><Fig label="Prom. a vto." value={num(history?.averageUsd, 0, true)} cls={tone(history?.averageUsd)}/><Fig label="Peor 10 %" value={num(history?.worstTenthUsd, 0)}/><Fig label="Aciertos a vto." value={history ? `${num(history.winShare, 0)} %` : '—'}/><Fig label="Ventanas" value={num(history?.independent, 0)}/></>}</div></div>}
        </>}{bottom}</div>
      {deciding && desk ? <div className="dk-actions"><DecideForm key={deciding} kind={deciding} alive={desk.theses?.find(t => t.direction === (DIRECTION[context.structure] ?? ''))} back={() => setDeciding(null)} onSave={(kind, fields) => desk.decide(kind, fields, context)}/></div>
        : focus ? focus.actions && <div className="dk-actions">{focus.actions}{desk?.canDecide && focus.reviewable && <Button onClick={() => setDeciding('revisar')}>Revisar posición</Button>}</div> : passing ? <form className="dk-actions dk-nogo" onSubmit={e => { e.preventDefault(); if (!practice!.busy) practice!.onPass!(note, dte, exitDays ?? undefined).then(ok => { if (ok) setNote(''); }); }}>
        <input aria-label="Motivo del pase" placeholder="Motivo del pase" maxLength={600} value={note} onChange={e => setNote(e.target.value)}/><Button type="submit" pending={practice!.busy === 'pass'} disabled={!!practice!.busy || !note.trim()}>No operar</Button>
        {practice!.passed && <p role="status" className="dk-foot">Pase registrado.</p>}</form> : row && <div className="dk-actions">{reviewing && view ? <>
        <p className="dk-order"><b>1 {deskName(row.view.structure)} {strikesOf(legs)}</b><span>{live ? day(chain?.expiry.label, true) : `${chain?.expiry.dte} días`} · límite {num(view.credit, 2, true)} · riesgo {num(risk, 0)} / {usd(limits.maxLossUsd)}</span></p>
        {review(view, { ...base(chain!, row.view.structure, legs.map(plan)), ...(exitDays != null ? { exitDays } : {}) }, () => { setReviewing(false); setResumed(null); }, { rows: rows ?? [], exitDays, exits: inverse ? null : exits, dataAt: chain?.asOf ?? null, draft: resumed })}</>
        : <><Fig label="Riesgo" value={`${num(risk, 0)} / ${num(limits.maxLossUsd, 0)}`} cls={fits ? '' : 'neg'}/><Fig label="Natural · mid" value={num(view?.credit, 2, true)} sub={num(view?.midCredit, 2, true)}/>
          <Button variant="primary" disabled={!view || building || !!stop} onClick={() => setReviewing(true)}>{desk ? 'Preparar borrador' : 'Revisar orden'}</Button><p role="status" className={'dk-foot' + (buildError || stop ? ' neg' : '')}>{buildError || stop || blocked || (read !== '—' && live ? `Cadena de las ${read} ARG` : '')}</p>{desk?.canDecide && <div className="dk-more"><Button compact onClick={() => setDeciding('esperar')}>Esperar</Button><Button compact onClick={() => setDeciding('descartar')}>Descartar</Button></div>}</>}</div>}
      {!focus && !row && !deciding && desk?.canDecide && <div className="dk-actions"><div className="dk-more"><Button compact onClick={() => setDeciding('esperar')}>Esperar</Button></div></div>}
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
