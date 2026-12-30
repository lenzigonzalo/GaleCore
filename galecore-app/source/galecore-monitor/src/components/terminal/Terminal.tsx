import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Button } from '../common/Button';
import { ContextMenu, MenuItem } from '../common/ContextMenu';
import { ChatRef, useOfferRefs, visto } from '../lab/chatRefs';
import type { Decision, DecisionKind } from '../../api/desk';
import type { FullLeg, PassRow, SearchTrace } from '../../api/explore';
import { AskChat, ChatOrigin, PROJECT } from '../../api/hilo';
import { Expiry, liveSource, paperApi, PaperPosition } from '../../api/trade';
import { strikesOf } from '../trade/Desk';
import { CapitalFigures, CapitalPage } from '../trade/DeskCapital';
import { DeskImpact } from '../trade/DeskImpact';
import { DecideForm, DIRECTION } from '../trade/DeskDecide';
import { useExplore } from '../trade/useExplore';
import { History, MethodPage } from '../trade/DeskMethod';
import { PaperPanel } from '../trade/PaperPanel';
import { TradeBoard } from '../trade/TradeBoard';
import { day, num } from '../trade/format';
import { Alert, alertsOf, needsRecovery } from './alerts';
import { Alerts } from './AlertStrip';
import type { ChartModel, Tool } from './chart/model';
import { TerminalChart } from './chart/TerminalChart';
import { addDays, daysTo, nyDay } from './dates';
import { Dock, DOCK } from './Dock';
import { FloatingWindow } from './FloatingWindow';
import { IdeaLeg, moveLeg, sameLegs, stepLeg, strikeText, legsKey, structureLabel, classify, expirationsOf, toggleLeg, toIdeaLegs, toLeg, legLabel } from './ideas';
import { bandOf, chartEvents, layerDefs, profileOf, profileText, scopeExpiries } from './layers';
import { IdeaChip, LayerStrip } from './LayerStrip';
import { FixBox } from './FixBox';
import { TradeBar } from './TradeBar';
import { ProfileFilter } from './ProfileFilter';
import { SetupMenu } from './SetupMenu';
import { Tools } from './Tools';
import { TopBar } from './TopBar';
import type { Book } from './useBook';
import { useChains } from './useChains';
import { useIdeas } from './useIdeas';
import { usePositions } from './usePositions';
import { useDecide } from './useDecide';
import type { Subscribe } from './useLegQuotes';
import { Subject, useSubject } from './useSubject';
import { useView } from './useView';
import { fit, freePlace, Rect, useWindows, WindowId } from './useWindows';
import { ChainWindow } from './windows/ChainWindow';
import { DayWindow } from './windows/DayWindow';
import { PathsWindow, TemplatesWindow, VolWindow } from './windows/MoreWindows';
import { PlaysWindow } from './windows/PlaysWindow';
import { ResultWindow } from './windows/ResultWindow';
import { TodayWindow } from './windows/TodayWindow';
import '../../pages/Trade.css';
import '../trade/Desk.css';
import './terminal.css';

/** Una rueda pedida desde otra sección y, si vino del chat, a cuál volver. */
export interface TradeRequest { sequence: number; date?: string; origin?: ChatOrigin }
interface Deciding { kind: Exclude<DecisionKind, 'borrador'>; seed: PassRow | null; trace: SearchTrace | null; /** Sobre lo que está al frente; si no, sobre el mercado. */ subject: boolean }
const NO_LEGS: IdeaLeg[] = [], NO_SESSIONS: number[] = [];
const blankExpiry = (label: string, dte: number): Expiry => ({ label, dte, atmStrike: null, atmIv: null, straddle: null, straddlePct: null, putIv25: null, callIv25: null, putSkew: null, callSkew: null, putVolume: null, callVolume: null, putOi: null, callOi: null });
const typing = (e: Event) => !!(e.target as HTMLElement).closest?.('input,select,textarea,[contenteditable],[role=dialog],[role=menu]');

