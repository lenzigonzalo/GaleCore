import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Decision, deskApi, DeskInfo, Layers } from '../../api/desk';
import { fetchInstrumentExposure, InstrumentExposure } from '../../api/instrumentLinks';
import { TRADE_SYMBOL } from '../../api/hilo';
import { fetchTradeState, Paper, paperApi, PaperRepair, tradeError, TradeState } from '../../api/trade';
import { useMarketStore } from '../../store/useMarketStore';
import { setVisibleInterval } from '../../utils/visibleInterval';
import { useStress } from '../trade/DeskMeasures';
import { DayMark, operationMarks, waitMarks } from '../trade/layers';
import { originConflict } from '../trade/PaperPanel';
import { nyDay } from './dates';
import { priceNow } from './price';

/** Los últimos límites que informó la API: alcanzan para mirar si el libro no responde. Sin libro no se prepara nada. */
const LIMITS_KEY = 'galecore:trade:limits';
const lastLimits = (): Paper['limits'] | null => { try { return JSON.parse(localStorage.getItem(LIMITS_KEY) || 'null'); } catch { return null; } };
/** Cuándo cambió algo del libro que obliga a releer el capital. */
const ledgerOf = (p: Paper | null) => !p ? '' : JSON.stringify([p.book.broker, p.book.open?.position.positionId, p.book.open?.position.lastValuedAt, p.book.pending?.ref, p.book.pending?.state, p.book.blocked?.at, p.account?.state, p.book.open?.costs?.final, p.book.closed.map(c => c.position.realizedPnl)]);
/** Con la cuenta de otra persona no se muestra su libro, aunque llegue. */
const withoutTheirs = (p: Paper): Paper => p.access?.mine === false ? { ...p, book: { ...p.book, open: null, pending: null, ticket: null, blocked: null, lastUnfilled: null, closed: [] } } : p;
const SENT_WATCH = 5 * 60_000;

