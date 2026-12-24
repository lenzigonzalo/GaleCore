import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, Minimize2, RefreshCw } from 'lucide-react';
import { Button } from '../components/common/Button';
import { Segmented } from '../components/common/Segmented';
import { Status } from '../components/common/Status';
import { TradeBoard } from '../components/trade/TradeBoard';
import { PaperPanel, PaperPrepare } from '../components/trade/PaperPanel';
import { PracticeOpen, PracticePanel } from '../components/trade/PracticePanel';
import { clock, num, pct, tone, usd } from '../components/trade/format';
import { fetchTradeState, liveSource, Paper, paperApi, Practice, practiceApi, practiceSource, PracticeSummary, tradeError, TradeState } from '../api/trade';
import { useMarketStore } from '../store/useMarketStore';
import { setVisibleInterval } from '../utils/visibleInterval';
import './Trade.css';

type Mode = 'mercado' | 'practica' | 'paper';
const MODE_KEY = 'galecore:trade:mode', PRACTICE_KEY = 'galecore:trade:practice';
const read = (k: string) => { try { return sessionStorage.getItem(k); } catch { return null; } };
const keep = (k: string, v: string) => { try { sessionStorage.setItem(k, v); } catch { /* sin guardado */ } };
const PHASE: Record<string, string> = { abierto: 'Mercado abierto', antes: 'Antes de la apertura', 'después': 'Rueda terminada', cerrado: 'Mercado cerrado', desconocido: 'Horario sin confirmar' };