/** GaleCore Trade (WS-0157): el gráfico ocupa la pantalla y todo lo demás se pone encima. Las cuentas las hace la API. */
export function Terminal({ book, feed, request, attended, menu, onPractice, onAskChat, onOpenChat }: {
  book: Book; /** Las patas en vivo. */ feed: Subscribe; request?: TradeRequest; /** Último pedido atendido: volver de Práctica no lo repite. */ attended: React.MutableRefObject<number>; menu: MenuItem[]; onPractice: () => void; onAskChat?: AskChat; onOpenChat?: (o: ChatOrigin) => void;
}) {
  const { state, paper, open, ticket, pending, limits } = book, today = nyDay(), win = useWindows(), ui = useView(win.windows, win.reset), ideas = useIdeas(), { front } = ideas;
  const term = useMemo(() => state?.term.filter(t => t.dte > 0) ?? [], [state]), chains = useChains(state?.generatedAt ?? '', book.trading), explore = useExplore(!!state, state?.generatedAt ?? '', state);
  // Días en que hay rueda: los que informa la API; mientras no llegan, los hábiles menos los feriados que se conocen.
  const sessions = useMemo(() => {
    if (book.layers?.sessions.length) return book.layers.sessions; if (!state) return NO_SESSIONS;
    const shut = new Set(state.events.filter(e => e.kind === 'feriado').map(e => e.date)); return Array.from({ length: 400 }, (_, i) => i + 1).filter(d => { const t = addDays(today, d), w = new Date(t + 'T00:00:00Z').getUTCDay(); return w > 0 && w < 6 && !shut.has(t); });
  }, [book.layers, state, today]);

  // Qué está al frente: la orden, siempre; si no, la idea elegida; si no, la posición.
  const [moving, setMoving] = useState<{ legs: IdeaLeg[]; exitOn: string | null } | null>(null), order = ticket?.structure ?? pending?.structure ?? null, closing = !!order && (ticket ?? pending)!.kind !== 'open' && !!open;
  const held = useMemo(() => open ? [open] : [], [open]), positions = usePositions(held, ui.user), shownPosition = positions.front;
  // El precio elegido vale para esas patas: si cambian, vuelve a ser el de ahora.
  const [chosenPrice, setPrice] = useState<{ key: string; credit: number } | null>(null), priceKey = front ? front.id + legsKey(front.legs) : '';
  const limit = chosenPrice?.key === priceKey ? chosenPrice.credit : undefined;
  const subject = useMemo((): Subject | null => {
    const own = (p?: PaperPosition | null): Subject | null => p ? { kind: 'posicion', id: p.position.positionId, structure: p.position.structure, legs: toIdeaLegs(p.position.legs), credit: p.position.entryCredit, exitOn: p.exitPlan?.effective ?? null } : null;
    if (order) {
      // Un cierre no es otra operación: al frente sigue la posición que se va a cerrar.
      return closing ? own(open) : { kind: 'orden', id: ticket?.id ?? pending!.ref, structure: order.structure, legs: toIdeaLegs(order.legs, order.expiration), credit: order.credit, exitOn: ticket ? paper?.ticketState?.exitPlan?.effective ?? null : null };
    }
    return front ? { kind: 'idea', id: front.id, legs: moving?.legs ?? front.legs, exitOn: moving ? moving.exitOn : front.exitOn, moving: !!moving, limit } : own(shownPosition?.p);
  }, [order, closing, ticket, pending, open, shownPosition, front, moving, limit, paper?.ticketState?.exitPlan?.effective]);
  const active = useSubject(subject, chains.chains, limits, sessions), idea = subject?.kind === 'idea' ? front : null;
  const locked = !!order;
  const candidate = idea && idea.trace?.id === explore.view?.trace.id && !moving
    ? explore.view?.alternatives.find(v => sameLegs(toIdeaLegs(v.legs), idea.legs)) : undefined;
  const thesis = candidate && explore.brief?.picks.find(p => p.id === candidate.id);

  // El vencimiento con que se trabaja: el de lo que está al frente o el elegido en la cadena.
  const [pick, setPick] = useState(''), inRange = useMemo(() => scopeExpiries('setup', term, ui.range), [term, ui.range]);
  const find = useCallback((label: string) => term.find(t => t.label === label) ?? (label ? blankExpiry(label, daysTo(label)) : undefined), [term]);
  const usual = inRange.find(t => t.label === state?.move?.label) ?? inRange[Math.floor(inRange.length / 2)] ?? term[0], selected = term.find(t => t.label === pick) ?? usual;
  const scoped = useMemo(() => scopeExpiries(ui.scope, term, ui.range), [ui.scope, term, ui.range]), wantsProfile = ['gex', 'oi'].some(id => ui.layers.includes(id)), expirations = active.expirations.join();
  const { need } = chains;
  useEffect(() => { if (state && wantsProfile) need(scoped); }, [need, scoped, wantsProfile, state]);
  useEffect(() => { if (state && expirations) need(expirations.split(',').map(e => find(e)!), true); }, [need, expirations, state, find]);
  const profile = useMemo(() => profileOf(scoped.flatMap(e => chains.chains[e.label] ? [chains.chains[e.label]] : []), state?.spot ?? 0, scoped.filter(e => !chains.chains[e.label] && !chains.errors[e.label]).map(e => e.label), scoped.filter(e => !chains.chains[e.label] && chains.errors[e.label]).map(e => e.label)), [scoped, chains.chains, chains.errors, state?.spot]);

  // Ideas: poner, sacar y mover. Cambiar las patas suelta el borrador guardado, que era de otras.
  const setLegs = (legs: IdeaLeg[]) => { if (idea && !locked) ideas.change(idea.id, { legs, draft: null }); };
  const touch = (leg: IdeaLeg, from: string) => { if (idea) setLegs(toggleLeg(idea.legs, leg)); else ideas.add([leg], from); };
  const pickLegs = (legs: FullLeg[], from: string, trace: SearchTrace) => { if (locked) { setNotice('Hay una orden al frente. Revisala antes de cambiar de jugada.'); return; } ideas.add(toIdeaLegs(legs), from, { trace }); win.open('resultado'); };
  const [notice, setNotice] = useState('');
  const resume = (d: Decision) => { const a = d.alternatives.find(x => x.chosen); if (!a || !term.some(t => t.label === a.expiration)) { setNotice('El vencimiento del borrador ya no se ofrece. Armalo de nuevo o descartalo.'); return; } setNotice(''); ideas.add(toIdeaLegs(a.legs, a.expiration), 'tu borrador guardado', { draft: d, exitOn: d.plan?.exitOn ?? null }); };
  const settle = () => { if (idea && moving) ideas.change(idea.id, { legs: moving.legs, exitOn: moving.exitOn, ...(sameLegs(moving.legs, idea.legs) ? {} : { draft: null }) }); setMoving(null); };

  // Una posición nueva pasa al frente.
  const openId = open?.position.positionId ?? '', came = useRef<string | null>(null), { show } = ideas, loaded = !!paper;
  useEffect(() => {
    if (!loaded) return; const first = came.current == null; came.current = openId; if (!first && openId) show(null);
  }, [loaded, openId, show]);
  // La idea que ya es una posición deja de ser una idea.
  useEffect(() => { if (!open) return; const same = ideas.ideas.find(i => sameLegs(i.legs, toIdeaLegs(open.position.legs))); if (same) ideas.remove(same.id); }, [openId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Decidir sin operar: esperar, descartar o revisar.
  const [deciding, setDeciding] = useState<Deciding | null>(null), decide = useDecide(book, request?.origin ?? null), canDecide = !!book.info;
  const startDecide = (d: Deciding) => { setDeciding(d); win.open('decidir'); };

  // Una rueda pedida desde el chat o el calendario: se agranda el período lo necesario y se abre su ficha.
  const [pinned, setPinned] = useState<string | null>(null);
  useEffect(() => {
    if (!request?.date || !state || attended.current === request.sequence) return; attended.current = request.sequence; const i = state.prices.findIndex(b => b.t === request.date), back = state.prices.length - i;
    if (i < 0) { setNotice(`El ${day(request.date, true)} no está en las ruedas del gráfico.`); return; }
    setNotice(''); ui.setView(v => ({ ...v, offset: 0, bars: Math.max(v.bars, Math.min(state.prices.length - 2, back + 5)) })); setPinned(request.date); win.open('rueda');
  }, [request?.sequence, !!state]); // eslint-disable-line react-hooks/exhaustive-deps

  const [full, setFull] = useState(!!document.fullscreenElement), [tool, setTool] = useState<Tool>('mano'), [picked, setPicked] = useState<string | null>(null), [fixing, setFixing] = useState(false), [spot, setSpot] = useState<{ at: { x: number; y: number }; price: number } | null>(null);
  useEffect(() => { const on = () => setFull(!!document.fullscreenElement); document.addEventListener('fullscreenchange', on); return () => document.removeEventListener('fullscreenchange', on); }, []);
  const topId = win.windows[win.windows.length - 1]?.id, keys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keys.current = e => {
    if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z' && !typing(e) && ui.undo) { e.preventDefault(); ui.undo(); setPicked(null); return; }
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || typing(e)) return;
    if (e.key === 'Escape') { if (tool !== 'mano') setTool('mano'); else if (picked) setPicked(null); else if (topId) win.close(topId); return; }
    if ((e.key === 'Delete' || e.key === 'Backspace') && picked) { e.preventDefault(); ui.setDrawings(ui.drawings.filter(d => d.id !== picked)); setPicked(null); return; }
    const w = DOCK.find(x => x.key === e.key.toUpperCase()); if (w && !(book.analysisOnly && w.id === 'libro') && !e.repeat) { e.preventDefault(); win.toggle(w.id); }
  };
  useEffect(() => { const on = (e: KeyboardEvent) => keys.current(e); document.addEventListener('keydown', on); return () => document.removeEventListener('keydown', on); }, []);

  const area = useRef<HTMLDivElement>(null), [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => { const el = area.current; if (!el || typeof ResizeObserver === 'undefined') return; const watch = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight })); watch.observe(el); return () => watch.disconnect(); }, []);

  const price = book.price, bars = state?.prices ?? [], prev = bars[bars.length - 2]?.c, change = price && prev ? (price / prev - 1) * 100 : null;
  const band = useMemo(() => bandOf(state?.term ?? []), [state]), horizon = Math.max(selected?.dte ?? 30, ...active.legs.map(l => daysTo(l.expiration))), reach = band(horizon);
  const defs = useMemo(() => state ? layerDefs(state, book.layers, book.layersError, profileText(profile), reach == null ? '' : `±${num(reach / state.spot * 100, 1)} %`) : [], [state, book.layers, book.layersError, profile, reach]);
  const ghosts = useMemo(() => subject?.kind === 'orden' ? [] : ideas.ideas.map((i, n) => ({ id: i.id, n: n + 1, legs: i.legs.map(l => ({ side: l.side, type: l.type, strike: l.strike, days: daysTo(l.expiration) })) })).filter(i => i.id !== front?.id), [ideas.ideas, front?.id, subject?.kind]);
  const model = useMemo((): ChartModel | null => !state || !price ? null : {
    bars: state.prices, averages: state.averages, spot: price, today, on: id => ui.layers.includes(id) && !ui.hidden.includes(id), panes: ui.layers.flatMap(id => defs.filter(d => d.id === id && d.where === 'debajo' && !ui.hidden.includes(id) && d.series)),
    band, expiries: state.term.map(t => ({ label: t.label, days: t.dte })), horizon, selected: selected ? { label: selected.label, days: selected.dte } : null, legs: active.legs.map(l => ({ side: l.side, type: l.type, strike: l.strike, days: daysTo(l.expiration) })), movable: !!idea && !locked,
    exit: active.exitDays == null || active.several ? null : { days: active.exitDays, max: active.maxExit, movable: !!idea && !locked }, field: active.field, target: active.exits?.tpNet ?? null, stop: active.exits?.slNet ?? null,
    ghosts, marks: book.marks, events: chartEvents(state.events, horizon), levels: state.levels, profile, drawings: ui.drawings, picked, pinned,
  }, [state, price, today, ui.layers, ui.hidden, ui.drawings, picked, defs, band, horizon, selected, active.legs, active.exitDays, active.maxExit, active.several, active.field, active.exits, idea, locked, ghosts, book.marks, profile, pinned]);

  const alerts: Alert[] = [...(notice ? [{ id: 'nota', tone: 'warning' as const, title: notice, close: true }] : []), ...alertsOf(book)];
  const ask = onAskChat && ((text: string, refs?: ChatRef[]) => onAskChat(PROJECT.spy, text, refs));
  useOfferRefs('trade', state && price ? [{ id: 'grafico:SPY', kind: 'gráfico', label: 'SPY en Trade', summary: `SPY ${num(state.spot)}, sesión ${state.session ?? 'sin fecha'}, mercado ${state.marketPhase}. ${state.situations.slice(0, 3).map(s => s.title).join('; ')}`, tools: ['galecore get trade.spy_state', 'galecore get trade.layers'], at: visto(new Date(state.generatedAt)) }] : []);
  const gestion = limits ? { targetPct: limits.takeProfitPct, stopPct: limits.stopLossPct, exitDte: limits.exitDte } : {};

  // Sobre un precio del gráfico: comprar, vender o marcarlo. Los precios son los de la cadena del vencimiento con que se trabaja.
  const at = active.several ? selected : find(active.expiration || selected?.label || ''), atChain = at && chains.chains[at.label];
  useEffect(() => { if (spot && at) need([at], true); }, [spot, at, need]);
  const priceItems = (): MenuItem[] => {
    if (!spot || !at) return []; const strikes = Array.from(new Set(atChain?.rows.map(r => r.strike) ?? [])), k = strikes.length ? strikes.reduce((a, b) => Math.abs(b - spot.price) < Math.abs(a - spot.price) ? b : a) : Math.round(spot.price);
    const trade = (side: 'BUY' | 'SELL', type: 'C' | 'P'): MenuItem => { const r = atChain?.rows.find(q => q.type === type && q.strike === k), v = side === 'BUY' ? r?.ask : r?.bid; return { label: `${side === 'BUY' ? 'Comprar' : 'Vender'} ${type === 'C' ? 'call' : 'put'} ${strikeText(k)} · ${day(at.label)}`, shortcut: v ? num(v) : atChain ? 'sin precio' : 'leyendo', disabled: !v || (idea?.legs.length ?? 0) >= 4 || !!order, onSelect: () => touch({ side, type, strike: k, expiration: at.label }, 'el gráfico') }; };
    return [trade('BUY', 'C'), trade('SELL', 'C'), 'separator', trade('BUY', 'P'), trade('SELL', 'P'), 'separator', { label: `Marcar ${num(spot.price)}`, onSelect: () => ui.setDrawings([...ui.drawings, { id: Date.now().toString(36), kind: 'nivel', a: { date: today, price: spot.price } }]) }, { label: 'Ver la cadena', onSelect: () => { setPick(at.label); win.open('cadena'); } }];
  };
  const chips: IdeaChip[] = [...(order && !closing ? [{ id: 'orden', n: '●', name: ticket ? 'Orden preparada' : 'Orden enviada', on: subject?.kind === 'orden' }] : []), ...positions.list.map(x => ({ id: x.id, n: '●', name: positions.list.length > 1 ? `Posición ${strikesOf(x.p.position.legs)}` : 'Posición', on: subject?.id === x.id, hidden: x.hidden })), ...ideas.ideas.map((i, n) => ({ id: i.id, n: String(n + 1), name: `${structureLabel(classify(i.legs))} ${strikesOf(i.legs)} · ${expirationsOf(i.legs).map(e => day(e)).join(' y ')}`, on: subject?.id === i.id }))];
  const account: MenuItem[] = book.analysisOnly ? [{ label: 'Datos y fuentes', onSelect: () => win.open('datos'), disabled: !state }] : [{ label: 'Libro', onSelect: () => win.open('libro'), disabled: !paper }, { label: 'Capital', onSelect: () => win.open('capital'), disabled: !book.info || !paper }, { label: 'Método e historia', onSelect: () => win.open('metodo') }, { label: 'Datos y fuentes', onSelect: () => win.open('datos'), disabled: !state }, 'separator', { label: 'Práctica con historia', onSelect: onPractice }];
  const more: MenuItem[] = idea ? [{ label: 'Antes y después en tu plan', disabled: active.several, onSelect: () => win.open('impacto') }, { label: 'Esperar', disabled: !canDecide, onSelect: () => startDecide({ kind: 'esperar', seed: null, trace: idea.trace, subject: true }) }, { label: 'Descartar idea', disabled: !canDecide, onSelect: () => startDecide({ kind: 'descartar', seed: null, trace: idea.trace, subject: true }) }] : subject?.kind === 'posicion' ? [{ label: 'Anotar una revisión', disabled: !canDecide, onSelect: () => startDecide({ kind: 'revisar', seed: null, trace: null, subject: true }) }, { label: 'Libro', onSelect: () => win.open('libro') }] : [];

  const content = (id: WindowId): { title: string; sub?: string; body: React.ReactNode } => {
    const wait = <p className="dk-empty" role="status">{book.stateError || 'Leyendo el mercado.'}</p>, name = active.legs.length ? `${structureLabel(active.structure)} ${active.legs.map(l => legLabel(l)).join(' ')} · ${active.expirations.map(e => day(e)).join(' y ')}` : '';
    switch (id) {
      case 'hoy': return { title: 'Hoy', body: !state ? wait : <TodayWindow x={explore} state={state} until={ui.range[1]} layers={ui.layers.filter(l => !ui.hidden.includes(l))} onLayer={l => ui.toggleLayer(l, true)} onSearch={(q, from) => { explore.search({ expirations: inRange.map(t => t.label), ...q, gestion: q.gestion ?? gestion }, from); win.open('jugadas'); }}/> };
      case 'jugadas': return { title: 'Jugadas', sub: `${ui.range[0]} a ${ui.range[1]} días`, body: !state ? wait : <PlaysWindow x={explore} analysisOnly={book.analysisOnly} gestion={gestion} term={inRange} shown={l => !!idea && sameLegs(idea.legs, toIdeaLegs(l))} onPick={(a, t, from) => pickLegs(a.legs, from, t)} onDecide={canDecide ? (kind, seed, trace) => startDecide({ kind, seed, trace, subject: false }) : undefined}/> };
      case 'plantillas': return { title: 'Plantillas', sub: selected && day(selected.label), body: !selected ? wait : <TemplatesWindow expiry={selected} stamp={book.trading ? state!.generatedAt : ''} limits={limits} onPick={(legs, n) => ideas.add(legs, `plantilla ${n}`)}/> };
      case 'cadena': return { title: 'Cadena', sub: selected && `${day(selected.label)} · ${selected.dte} días`, body: !selected ? wait : <ChainWindow term={term} picked={selected} onPick={setPick} chains={chains} legs={idea?.legs ?? NO_LEGS} locked={locked} spot={price ?? state!.spot} onLeg={l => touch(l, 'la cadena')}/> };
      case 'resultado': return { title: 'Resultado', sub: name, body: !state ? wait : <ResultWindow candidate={candidate} thesis={thesis} active={active} limits={limits} state={state} onLegs={idea && !locked ? setLegs : undefined}/> };
      case 'escenarios': return { title: 'Escenarios', sub: name, body: <PathsWindow active={active} gestion={gestion} stamp={state?.generatedAt ?? ''}/> };
      case 'volatilidad': return { title: 'Volatilidad', body: !state || !selected ? wait : <VolWindow state={state} chain={chains.chains[selected.label] ?? null} picked={selected}/> };
      case 'libro': return { title: 'Libro', sub: book.name, body: !paper ? <p className="dk-empty">{book.analysisOnly ? 'El Libro no está disponible en modo análisis.' : 'Esperando el libro de Paper.'}</p> : paper.access?.mine === false ? <p className="dk-empty">{paper.access.text}</p> : <PaperPanel bare paper={paper} synced={book.synced} syncError={book.syncError} refresh={book.loadPaper} repair={book.repair} spot={book.live ?? state?.spot ?? null} busy={book.busy} error={book.error} onBroker={b => book.write('switch', () => paperApi.switch(paper.book.enabled, b))} onConfirm={(t, ok) => book.write('confirm', () => paperApi.confirm(t, ok))} onDiscard={t => book.write('discard', () => paperApi.discard(t))} onClose={p => book.write('close', () => paperApi.close(p))} onLesson={(p, t) => book.write('lesson', () => paperApi.lesson(p, t))}><History/></PaperPanel> };
      case 'rueda': return { title: day(pinned, true), body: !state || !pinned ? wait : <DayWindow date={pinned} state={state} past={book.layers?.pastEvents ?? []} marks={book.marks} decisions={book.decisions} onAsk={ask} onOrigin={onOpenChat}/> };
      case 'capital': return { title: 'Capital', body: book.info && paper ? <><CapitalFigures info={book.info} full={book.info.capital.positions.length >= paper.limits.maxOpen} stress={book.stress.s} stressError={book.stress.error} real={book.real}/><CapitalPage shut={paper.entryBlocked} real={book.real} info={book.info} limits={paper.limits} onChange={book.setInfo}/></> : <p className="dk-empty">{book.infoError || 'Leyendo el capital.'}</p> };
      case 'impacto': return { title: 'Antes y después', sub: name, body: idea ? <DeskImpact view={active.building ? null : active.view} legs={idea.legs.map(toLeg)} exitDays={active.exitDays} expiration={active.expiration} onAsk={ask}/> : <p className="dk-empty">Poné una idea en el gráfico.</p> };
      case 'metodo': return { title: 'Método e historia', body: <MethodPage/> };
      case 'datos': return { title: 'Datos y fuentes', body: !state ? wait : <TradeBoard state={state} source={liveSource} livePrice={book.live} action={() => null}/> };
      case 'decidir': { const c = deciding?.subject ? { structure: active.structure, view: subject?.kind === 'idea' ? active.view : null, expiration: active.expiration, dataAt: active.chain?.asOf ?? null } : { structure: '', view: null, expiration: '', dataAt: deciding?.trace?.dataAt ?? null };
        return { title: 'Anotar', body: deciding && <DecideForm key={deciding.kind} kind={deciding.kind} seed={deciding.seed ?? undefined} alive={book.info?.theses?.find(t => t.direction === (DIRECTION[c.structure] ?? ''))} back={() => win.close('decidir')} onSave={async (kind, fields) => { await decide(kind, { ...fields, search: kind === 'revisar' ? null : deciding.trace }, c); if (kind === 'descartar' && deciding.subject && idea) ideas.remove(idea.id); }}/> }; }
      default: return { title: '', body: null };
    }
  };
  const taken: Rect[] = [], placed = win.windows.map(w => { const r = size.w ? fit(w.place ?? freePlace(w.id, taken, size.w, size.h), size.w, size.h) : null; if (r) taken.push(r); return { ...w, r }; });
  // El orden de apilado cambia al tocar una ventana; el lugar automático no: se guarda la primera vez que se dibuja.
  useEffect(() => { placed.forEach(w => { if (w.r && !w.place) win.place(w.id, w.r); }); });
  const isHeld = (id: string) => positions.list.some(x => x.id === id), showPosition = () => { if (positions.list[0]) positions.show(positions.list[0].id); ideas.show(null); };
  const stuck = !!paper && needsRecovery(paper);
  useEffect(() => { if (!stuck) setFixing(false); }, [stuck]);
  // Enviar prepara la orden con lo que está a la vista; recién la confirmación la manda.
  const send = async () => {
    if (!idea) return; const ok = await book.write('prepare', () => paperApi.prepare({ structure: active.structure, expiration: active.expiration, legs: idea.legs.map(toLeg), limitCredit: limit, exitOn: active.chosen ? active.exitOn! : undefined, thesisId: book.info?.continuity.thesisId ?? undefined }));
    if (!ok) { const e = find(active.expiration); if (e) chains.refresh(e); }
  };
  // Volver deja la orden como antes de enviarla: si no era una idea de acá (se preparó en otro lado), vuelve a serlo.
  const back = () => {
    if (!ticket) return; const t = ticket;
    book.write('discard', () => paperApi.discard(t.id)).then(ok => { if (ok && t.kind === 'open' && !front) ideas.add(toIdeaLegs(t.structure.legs, t.structure.expiration), 'la orden'); });
  };
  const badges = { jugadas: ideas.ideas.length };

  return <div className="tm">
    <TopBar state={state} book={book} price={price} change={change} bars={ui.view.bars} onBars={n => ui.setView({ bars: n, offset: 0, zoom: 1 })} full={full} onFull={() => { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen?.().catch(() => undefined); }} menu={menu} account={account}
      setup={<SetupMenu setups={ui.setups} now={ui.now} dirty={ui.dirty} onUse={ui.use} onRange={r => { ui.setRange(r); setPick(''); }} onSave={ui.save} onDelete={ui.drop}/>}/>
    <Tools tool={tool} onTool={setTool} any={ui.drawings.length > 0} onClear={() => { ui.setDrawings([]); setPicked(null); }} onUndo={ui.undo && (() => { ui.undo!(); setPicked(null); })}/>
    <main className="tm-stage">
      <Alerts list={alerts} onOpen={to => { if (to === 'arreglar') setFixing(true); else if (to === 'posicion') showPosition(); else win.open(to); }} onLateSeen={id => { book.write('late', () => paperApi.lateSeen(id)); }} onRetry={what => { if (what === 'mercado') book.loadState(); else { book.loadPaper(); book.loadInfo(); } }} onClose={() => { setNotice(''); book.setError(''); }} onResume={() => book.info?.continuity.last && resume(book.info.continuity.last)}>
        {request?.origin && onOpenChat && <div className="tm-alert info"><Button compact icon={<ArrowLeft size={16}/>} onClick={() => onOpenChat(request.origin!)}>Volver al chat{request.origin.title ? ` «${request.origin.title}»` : ''}</Button></div>}</Alerts>
      <LayerStrip defs={defs} layers={ui.layers} hidden={ui.hidden} onToggle={ui.toggleLayer} onHide={ui.hide} ideas={chips} onIdea={id => { if (id === 'orden') return; if (isHeld(id)) { positions.show(id); ideas.show(null); } else ideas.show(id === front?.id ? null : id); }} onDrop={ideas.remove}
        onEye={id => { if (positions.list.find(x => x.id === id)?.hidden) { positions.show(id); ideas.show(null); } else positions.hide(id); }}/>
      <div className="tm-plot" ref={area}>{model ? <><TerminalChart model={model} view={ui.view} tool={tool} sessions={sessions} onView={ui.setView} onToolDone={() => setTool('mano')} onDrawings={ui.setDrawings} onPick={setPicked} onCandle={t => { setPinned(t); win.open('rueda'); }} onPrice={(p, v) => setSpot({ at: p, price: v })} onGhost={ideas.show}
          onLeg={(i, v) => { if (!idea) return; const chain = chains.chains[idea.legs[i]?.expiration]; if (chain) setMoving(m => { const now = m ?? { legs: idea.legs, exitOn: idea.exitOn }, legs = moveLeg(now.legs, i, v, chain); return m && legs === now.legs ? m : { ...now, legs }; }); }}
          onExit={d => idea && setMoving(m => ({ legs: m?.legs ?? idea.legs, exitOn: d === active.planned && active.dte > (book.limits?.exitDte ?? 0) ? null : addDays(today, d) }))} onSettled={settle} onCancel={() => setMoving(null)}/>
          <ProfileFilter gex={model.on('gex')} oi={model.on('oi')} scope={ui.scope} range={ui.range} term={term} profile={profile} onScope={ui.setScope}/></>
        : <div className="tm-loading" role="status">{book.stateError ? '' : <><p>Leyendo el mercado. La primera vez del día tarda cerca de un minuto.</p><div className="skeleton"/></>}</div>}
        <div className="tm-wins">{placed.map((w, i) => { if (!w.r) return null; const c = content(w.id); return <FloatingWindow key={w.id} id={w.id} title={c.title} sub={c.sub} rect={w.r} others={placed.flatMap(o => o.id !== w.id && o.r ? [o.r] : [])} area={size} top={i === placed.length - 1} snug={w.id === 'plantillas' || w.id === 'volatilidad'} onPlace={r => win.place(w.id, r)} onFront={() => win.open(w.id)} onClose={() => win.close(w.id)}>{c.body}</FloatingWindow>; })}</div></div>
      {fixing && paper && <FixBox book={book} paper={paper} onClose={() => setFixing(false)}/>}
      <TradeBar book={book} feed={feed} active={active} spot={price ?? NaN} more={more} onStep={(i, d) => { const c = idea && chains.chains[idea.legs[i].expiration]; if (c) setLegs(stepLeg(idea!.legs, i, d, c)); }} onDrop={i => idea && setLegs(idea.legs.filter((_, j) => j !== i))} onHide={subject?.kind === 'posicion' ? () => positions.hide(subject.id) : undefined} onResult={() => win.open('resultado')} onClose={() => idea && ideas.remove(idea.id)}
        onPrice={v => setPrice(v == null ? null : { key: priceKey, credit: v })} onSend={send} onBack={back} onFix={() => setFixing(true)}/></main>
    <Dock analysisOnly={book.analysisOnly} open={win.windows.map(w => w.id)} onToggle={win.toggle} badges={badges}/>
    <ContextMenu anchor={spot?.at ?? null} items={priceItems()} label="En este precio" onClose={() => setSpot(null)}/></div>;
}