/** El mercado, el libro de Paper y el capital, con sus relecturas. Todo lo que escribe pasa por `write`. */
export function useBook(/** Con la práctica a la vista el mercado en vivo no se relee; el libro sí. */ watching = true) {
  const [state, setState] = useState<TradeState | null>(null), [stateError, setStateError] = useState('');
  const [analysisOnly, setAnalysisOnly] = useState(false);
  const [paper, setPaper] = useState<Paper | null>(null), [error, setError] = useState(''), [syncError, setSyncError] = useState(''), [synced, setSynced] = useState(''), [busy, setBusy] = useState('');
  const [info, setInfo] = useState<DeskInfo | null>(null), [infoError, setInfoError] = useState(''), [layers, setLayers] = useState<Layers | null>(null), [layersError, setLayersError] = useState('');
  const [decisions, setDecisions] = useState<Decision[]>([]), [waits, setWaits] = useState<DayMark[]>([]), [real, setReal] = useState<InstrumentExposure | null | undefined>(undefined);
  const alive = useRef(true), revision = useRef(0), writing = useRef(false), layersDay = useRef(''), live = useMarketStore(s => s.tickers.SPY?.price), liveAt = useMarketStore(s => s.tickers.SPY?.lastTradeReceivedAt), [now, setNow] = useState(Date.now);
  // El precio envejece aunque no llegue nada.
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 5000); return () => window.clearInterval(timer); }, []);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { fetchInstrumentExposure(TRADE_SYMBOL).then(r => { if (alive.current) setReal(r); }, () => { if (alive.current) setReal(null); }); }, []);

  // La API contesta con lo que tiene y marca lo que falta como «cargando»: se vuelve a pedir en unos segundos hasta que llegue.
  const again = useRef(0);
  const loadState = useCallback(function load() {
    window.clearTimeout(again.current);
    fetchTradeState().then(s => { if (alive.current) { setState(s); setStateError(''); if (s.health?.some(h => h.note?.includes('cargando'))) again.current = window.setTimeout(load, 3000); } }, e => { if (alive.current) setStateError(tradeError(e)); });
  }, []);
  const accept = useCallback((p: Paper) => { setPaper(withoutTheirs(p)); setSynced(new Date().toISOString()); setSyncError(''); try { localStorage.setItem(LIMITS_KEY, JSON.stringify(p.limits)); } catch { /* sin guardado */ } }, []);
  // Una lectura que salió antes que una escritura no puede pisar lo que la escritura devolvió.
  const hasBook = !!paper;
  const loadPaper = useCallback(() => {
    if (writing.current) return;
    const n = ++revision.current;
    paperApi.get().then(p => { if (alive.current && n === revision.current) accept(p); }, e => { if (!alive.current || n !== revision.current) return;
      // Sólo una instalación explícitamente sin Libro. Una caída con sesión activa sigue siendo un error.
      if (!hasBook && e?.response?.status === 503 && e.response.data?.code === 'trade_store_unconfigured') {
        setAnalysisOnly(true); setSyncError('');
      } else setSyncError(tradeError(e)); });
  }, [accept, hasBook]);
  useEffect(() => { if (!watching) return; loadState(); const stop = setVisibleInterval(loadState, 120_000); return () => { stop(); window.clearTimeout(again.current); }; }, [watching, loadState]);
  // Con una orden recién enviada se mira cada 3 segundos, hasta cinco minutos.
  const sent = paper?.book.pending?.sentAt, waiting = !!sent && Date.now() - Date.parse(sent) < SENT_WATCH;
  useEffect(() => { if (analysisOnly) return; loadPaper(); return setVisibleInterval(loadPaper, waiting ? 3_000 : watching ? 10_000 : 30_000); }, [analysisOnly, waiting, watching, loadPaper]);

  const loadInfo = useCallback(() => { deskApi.get().then(i => { if (alive.current) { setInfo(i); setInfoError(''); } }, e => { if (alive.current) setInfoError(tradeError(e)); }); }, []);
  const loadDecisions = useCallback(() => { deskApi.history().then(h => { if (alive.current) { setWaits(waitMarks(h.decisions)); setDecisions(h.decisions); } }, () => undefined); }, []);
  const ledger = ledgerOf(paper), ready = !!state, settled = ready || !!stateError;
  // Espera a que la lectura del mercado termine, no a que salga bien: el capital no depende de los precios diarios.
  useEffect(() => { if (ledger && settled) loadInfo(); }, [ledger, settled, loadInfo]);
  useEffect(() => {
    const today = nyDay(); if (!ready || layersDay.current === today) return;
    deskApi.layers().then(l => { if (alive.current) { layersDay.current = today; setLayers(l); setLayersError(''); } }, e => { if (alive.current) setLayersError(tradeError(e)); });
    loadDecisions();
  }, [ready, state?.generatedAt, loadDecisions]);

  const write = async (name: string, action: () => Promise<Paper>): Promise<boolean> => {
    if (writing.current || !paper || paper.readOnly || syncError) return false;
    writing.current = true; ++revision.current; setBusy(name); setError('');
    try { const next = await action(); if (alive.current) accept(next); return true; }
    catch (e) {
      // Si falló, no se sabe cómo quedó el libro: hasta releerlo no se puede tocar nada más.
      if (alive.current) { setError(tradeError(e)); setSyncError('Actualizando el libro después del error.'); writing.current = false; loadPaper(); }
      return false;
    } finally { writing.current = false; if (alive.current) setBusy(''); }
  };
  const repair = (action: PaperRepair) => write(action.kind, () => paperApi.repair(action));

  const own = info && !info.capital.mandate.example ? info.capital.mandate.riskPerTradeUsd : null, told = analysisOnly ? null : paper?.limits ?? lastLimits(), limits = told && { ...told, maxLossUsd: Math.min(told.maxLossUsd, own ?? Infinity) };
  const broker = paper?.brokers.find(b => b.id === paper.book.broker), open = paper?.book.open ?? null, pending = paper?.book.pending ?? null, ticket = paper?.book.ticket ?? null, trading = state?.marketPhase === 'abierto';
  const frozen = !paper ? 'Esperando el libro de Paper.' : syncError || paper.readOnly || originConflict(paper) || '';
  /** Por qué no se puede preparar una apertura ahora; vacío si se puede. */
  const blocked = frozen || paper?.entryBlocked || (paper?.capabilities?.open.can === false ? paper.capabilities.open.why || 'Apertura bloqueada.' : '') || (state && !trading ? 'Mercado cerrado.' : '');
  const quote = priceNow(state, !!stateError, { price: live, at: liveAt }, Math.max(now, liveAt?.getTime() ?? 0));
  const openId = open?.position.positionId ?? '', stress = useStress(null, openId ? openId + (state?.generatedAt ?? '') : '');
  const marks = useMemo(() => [...operationMarks(paper), ...waits], [ledger, waits]); // eslint-disable-line react-hooks/exhaustive-deps
  return {
    analysisOnly, state, stateError, loadState, paper, error, setError, syncError, synced, busy, loadPaper, write, repair, limits, frozen, blocked, trading,
    broker, name: paper?.book.broker === 'simulado' ? 'Simulación local' : broker?.name ?? 'IBKR Paper', /** Sin conexión con algo en juego. */ blind: !!paper && !broker?.ready && !!(open || pending), open, pending, ticket,
    info, infoError, setInfo, loadInfo, layers, layersError, decisions, loadDecisions, marks, real, stress,
    quote, price: quote.value, live: live ?? null,
  };
}
export type Book = ReturnType<typeof useBook>;