/** GaleCore Trade (WS-0157): mirar SPY, practicar a ciegas y operar en paper, en una sola pantalla. */
export function Trade({ subscribeSymbol, unsubscribeSymbol }: { subscribeSymbol: (s: string) => void; unsubscribeSymbol: (s: string) => void }) {
  const [mode, setMode] = useState<Mode>(() => (read(MODE_KEY) as Mode) || 'mercado');
  const [full, setFull] = useState(false);
  const [state, setState] = useState<TradeState | null>(null), [error, setError] = useState(''), [loading, setLoading] = useState(false);
  const [paper, setPaper] = useState<Paper | null>(null), [paperError, setPaperError] = useState('');
  const [practice, setPractice] = useState<Practice | null>(null), [past, setPast] = useState<TradeState | null>(null), [summary, setSummary] = useState<PracticeSummary | null>(null), [practiceError, setPracticeError] = useState('');
  const [busy, setBusy] = useState('');
  const live = useMarketStore(s => s.tickers.SPY?.price);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { keep(MODE_KEY, mode); }, [mode]);
  useEffect(() => { subscribeSymbol('SPY'); return () => unsubscribeSymbol('SPY'); }, [subscribeSymbol, unsubscribeSymbol]);
  useEffect(() => { if (!full) return; const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) setFull(false); }; document.addEventListener('keydown', key); return () => document.removeEventListener('keydown', key); }, [full]);

  const loadState = useCallback(() => { setLoading(true); fetchTradeState().then(s => { if (alive.current) { setState(s); setError(''); } }, e => { if (alive.current) setError(tradeError(e)); }).finally(() => { if (alive.current) setLoading(false); }); }, []);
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
  useEffect(() => { if (mode !== 'mercado') return; loadState(); return setVisibleInterval(loadState, 120_000); }, [mode, loadState]);
  // El aviso de orden preparada tiene que verse desde cualquier modo.
  useEffect(() => { loadPaper(); return setVisibleInterval(loadPaper, mode === 'paper' ? 10_000 : 30_000); }, [mode, loadPaper]);

  const enter = useCallback(async (p: Practice) => { setPractice(p); keep(PRACTICE_KEY, p.id); const s = await practiceApi.state(p.id); if (alive.current) setPast(s); }, []);
  useEffect(() => {
    if (mode !== 'practica' || practice) return;
    practiceApi.summary().then(setSummary, e => setPracticeError(tradeError(e)));
    const id = read(PRACTICE_KEY);
    if (id) practiceApi.get(id).then(enter).catch(() => undefined);
  }, [mode, practice, enter]);
  const act = async (name: string, f: () => Promise<Practice>) => { setBusy(name); setPracticeError(''); try { await enter(await f()); } catch (e) { setPracticeError(tradeError(e)); } finally { if (alive.current) setBusy(''); } };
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

  const source = useMemo(() => practice ? practiceSource(practice.id) : liveSource, [practice?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = mode === 'practica' ? past : state;
  const price = mode !== 'practica' && live && state?.marketPhase === 'abierto' ? live : shown?.spot;
  const prev = shown ? shown.prices[shown.prices.length - 2]?.c : null;
  const change = price && prev ? (price / prev - 1) * 100 : null;
  const late = state?.marketPhase === 'abierto' ? state.health.find(h => h.state === 'delayed') : undefined;
  const broker = paper?.brokers.find(b => b.id === paper.book.broker);
  const blind = !!paper && !broker?.ready && !!(paper.book.open || paper.book.pending);
  const worst = state?.health.some(h => h.state === 'missing') ? 'error' : state?.health.some(h => h.state === 'stale') || late ? 'warning' : 'ok';

  return <div className={'tr-page' + (full ? ' full' : '')}>
    <header className="tr-head"><h1>GaleCore Trade</h1>
      <Segmented label="Modo" value={mode} options={[{ value: 'mercado', label: 'Mercado' }, { value: 'practica', label: 'Práctica' }, { value: 'paper', label: 'Paper' }]} onChange={setMode}/>
      {shown && <span className="tr-spot">SPY <b>{num(price)}</b> <span className={tone(change)}>{pct(change)}</span></span>}
      {mode === 'practica' ? practice && <Status tone="info">Cierre histórico</Status> : state && <><Status tone={state.marketPhase === 'abierto' ? 'ok' : 'off'}>{PHASE[state.marketPhase] ?? state.marketPhase}</Status><Status tone={worst}>{worst === 'ok' ? `Datos de las ${clock(state.generatedAt)} ARG` : worst === 'error' ? 'Falta una fuente' : late ? `${late.name} con demora` : 'Hay datos vencidos'}</Status></>}
      <span className="tr-head-end">{paper?.book.ticket && mode !== 'paper' && <Button compact variant="primary" onClick={() => setMode('paper')}>Orden por confirmar</Button>}
        {paper?.book.pending && mode !== 'paper' && <Button compact onClick={() => setMode('paper')}>Orden en curso</Button>}
      {paper?.book.open && mode !== 'paper' && <Button compact onClick={() => setMode('paper')}>Posición {usd(paper.book.open.position.unrealizedPnl, 0, true)}</Button>}
        {mode === 'mercado' && <Button compact variant="ghost" aria-label="Actualizar" title="Actualizar" pending={loading && !!state} icon={<RefreshCw size={16}/>} onClick={loadState}/>}
        <Button compact variant="ghost" aria-label={full ? 'Salir de pantalla completa' : 'Pantalla completa'} title={full ? 'Salir de pantalla completa (Escape)' : 'Pantalla completa'} icon={full ? <Minimize2 size={16}/> : <Maximize2 size={16}/>} onClick={() => setFull(!full)}/></span></header>
    {mode !== 'paper' && blind && <p className="tr-blind" role="alert"><b>{broker?.name ?? 'El destino'} no está conectado y {paper!.book.open ? 'hay una posición abierta' : 'hay una orden enviada'}.</b> Sin conciliación ni cierre desde GaleCore. {broker?.detail}</p>}
    <div className="tr-body">
      {mode === 'mercado' && <>{error && <p className="tr-note warn" role="alert">{error} <Button compact onClick={loadState}>Reintentar</Button></p>}
        {state ? <TradeBoard state={state} source={liveSource} livePrice={live || null} action={(view, body) => <PaperPrepare blocked={syncError || paper?.readOnly || paper?.entryBlocked || (paper?.capabilities?.open.can === false ? paper.capabilities.open.why || 'Apertura bloqueada' : !paper ? 'Esperando el libro de Paper' : '')} view={view} body={body} busy={busy} phase={state.marketPhase} error={paperError}
          onPrepare={async (s, i) => { if (await trade('prepare', () => paperApi.prepare({ structure: view.structure, expiration: view.expiration, legs: body.legs!, summary: s, invalidIf: i }))) setMode('paper'); }}/>}/> : !error && <Loading/>}</>}
      {mode === 'practica' && (practice && past ? <TradeBoard state={past} source={source} livePrice={null} side={<PracticePanel practice={practice} busy={busy} error={practiceError} onPass={n => act('pass', () => practiceApi.pass(practice.id, n))} onAdvance={d => act('advance' + d, () => practiceApi.advance(practice.id, d))} onClose={n => act('close', () => practiceApi.close(practice.id, n))} onReveal={() => act('reveal', () => practiceApi.reveal(practice.id))} onNew={() => act('new', practiceApi.start)}/>}
          action={(view, body) => <PracticeOpen view={view} body={body} practice={practice} busy={busy} onOpen={b => act('open', () => practiceApi.open(practice.id, b))}/>}/>
        : practice || busy ? <Loading/> : <div className="tr-start"><h2>Practicar con una rueda real</h2><p>Se sortea un cierre histórico de SPY. Ves el mismo tablero con lo que se sabía ese día, decidís, avanzás rueda por rueda y al final se revela qué fecha era.</p>
          {practiceError && <p className="tr-note warn" role="alert">{practiceError}</p>}
          {summary && !summary.available ? <p className="tr-note warn">{summary.reason}</p> : <Button variant="primary" disabled={!summary} onClick={() => act('new', practiceApi.start)}>Empezar</Button>}
          {summary?.available && <p className="tr-muted">{summary.days} ruedas guardadas en esta PC.</p>}
          {summary && summary.recent.length > 0 && <table className="ui-table compact"><thead><tr><th>Práctica</th><th className="num">Ruedas</th><th className="num">Resultado</th><th/></tr></thead><tbody>{summary.recent.map((r, i) => <tr key={r.id}><td>{r.revealed ? r.startDate : `Sin revelar ${i + 1}`}</td><td className="num">{r.day}</td><td className={'num' + tone(r.result)}>{r.result == null ? 'No operó' : usd(r.result, 0, true)}</td><td><Button compact variant="ghost" onClick={() => act('open-saved', () => practiceApi.get(r.id))}>Abrir</Button></td></tr>)}</tbody></table>}</div>)}
      {mode === 'paper' && (paper ? <PaperPanel paper={paper} synced={synced} syncError={syncError} refresh={loadPaper}
        repair={action => trade(action.kind, () => paperApi.repair(action))} spot={live || state?.spot || null} busy={busy} error={paperError} onSwitch={on => trade('switch', () => paperApi.switch(on))} onBroker={id => trade('switch', () => paperApi.switch(paper.book.enabled, id))} onRun={() => trade('run', paperApi.run)} onConfirm={id => trade('confirm', () => paperApi.confirm(id))} onDiscard={() => trade('discard', paperApi.discard)} onClose={() => trade('close', paperApi.close)} onLesson={(id, t) => trade('lesson', () => paperApi.lesson(id, t))}/>
        : syncError ? <p className="tr-note warn" role="alert">{syncError} <Button compact onClick={loadPaper}>Reintentar</Button></p> : <Loading/>)}
    </div>
  </div>;
}

function Loading() {
  return <div className="tr-loading" role="status"><p>Armando el tablero. La primera vez del día tarda cerca de un minuto.</p><div className="skeleton" style={{ height: 380 }}/><div className="skeleton" style={{ height: 240 }}/></div>;
}
