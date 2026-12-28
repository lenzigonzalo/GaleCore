import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Maximize2, Minimize2 } from 'lucide-react';
import { Button } from '../components/common/Button';
import { Segmented } from '../components/common/Segmented';
import { Status } from '../components/common/Status';
import { Desk, Fig, invalidText, ReviewForm } from '../components/trade/Desk';
import { positionFocus, ticketFocus } from '../components/trade/DeskPaper';
import { DeskLive } from '../components/trade/Desk';
import { CapitalPage, CapitalStrip, useRequestId } from '../components/trade/DeskCapital';
import { DIRECTION, DraftForm, goalText } from '../components/trade/DeskDecide';
import { MethodPage } from '../components/trade/DeskMethod';
import { DayMark, operationMarks, waitMarks } from '../components/trade/layers';
import { ChatRef, useOfferRefs, visto } from '../components/lab/chatRefs';
import { Decision, deskApi, DeskInfo, Layers } from '../api/desk';
import { TradeBoard } from '../components/trade/TradeBoard';
import { originConflict, PaperPanel } from '../components/trade/PaperPanel';
import { Recovery } from '../components/trade/PaperRecovery';
import { PracticeBar, practiceFocus, PracticeLog } from '../components/trade/PracticePanel';
import { clock, day, num, pct, tone, usd } from '../components/trade/format';
import { fetchInstrumentExposure, InstrumentExposure } from '../api/instrumentLinks';
import { AskChat, ChatOrigin, PROJECT, TRADE_SYMBOL } from '../api/hilo';
import { fetchTradeState, liveSource, Paper, paperApi, Practice, practiceApi, practiceSource, PracticeSummary, StructureBody, StructureView, tradeError, TradeState } from '../api/trade';
import { useMarketStore } from '../store/useMarketStore';
import { setVisibleInterval } from '../utils/visibleInterval';
import './Trade.css';

/** Una rueda pedida desde otra sección y, si vino del chat, a cuál volver. */
export interface TradeRequest { sequence: number; date?: string; origin?: ChatOrigin }
type Mode = 'practica' | 'paper';
/** Los límites de PaperLimits, sólo para dibujar la mesa si el libro no responde; sin libro no se prepara nada. */
const PILOT: Paper['limits'] = { maxLossUsd: 500, maxOpen: 1, entriesPerDay: 1, monthlyLossUsd: 1000, exitDte: 21, takeProfitPct: 50, stopLossPct: 100, debitStopPct: 50 };
/** El día de Nueva York: los días hasta cada rueda se cuentan desde ahí. */
const nyDay = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
type Place = 'mesa' | 'datos' | 'libro' | 'capital' | 'metodo';
const MODE_KEY = 'galecore:trade:mode', PRACTICE_KEY = 'galecore:trade:practice';
const read = (k: string) => { try { return sessionStorage.getItem(k); } catch { return null; } };
const keep = (k: string, v: string) => { try { sessionStorage.setItem(k, v); } catch { /* sin guardado */ } };

/** Las medidas de volatilidad de la cabecera, con su percentil anual cuando existe. */
function Vols({ state }: { state: TradeState }) {
  const m = (id: string) => state.metrics.find(x => x.id === id), iv30 = state.volatility?.iv30?.value;
  const rows: [string, number | null | undefined, number | null | undefined, boolean][] = [['VIX', m('vol.vix')?.value, m('vol.vix')?.percentile, false], ['IV 30d', iv30, null, false], ['RV 21r', m('vol.rv21')?.value, m('vol.rv21')?.percentile, false], ['VIX − RV', m('vol.prima')?.value, m('vol.prima')?.percentile, true], ['VIX/VIX3M', m('vol.larga')?.value, m('vol.larga')?.percentile, false]];
  return <div className="dk-vols">{rows.filter(r => r[1] != null).map(([label, value, p, sign]) => <Fig key={label} label={label} value={num(value, 2, sign)} cls={p != null && (p <= 10 || p >= 90) ? 'tail' : ''} sub={p == null ? undefined : `p${num(p, 0)}`}/>)}</div>;
}

/** GaleCore Trade (WS-0157): una mesa para armar, practicar y operar en paper. Los datos completos y el libro se abren aparte. */
export function Trade({ subscribeSymbol, unsubscribeSymbol, onAskChat, request, onOpenChat }: { onAskChat?: AskChat; request?: TradeRequest; /** Volver a un chat del Lab. */ onOpenChat?: (o: ChatOrigin) => void; subscribeSymbol: (s: string) => void; unsubscribeSymbol: (s: string) => void }) {
  const [mode, setMode] = useState<Mode>(() => read(MODE_KEY) === 'practica' ? 'practica' : 'paper');
  const [place, setPlace] = useState<Place>('mesa');
  const [full, setFull] = useState(false);
  const [state, setState] = useState<TradeState | null>(null), [error, setError] = useState('');
  // Lo que se abre desde el chat o el calendario es la mesa en vivo, en esa rueda.
  const attended = useRef(0);
  useEffect(() => { if (request) { setMode('paper'); setPlace('mesa'); } }, [request?.sequence]); // eslint-disable-line react-hooks/exhaustive-deps
  const [real, setReal] = useState<InstrumentExposure | null | undefined>(undefined);
  useEffect(() => { let current = true; fetchInstrumentExposure(TRADE_SYMBOL).then(r => { if (current) setReal(r); }, () => { if (current) setReal(null); }); return () => { current = false; }; }, []);
  const [paper, setPaper] = useState<Paper | null>(null), [paperError, setPaperError] = useState('');
  const [practice, setPractice] = useState<Practice | null>(null), [past, setPast] = useState<TradeState | null>(null), [summary, setSummary] = useState<PracticeSummary | null>(null), [practiceError, setPracticeError] = useState('');
  const [busy, setBusy] = useState('');
  const live = useMarketStore(s => s.tickers.SPY?.price);
  const alive = useRef(true), layersDay = useRef('');
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { keep(MODE_KEY, mode); }, [mode]);
  useEffect(() => { subscribeSymbol('SPY'); return () => unsubscribeSymbol('SPY'); }, [subscribeSymbol, unsubscribeSymbol]);
  useEffect(() => { if (!full) return; const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) setFull(false); }; document.addEventListener('keydown', key); return () => document.removeEventListener('keydown', key); }, [full]);

  const loadState = useCallback(() => { fetchTradeState().then(s => { if (alive.current) { setState(s); setError(''); } }, e => { if (alive.current) setError(tradeError(e)); }); }, []);
  const [syncError, setSyncError] = useState('');
  const [synced, setSynced] = useState('');
  const revision = useRef(0), writing = useRef(false);
  const accept = useCallback((p: Paper) => {
    setPaper(p); setSynced(new Date().toISOString()); setSyncError('');
  }, []);
  const loadPaper = useCallback(() => {
    if (writing.current) return;
    const n = ++revision.current;
    paperApi.get().then(p => {
      if (alive.current && n === revision.current) accept(p);
    }, e => { if (alive.current && n === revision.current) setSyncError(tradeError(e)); });
  }, [accept]);
  useEffect(() => { if (mode !== 'paper') return; loadState(); return setVisibleInterval(loadState, 120_000); }, [mode, loadState]);
  // El aviso de orden preparada tiene que verse también desde la práctica.
  useEffect(() => { loadPaper(); return setVisibleInterval(loadPaper, mode === 'paper' ? 10_000 : 30_000); }, [mode, loadPaper]);

  // Capital, decisiones y capas: se leen al entrar y cuando cambia el libro, no en cada sondeo.
  const [info, setInfo] = useState<DeskInfo | null>(null), [infoError, setInfoError] = useState(''), [layers, setLayers] = useState<Layers | null>(null), [layersError, setLayersError] = useState(''), [history, setHistory] = useState<Decision[]>([]), [waits, setWaits] = useState<DayMark[] | null>([]), [resume, setResume] = useState<{ sequence: number; decision: Decision } | null>(null);
  const loadInfo = useCallback(() => { deskApi.get().then(i => { if (alive.current) { setInfo(i); setInfoError(''); } }, e => { if (alive.current) setInfoError(tradeError(e)); }); }, []);
  const loadWaits = useCallback(() => { deskApi.history().then(h => { if (alive.current) { setWaits(waitMarks(h.decisions)); setHistory(h.decisions); } }, () => { if (alive.current) setWaits(null); }); }, []);
  const ledger = paper ? JSON.stringify([paper.book.broker, paper.book.open?.position.positionId, paper.book.open?.position.lastValuedAt, paper.book.pending?.ref, paper.book.pending?.state, paper.book.blocked?.at, paper.account?.state, paper.book.closed.map(c => c.position.realizedPnl)]) : '', ready = !!state;
  useEffect(() => { if (mode === 'paper' && ledger && ready) loadInfo(); }, [mode, ledger, ready, loadInfo]);
  useEffect(() => { if (mode !== 'paper' || !ready || layersDay.current === nyDay()) return; const today = nyDay(); deskApi.layers().then(l => { if (alive.current) { layersDay.current = today; setLayers(l); setLayersError(''); } }, e => { if (alive.current) setLayersError(tradeError(e)); }); loadWaits(); }, [mode, ready, state?.generatedAt, loadWaits]); // eslint-disable-line react-hooks/exhaustive-deps
  // El borrador se retoma una vez: al volver de otra vista queda lo que el trader dejó.
  useEffect(() => { if (mode !== 'paper' || place !== 'mesa') setResume(null); }, [mode, place]);
  const own = info && !info.capital.mandate.example ? info.capital.mandate.riskPerTradeUsd : null, limits = { ...(paper?.limits ?? PILOT), maxLossUsd: Math.min((paper?.limits ?? PILOT).maxLossUsd, own ?? Infinity) };

  // La sesión ya cambió en el servidor: si después falla la lectura del mercado no queda a la vista la rueda anterior.
  const entry = useRef(0);
  const enter = useCallback(async (p: Practice, n = ++entry.current) => {
    if (!alive.current || n !== entry.current) return;
    try { const s = await practiceApi.state(p.id); if (!alive.current || n !== entry.current) return; setPractice(p); setPast(s); keep(PRACTICE_KEY, p.id); }
    catch (e) { if (alive.current && n === entry.current) { setPractice(p); setPast(null); keep(PRACTICE_KEY, p.id); } throw e; }
  }, []);
  useEffect(() => {
    if (mode !== 'practica' || practice) return;
    practiceApi.summary().then(s => { if (alive.current) setSummary(s); }, e => { if (alive.current) setPracticeError(tradeError(e)); });
    const id = read(PRACTICE_KEY);
    if (id) { const n = ++entry.current; practiceApi.get(id).then(p => enter(p, n)).catch(() => undefined); }
  }, [mode, practice, enter]);
  const act = async (name: string, f: () => Promise<Practice>) => { if (busy) return false; setBusy(name); setPracticeError(''); const n = ++entry.current; try { await enter(await f(), n); return true; } catch (e) { if (alive.current) setPracticeError(tradeError(e)); return false; } finally { if (alive.current) setBusy(''); } };
  const trade = async (name: string, f: () => Promise<Paper>) => {
    if (writing.current || !paper || paper.readOnly || syncError) return false;
    writing.current = true; ++revision.current; setBusy(name); setPaperError('');
    try {
      const next = await f();
      if (alive.current) accept(next);
      return true;
    } catch (e) {
      if (alive.current) {
        setPaperError(tradeError(e));
        setSyncError('Actualizando el libro después del error.');
        writing.current = false;
        loadPaper();
      }
      return false;
    } finally { writing.current = false; if (alive.current) setBusy(''); }
  };

  // Escape vuelve a la mesa, salvo mientras se escribe.
  useEffect(() => {
    if (place === 'mesa') return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !(e.target as HTMLElement).closest?.('input,select,textarea,[role=dialog]')) { e.preventDefault(); setPlace('mesa'); } };
    document.addEventListener('keydown', key); return () => document.removeEventListener('keydown', key);
  }, [place]);

  const source = useMemo(() => practice ? practiceSource(practice.id) : liveSource, [practice?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const training = mode === 'practica', shown = training ? past : state;
  const price = !training && live && state?.marketPhase === 'abierto' ? live : shown?.spot;
  const prev = shown ? shown.prices[shown.prices.length - 2]?.c : null, last = shown?.prices[shown.prices.length - 1]?.t;
  const change = price && prev ? (price / prev - 1) * 100 : null;
  const late = state?.marketPhase === 'abierto' ? state.health.find(h => h.state === 'delayed') : undefined;
  const lost = state?.health.find(h => h.state === 'missing') ?? state?.health.find(h => h.state === 'stale') ?? late;
  const broker = paper?.brokers.find(b => b.id === paper.book.broker), name = paper?.book.broker === 'simulado' ? 'Simulación local' : broker?.name ?? 'IBKR Paper';
  const blind = !!paper && !broker?.ready && !!(paper.book.open || paper.book.pending);
  const frozen = !paper ? 'Esperando el libro de Paper.' : syncError || paper.readOnly || originConflict(paper) || '';
  const repair = (action: Parameters<typeof paperApi.repair>[0]) => trade(action.kind, () => paperApi.repair(action));

  const blocked = frozen || paper?.entryBlocked || (paper?.capabilities?.open.can === false ? paper.capabilities.open.why || 'Apertura bloqueada.' : '') || (state?.marketPhase !== 'abierto' ? 'Mercado cerrado.' : '');
  const { ticket, open } = paper?.book ?? { ticket: null, open: null };
  const focus = training ? practice?.position && paper && past ? practiceFocus(practice.position, practice.revealed, paper.limits, past.spot, busy, n => act('close', () => practiceApi.close(practice.id, n))) : null
    : !paper || !price ? null : ticket ? ticketFocus(ticket, paper, frozen, busy, () => trade('confirm', () => paperApi.confirm(ticket.id)), () => trade('discard', () => paperApi.discard(ticket.id)))
      : open ? positionFocus(open, paper, price, frozen, busy, () => trade('close', () => paperApi.close(open.position.positionId))) : null;
  const legs = (b: StructureBody) => b.legs ?? [];
  const exitDate = (days: number) => new Date(Date.parse(nyDay()) + days * 86_400_000).toISOString().slice(0, 10);
  const alternatives = (rows: Parameters<DeskLive['decide']>[2]['rows'], view: StructureView | null, expiration: string) => {
    const of = (v: StructureView, chosen: boolean) => ({ structure: v.structure, expiration, quantity: 1, legs: v.legs.map(({ side, type, strike, bid, ask, delta }) => ({ side, type, strike, bid, ask, delta })), credit: v.credit, maxLossUsd: v.maxLoss, costsUsd: v.costs, chosen });
    return [...(view ? [of(view, true)] : []), ...rows.filter(r => r.view.structure !== view?.structure).map(r => of(r.view, false))].slice(0, 8);
  };
  const ids = useRequestId();
  const decide: DeskLive['decide'] = async (kind, fields, c) => {
    const next = await deskApi.decide({ requestId: ids.of([kind, fields, c.structure, c.expiration, c.view?.legs.map(l => l.strike)]), kind, direction: DIRECTION[c.structure] ?? '', ...fields, origin: request?.origin ?? null, alternatives: alternatives(c.rows, c.view, c.expiration), dataAt: c.dataAt });
    ids.done(); if (alive.current) { setInfo(next); loadWaits(); } return next;
  };
  const operations = useMemo(() => operationMarks(paper), [ledger]); // eslint-disable-line react-hooks/exhaustive-deps
  const ask = onAskChat && ((text: string, refs?: ChatRef[]) => onAskChat(PROJECT.spy, text, refs));
  useOfferRefs('trade', state && price && !training ? [{ id: 'grafico:SPY', kind: 'gráfico', label: 'SPY en Trade', summary: `SPY ${num(state.spot)}, sesión ${state.session ?? 'sin fecha'}, mercado ${state.marketPhase}. ${state.situations.slice(0, 3).map(s => s.title).join('; ')}`, tools: ['galecore get trade.spy_state', 'galecore get trade.layers'], at: visto(new Date(state.generatedAt)) }] : [], mode === 'paper');
  const review: React.ComponentProps<typeof Desk>['review'] = (view, body, back, x) => training
    ? <ReviewForm view={view} spot={past?.spot ?? 0} busy={!!busy} pending={busy === 'open'} blocked={practice?.revealed ? 'Esta práctica ya terminó.' : ''} action="Abrir en práctica" back={back} onSubmit={note => act('open', () => practiceApi.open(practice!.id, { ...body, note }))}/>
    : <DraftForm alive={x.draft ? null : info?.theses?.find(t => t.direction === (DIRECTION[view.structure] ?? ''))} key={x.draft?.id ?? 'nuevo'} view={view} blocked={blocked} pending={busy === 'prepare'} back={back} initial={x.draft} exitOn={exitDate(x.exitDays ?? view.dte)} goal={x.exits ? goalText(view.credit, x.exits.tp, x.exits.tpNet) : ''} invalid={invalidText(view, state?.spot ?? 0)} events={(state?.events ?? []).filter(e => e.date && e.days >= 0 && e.days <= view.dte && e.kind !== 'vencimiento' && e.kind !== 'feriado').map(e => ({ name: e.name, date: e.date! }))}
      onSave={(kind, fields) => decide(kind, fields, { structure: view.structure, view, rows: x.rows, expiration: view.expiration, dataAt: x.dataAt })}
      onPrepare={(s, i) => trade('prepare', () => paperApi.prepare({ structure: view.structure, expiration: view.expiration, legs: legs(body), summary: s.trim(), invalidIf: i.trim(), thesisId: info?.continuity.thesisId ?? undefined }))}/>;

  const steps = practice?.steps ?? [];
  const problem = training ? practiceError : place === 'libro' ? '' : paperError;
  const go = (m: Mode) => { setMode(m); setPlace('mesa'); };
  return <div className={'tr-page' + (full ? ' full' : '')}>
    <header className="dk-head"><h1 className="dk-spot"><b>SPY</b>{shown && <><strong>{num(price)}</strong><span className={tone(change).trim()}>{pct(change)}</span><small>{training ? 'cierre' : state!.marketPhase === 'abierto' ? `${clock(state!.generatedAt)} ARG` : `cierre ${day(last)}`}</small></>}</h1>
      {shown && <Vols state={shown}/>}
      <span className="dk-head-end">{!training && lost && <button type="button" className="ui-btn ghost compact" onClick={() => setPlace('datos')}><Status tone={lost.state === 'missing' ? 'error' : 'warning'}>{lost.name}</Status></button>}
        {training && ticket && <Button compact variant="primary" onClick={() => go('paper')}>Orden por confirmar</Button>}{training && open && !ticket && <Button compact onClick={() => go('paper')}>Posición {usd(open.position.unrealizedPnl, 0, true)}</Button>}
        {!training && <Status tone={!paper || syncError ? 'warning' : broker?.ready ? 'ok' : 'error'}>{!paper ? syncError ? 'Sin conexión' : 'Conectando' : syncError ? 'Sin actualizar' : paper.book.broker === 'simulado' ? name : `${name} ${broker?.ready ? 'conectado' : 'sin conexión'}`}</Status>}
        <Button compact variant="ghost" aria-pressed={place === 'datos'} disabled={!shown} onClick={() => setPlace(place === 'datos' ? 'mesa' : 'datos')}>Más datos</Button>
        {!training && <Button compact variant="ghost" aria-pressed={place === 'libro'} disabled={!paper} onClick={() => setPlace(place === 'libro' ? 'mesa' : 'libro')}>Libro</Button>}
        <Segmented label="Modo" value={mode} options={[{ value: 'practica', label: 'Práctica' }, { value: 'paper', label: 'Paper' }]} onChange={go}/>
        <Button compact variant="ghost" aria-label={full ? 'Salir de pantalla completa' : 'Pantalla completa'} title={full ? 'Salir de pantalla completa (Escape)' : 'Pantalla completa'} icon={full ? <Minimize2 size={16}/> : <Maximize2 size={16}/>} onClick={() => setFull(!full)}/></span></header>
    {blind && <p className="tr-blind" role="alert"><b>{name} no está conectado y {paper!.book.open ? 'hay una posición abierta' : 'hay una orden enviada'}.</b> Sin conciliación ni cierre desde GaleCore. {broker?.detail}</p>}
    {!training && paper && !syncError && (paper.readOnly || originConflict(paper)) && <p className="tr-blind" role="alert">Sólo lectura. {paper.readOnly || originConflict(paper)}</p>}
    {problem && <div className="dk-problem" role="alert"><span>{problem}</span><Button compact variant="ghost" onClick={() => training ? setPracticeError('') : setPaperError('')}>Cerrar</Button></div>}
    {request?.origin && onOpenChat && <div className="dk-back"><Button compact icon={<ArrowLeft size={16}/>} onClick={() => onOpenChat(request.origin!)}>Volver al chat{request.origin.title ? ` «${request.origin.title}»` : ''}</Button></div>}
    {!training && <CapitalStrip real={real} info={info} error={infoError || (paper ? '' : syncError)} onRetry={paper ? loadInfo : loadPaper} onOpen={() => setPlace(place === 'capital' ? 'mesa' : 'capital')} onMethod={() => setPlace(place === 'metodo' ? 'mesa' : 'metodo')} onResume={info?.continuity.last ? () => { setPlace('mesa'); setResume({ sequence: (resume?.sequence ?? 0) + 1, decision: info.continuity.last! }); } : undefined}/>}
    {place !== 'mesa' && <div className="dk-back"><Button compact icon={<ArrowLeft size={16}/>} onClick={() => setPlace('mesa')}>Volver a la mesa</Button></div>}
    <div className="tr-body">
      {place === 'libro' && !training && paper ? <PaperPanel paper={paper} synced={synced} syncError={syncError} refresh={loadPaper} repair={repair} spot={live || state?.spot || null} busy={busy} error={paperError} onSwitch={on => trade('switch', () => paperApi.switch(on))} onBroker={id => trade('switch', () => paperApi.switch(paper.book.enabled, id))} onRun={() => trade('run', paperApi.run)} onConfirm={id => trade('confirm', () => paperApi.confirm(id))} onDiscard={id => trade('discard', () => paperApi.discard(id))} onClose={id => trade('close', () => paperApi.close(id))} onLesson={(id, t) => trade('lesson', () => paperApi.lesson(id, t))}/>
        : place === 'datos' && shown ? <TradeBoard key={mode} state={shown} source={training ? source : liveSource} livePrice={training ? null : live || null} action={() => null}/>
          : place === 'capital' && info && paper ? <CapitalPage real={real} info={info} limits={paper.limits} onChange={setInfo}/> : place === 'metodo' ? <MethodPage/> : null}
      {/* La mesa sigue armada mientras se miran los datos o el libro: volver no borra strikes ni lo escrito. */}
      <div className="dk-place" hidden={place !== 'mesa'}>{training && !practice ? <PracticeStart summary={summary} busy={busy} onNew={() => act('new', practiceApi.start)} onOpen={id => act('open-saved', () => practiceApi.get(id))}/>
            : training && practice && !past && !busy ? <p className="dk-warn" role="alert">No se pudo leer esta rueda. <Button compact onClick={() => act('open-saved', () => practiceApi.get(practice.id))}>Reintentar</Button></p>
            : !shown || !price || (!paper && (training || !syncError)) ? error || (!paper && syncError) ? <p className="dk-warn" role="alert">{error || syncError} <Button compact onClick={() => { loadState(); loadPaper(); }}>Reintentar</Button></p> : <Loading/>
              : <Desk key={training ? practice!.id : 'paper'} state={shown} source={training ? source : liveSource} price={price} limits={training ? paper!.limits : limits} focus={focus} blocked={training ? '' : blocked} review={review}
                desk={training ? undefined : { layers, layersError, operations, waits, decisions: history, resume, canDecide: !!info, decide, ask, theses: info?.theses, onOrigin: onOpenChat, goTo: request?.date ? { seen: attended, date: request.date, sequence: request.sequence } : undefined }}
                plan={training ? { day: practice!.day, sessions: practice!.sessions ?? [], heldDays: practice!.position?.exitDays ?? null, busy, passed: steps.length > 0 && steps[steps.length - 1].action === 'no opera', onPass: practice!.revealed ? undefined : (n, dte, exitDays) => act('pass', () => practiceApi.pass(practice!.id, n, dte, exitDays)) } : undefined}
                top={training ? <PracticeBar practice={practice!} busy={busy} onAdvance={d => act('advance' + d, () => practiceApi.advance(practice!.id, d))} onReveal={() => act('reveal', () => practiceApi.reveal(practice!.id))} onNew={() => act('new', practiceApi.start)}/>
                  : <>{error && <p className="dk-warn" role="alert">{error} <Button compact onClick={loadState}>Reintentar</Button></p>}{paper ? <div className="dk-attention"><Recovery paper={paper} repair={repair} error={paperError} disabled={!!frozen} busy={busy}/></div> : <p className="dk-warn" role="alert">Sin el libro de Paper: se puede estudiar, no preparar órdenes. {syncError} <Button compact onClick={loadPaper}>Reintentar</Button></p>}</>}
                bottom={training ? <PracticeLog practice={practice!} busy={busy} onNew={() => act('new', practiceApi.start)} onList={() => { entry.current++; keep(PRACTICE_KEY, ''); setPractice(null); setPast(null); }}/> : null}/>}</div>
    </div>
  </div>;
}

function PracticeStart({ summary, busy, onNew, onOpen }: { summary: PracticeSummary | null; busy: string; onNew: () => void; onOpen: (id: string) => void }) {
  return <div className="tr-start"><h2>Práctica</h2>
    {summary && !summary.available ? <p className="tr-note warn">{summary.reason}</p> : <Button variant="primary" pending={busy === 'new'} disabled={!summary || !!busy} onClick={onNew}>Sortear una rueda</Button>}
    {summary && summary.recent.length > 0 && <table className="ui-table compact"><thead><tr><th>Anteriores</th><th className="num">Ruedas</th><th className="num">Resultado</th><th/></tr></thead><tbody>{summary.recent.map((r, i) => <tr key={r.id}><td>{r.revealed ? day(r.startDate, true) : `Sin revelar ${i + 1}`}</td><td className="num">{r.day}</td><td className={'num' + tone(r.result)}>{r.result == null ? 'No operó' : usd(r.result, 0, true)}</td><td><Button compact variant="ghost" disabled={!!busy} onClick={() => onOpen(r.id)}>Abrir</Button></td></tr>)}</tbody></table>}</div>;
}

function Loading() {
  return <div className="tr-loading" role="status"><p>Leyendo el mercado. La primera vez del día tarda cerca de un minuto.</p><div className="skeleton" style={{ height: 380 }}/></div>;
}
