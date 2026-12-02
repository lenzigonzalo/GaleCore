import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { IChartApi, ISeriesApi, Time } from 'lightweight-charts';
import apiClient from '../../api/client';
import { normalizeCandles } from '../../api/marketdata';
import { useMarketStore } from '../../store/useMarketStore';
import { boardTone, etDateParts, fmtBoardValue } from '../../utils/formatters';
import type { CandleItem } from '../../types/api';
import type { MarketProps } from './LabWork';
import './LabBoard.css';

// Tablero como receta (WS-0107, D-0018): `files/<nombre>.board.json` lista piezas; cada una dice qué capacidad pedir a GaleCore,
// cada cuánto, con qué forma se dibuja y qué rutas de la respuesta la llenan. El monitor sólo pide y dibuja: no calcula (API-first).

interface BoardField { path: string; label?: string; unit?: string | null; format?: string | null }
interface BoardPiece {
  id: string; title: string; shape: string; refresh: string; capability?: string; params?: Record<string, unknown>;
  fields?: BoardField[]; rows?: string; sort?: { by: string; abs?: boolean; desc?: boolean }; limit?: number; series?: { x: string; y: string };
  request: { path: string; query?: Record<string, unknown>; relative?: string[] };
}
interface Board { title?: string; about?: string[]; from_chat?: string | null; serves?: string | null; pieces: BoardPiece[]; version?: number }
type Status = 'loading' | 'ok' | 'error';
interface PieceState { sig: string; status: Status; data?: unknown; at: number; attempt: number }

const INTERVALS: Record<string, number> = { '1m': 60e3, '5m': 5 * 60e3, '15m': 15 * 60e3, '1h': 3600e3, '1d': 86400e3 };
const TICK_MS = 10_000;
const REUSE_MS = 3_000;
const RELATIVE = /^([+-])(\d+)d$/;

/** Parte la receta; devuelve el tablero o el motivo por el que no se puede leer. */
export function parseBoard(text: string): { board: Board } | { error: string } {
  try {
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || !Array.isArray(data.pieces)) return { error: 'El tablero no tiene el formato esperado.' };
    return { board: data as Board };
  } catch { return { error: 'El tablero no se puede leer.' }; }
}

/** `-90d` → fecha ISO de hoy (hora de Nueva York, la del mercado) menos 90 días; `+60d` suma. */
export function resolveRelative(value: string, now = new Date()): string | null {
  const m = RELATIVE.exec(value);
  if (!m) return null;
  const [y, mo, d] = etDateParts(now);
  const date = new Date(Date.UTC(y, mo - 1, d + (m[1] === '-' ? -1 : 1) * Number(m[2])));
  return date.toISOString().slice(0, 10);
}

/** Parámetros de la consulta: `request.query` con las claves de `request.relative` resueltas a fecha. */
export function resolveQuery(request: BoardPiece['request'], now = new Date()): Record<string, unknown> {
  const query: Record<string, unknown> = { ...(request.query || {}) };
  for (const key of request.relative || []) {
    const raw = query[key];
    const date = typeof raw === 'string' ? resolveRelative(raw, now) : null;
    if (date) query[key] = date;
  }
  return query;
}

/** Valor en una ruta con puntos (los segmentos numéricos indexan listas). */
export function getPath(data: unknown, path: string): unknown {
  let cur: unknown = data;
  for (const part of path.split('.')) {
    if (Array.isArray(cur) && /^\d+$/.test(part)) cur = cur[Number(part)];
    else if (cur && typeof cur === 'object' && part in (cur as Record<string, unknown>)) cur = (cur as Record<string, unknown>)[part];
    else return undefined;
  }
  return cur;
}

const signature = (p: BoardPiece) => JSON.stringify([p.request, p.shape, p.fields, p.rows, p.sort, p.limit, p.series, p.refresh]);
const liveSymbol = (p: BoardPiece): string => {
  const params = p.params || {}, v = params.symbol ?? params.Symbol ?? params.Ticker ?? params.ticker ?? p.request.query?.symbol ?? p.request.query?.Symbol;
  return typeof v === 'string' ? v.toUpperCase() : '';
};

/** Filas de la pieza: `rows` → orden (`by` dentro de la fila, `abs`, `desc`) → `limit`. */
function rowsOf(piece: BoardPiece, data: unknown): unknown[] {
  const rows = getPath(data, piece.rows || '');
  if (!Array.isArray(rows)) throw new Error('rows no es una lista');
  let out = [...rows];
  const sort = piece.sort;
  if (sort) {
    const key = (r: unknown) => { const v = getPath(r, sort.by); const n = typeof v === 'number' ? v : Number(v); return sort.abs ? Math.abs(n) : n; };
    out.sort((a, b) => (sort.desc ? key(b) - key(a) : key(a) - key(b)));
  }
  if (piece.limit) out = out.slice(0, piece.limit);
  return out;
}

function ago(at: number, now: number): string {
  const min = Math.floor((now - at) / 60000);
  return min < 1 ? 'recién' : min < 60 ? `hace ${min} min` : `hace ${Math.floor(min / 60)} h`;
}
const clock = (ms: number) => new Date(ms).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });
const toneClass = (tone?: 'up' | 'down') => tone ? ' ' + tone : '';

class Boundary extends React.Component<{ reset: unknown; fallback: React.ReactNode; children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidUpdate(prev: { reset: unknown }) { if (prev.reset !== this.props.reset && this.state.failed) this.setState({ failed: false }); }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

// ── Gráficos (lightweight-charts) ──
function useChart(build: (api: typeof import('lightweight-charts'), chart: IChartApi) => (() => void) | void, deps: React.DependencyList) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!host.current) return;
    let chart: IChartApi | undefined, undo: (() => void) | void, alive = true;
    void import('lightweight-charts').then(api => {
      if (!alive || !host.current) return;
      const css = getComputedStyle(host.current);
      chart = api.createChart(host.current, { autoSize: true,
        layout: { attributionLogo: false, background: { type: api.ColorType.Solid, color: 'transparent' }, textColor: css.getPropertyValue('--text-secondary').trim() || '#b5b5b5', fontSize: 12 },
        grid: { vertLines: { visible: false }, horzLines: { color: '#262626' } },
        localization: { priceFormatter: (v: number) => fmtBoardValue(v, undefined, 'price') },
        timeScale: { borderVisible: false }, rightPriceScale: { borderVisible: false } });
      undo = build(api, chart);
      chart.timeScale().fitContent();
    });
    return () => { alive = false; if (typeof undo === 'function') undo(); chart?.remove(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return host;
}

/** El precio en vivo mueve el cierre (y el máximo o mínimo si los pasa) de la última vela. */
const updateLast = (s: ISeriesApi<'Candlestick'>, c: CandleItem, price: number) =>
  s.update({ time: c.time as Time, open: c.open, high: Math.max(c.high, price), low: Math.min(c.low, price), close: price });
const DAY = /^(\d+)?d$/i;
function Candles({ data, symbol, interval }: { data: unknown; symbol: string; interval: string }) {
  const candles = useMemo(() => normalizeCandles(data), [data]);
  if (!candles.length) throw new Error('sin velas');
  const live = useMarketStore(s => symbol ? s.tickers[symbol]?.price : undefined);
  const price = live && live > 0 ? live : undefined;
  const series = useRef<ISeriesApi<'Candlestick'> | null>(null), priceRef = useRef(price);
  priceRef.current = price;
  const host = useChart((api, chart) => {
    const s = chart.addSeries(api.CandlestickSeries, { upColor: '#6bd6a3', downColor: '#ed6666', borderVisible: false, wickUpColor: '#6bd6a3', wickDownColor: '#ed6666' });
    s.setData(candles.map(c => ({ time: c.time as Time, open: c.open, high: c.high, low: c.low, close: c.close })));
    series.current = s;
    if (priceRef.current !== undefined) updateLast(s, candles[candles.length - 1], priceRef.current);
    return () => { series.current = null; };
  }, [candles]);
  const last: CandleItem = candles[candles.length - 1];
  useEffect(() => { if (price !== undefined && series.current) updateLast(series.current, last, price); }, [price, last]);
  const shown = price ?? last.close;
  const prev = candles.length > 1 ? candles[candles.length - 2].close : undefined;
  const pct = prev && DAY.test(interval) ? (shown / prev - 1) * 100 : undefined;
  return <>
    <div className="lb-big"><b>{fmtBoardValue(shown, undefined, 'price')}</b>{pct !== undefined && <span className={'lb-tone' + toneClass(boardTone(pct, 'pct'))}>{fmtBoardValue(pct, 'pct')}</span>}</div>
    <div className="lb-chart"><div ref={host} className="lb-chart-host" role="img" aria-label="Velas"/></div>
  </>;
}

function Line({ piece, data }: { piece: BoardPiece; data: unknown }) {
  const { x, y } = piece.series!;
  const points = useMemo(() => {
    const byTime = new Map<string, number>();
    for (const r of rowsOf(piece, data)) {
      const t = getPath(r, x), v = Number(getPath(r, y));
      if (typeof t === 'string' && Number.isFinite(v)) byTime.set(t.slice(0, 10), v);
    }
    return Array.from(byTime, ([time, value]) => ({ time, value })).sort((a, b) => a.time.localeCompare(b.time));
  }, [piece, data, x, y]);
  if (!points.length) throw new Error('sin puntos');
  const host = useChart((api, chart) => {
    const s = chart.addSeries(api.LineSeries, { color: '#a78bfa', lineWidth: 2, priceLineVisible: false });
    s.setData(points.map(p => ({ time: p.time as Time, value: p.value })));
  }, [points]);
  const last = points[points.length - 1].value, change = points.length > 1 ? last - points[points.length - 2].value : undefined;
  return <>
    <div className="lb-big"><b>{fmtBoardValue(last, undefined, 'price')}</b>
      {change !== undefined && <span className={'lb-tone' + (change > 0 ? ' up' : change < 0 ? ' down' : '')}>{(change > 0 ? '+' : '') + fmtBoardValue(change, undefined, 'price')}</span>}</div>
    <div className="lb-chart"><div ref={host} className="lb-chart-host" role="img" aria-label={piece.title}/></div>
  </>;
}

function Numbers({ piece, data }: { piece: BoardPiece; data: unknown }) {
  const fields = piece.fields || [];
  if (!fields.length) throw new Error('sin campos');
  return <div className={'lb-nums' + (piece.shape === 'number' ? ' one' : '')}>
    {fields.map(f => { const v = getPath(data, f.path); return <div key={f.path}><span>{f.label || f.path}</span><b className={'lb-tone' + toneClass(boardTone(v, f.unit, f.format))}>{fmtBoardValue(v, f.unit, f.format)}</b></div>; })}
  </div>;
}

function Table({ piece, data }: { piece: BoardPiece; data: unknown }) {
  const fields = piece.fields || [], rows = rowsOf(piece, data);
  if (!fields.length) throw new Error('sin campos');
  return <div className="lb-scroll"><table className="lb-table">
    <thead><tr>{fields.map((f, i) => <th key={f.path} className={i === 0 ? 'first' : undefined}>{f.label || f.path}</th>)}</tr></thead>
    <tbody>{rows.map((r, i) => <tr key={i}>{fields.map((f, k) => { const v = getPath(r, f.path); return <td key={f.path} className={(k === 0 ? 'first' : '') + toneClass(boardTone(v, f.unit, f.format))}>{fmtBoardValue(v, f.unit, f.format)}</td>; })}</tr>)}</tbody>
  </table></div>;
}

function Profile({ piece, data }: { piece: BoardPiece; data: unknown }) {
  const [k, v] = piece.fields || [];
  if (!k || !v) throw new Error('faltan campos');
  const rows = rowsOf(piece, data).map(r => ({ key: getPath(r, k.path), value: Number(getPath(r, v.path)) })).filter(r => Number.isFinite(r.value));
  const max = Math.max(1e-9, ...rows.map(r => Math.abs(r.value)));
  return <div className="lb-scroll"><ul className="lb-profile">{rows.map((r, i) => <li key={i}>
    <span>{fmtBoardValue(r.key, k.unit, k.format || 'price')}</span>
    <i><em className={r.value >= 0 ? 'up' : 'down'} style={{ width: `${Math.max(2, Math.abs(r.value) / max * 100)}%` }}/></i>
    <b className={'lb-tone' + (r.value >= 0 ? ' up' : ' down')}>{fmtBoardValue(r.value, v.unit, v.format)}</b>
  </li>)}</ul></div>;
}

function List({ piece, data }: { piece: BoardPiece; data: unknown }) {
  const fields = piece.fields || [];
  if (!fields.length) throw new Error('sin campos');
  return <ul className="lb-list">{rowsOf(piece, data).map((r, i) => <li key={i}>{fields.map((f, k) => <span key={f.path} className={k === 0 ? 'first' : undefined}>{fmtBoardValue(getPath(r, f.path), f.unit, f.format)}</span>)}</li>)}</ul>;
}

function Body({ piece, data }: { piece: BoardPiece; data: unknown }) {
  switch (piece.shape) {
    case 'number': case 'numbers': return <Numbers piece={piece} data={data}/>;
    case 'table': return <Table piece={piece} data={data}/>;
    case 'line': return <Line piece={piece} data={data}/>;
    case 'candles': return <Candles data={data} symbol={liveSymbol(piece)} interval={String(piece.request.query?.interval ?? piece.params?.interval ?? '')}/>;
    case 'gex_profile': return <Profile piece={piece} data={data}/>;
    case 'list': return <List piece={piece} data={data}/>;
    default: throw new Error('forma desconocida');
  }
}
const MemoBody = React.memo(Body);

function Failure({ text, retryAt, onRetry }: { text: string; retryAt?: number; onRetry: () => void }) {
  return <div className="lb-err" role="alert"><b>{text}</b>{retryAt !== undefined && <span>Reintenta solo a las {clock(retryAt)}.</span>}<button type="button" onClick={onRetry}>Reintentar</button></div>;
}

function Card({ piece, state, now, wide, onRetry }: { piece: BoardPiece; state?: PieceState; now: number; wide: boolean; onRetry: () => void }) {
  const interval = INTERVALS[piece.refresh];
  const failed = state?.status === 'error';
  const lastX = piece.shape === 'line' && state?.data !== undefined ? (() => { try { const rows = rowsOf(piece, state.data); return String(getPath(rows[rows.length - 1], piece.series!.x) ?? ''); } catch { return ''; } })() : '';
  let status: React.ReactNode = null;
  if (piece.refresh === 'live') status = <span className="lb-live"><i/>en vivo</span>;
  else if (state?.at && state.status !== 'loading') status = piece.refresh === '1d' ? 'cierre ' + fmtBoardValue(lastX || new Date(state.at).toISOString(), undefined, 'date') : ago(state.at, now);
  return <section className={'lb-piece' + (wide ? ' wide' : '') + (failed ? ' err' : '')} aria-label={piece.title}>
    <header><h3>{piece.title}</h3><span className="lb-status">{status}</span></header>
    {!state || (state.status === 'loading' && state.data === undefined) ? <p className="lb-wait" role="status">Cargando…</p>
      : state.data === undefined ? <Failure text="No llegó el dato de GaleCore" retryAt={interval ? state.attempt + interval : undefined} onRetry={onRetry}/>
      : <Boundary reset={state.data} fallback={<Failure text="No se pudo dibujar esta pieza" onRetry={onRetry}/>}><MemoBody piece={piece} data={state.data}/></Boundary>}
  </section>;
}

/** Tablero vivo: dibuja la receta `text` (el contenido de un `.board.json`). */
export function LabBoard({ text, market, chats, onOpenChat, onReload, onTitle }: {
  text: string; market?: Pick<MarketProps, 'subscribeSymbol' | 'unsubscribeSymbol'> & Partial<Pick<MarketProps, 'socketStatus'>>;
  /** Chats del proyecto, para nombrar el chat del que salió el tablero. */ chats?: { id: string; title: string }[]; onOpenChat?: (id: string) => void;
  /** Vuelve a leer la receta (lo hace el panel que la contiene). */ onReload?: () => void; onTitle?: (title: string) => void;
}) {
  const parsed = useMemo(() => parseBoard(text), [text]);
  const board = 'board' in parsed ? parsed.board : null;
  const pieces = useMemo(() => (board?.pieces || []).filter(p => p && typeof p.id === 'string' && p.request?.path), [board]);
  const [states, setStates] = useState<Record<string, PieceState>>({});
  const live = useRef(true), current = useRef<Record<string, PieceState>>({}), sigs = useRef<Record<string, string>>({});
  const cache = useRef(new Map<string, { promise?: Promise<unknown>; at: number; data?: unknown }>());
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => { if (board?.title) onTitle?.(board.title); }, [board?.title, onTitle]);

  const setState = useCallback((id: string, sig: string, next: PieceState) => {
    if (!live.current || sigs.current[id] !== sig) return;
    current.current = { ...current.current, [id]: next };
    setStates(current.current);
  }, []);

  /** Pide la pieza; dos piezas con el mismo path y parámetros ya resueltos comparten un solo pedido. */
  const load = useCallback((piece: BoardPiece, force: boolean) => {
    const sig = signature(piece), prev = current.current[piece.id];
    const query = resolveQuery(piece.request);
    const key = piece.request.path + '?' + JSON.stringify(Object.keys(query).sort().map(k => [k, query[k]]));
    const attempt = Date.now();
    setState(piece.id, sig, { sig, status: 'loading', data: prev?.data, at: prev?.at ?? 0, attempt });
    let hit = cache.current.get(key);
    let promise: Promise<unknown>;
    if (hit?.promise) promise = hit.promise;
    else if (!force && hit && hit.data !== undefined && attempt - hit.at < REUSE_MS) promise = Promise.resolve(hit.data);
    else {
      const entry: { promise?: Promise<unknown>; at: number; data?: unknown } = { at: 0 };
      entry.promise = apiClient.get(piece.request.path, { params: query }).then(r => r.data);
      cache.current.set(key, entry);
      entry.promise.then(d => { entry.promise = undefined; entry.data = d; entry.at = Date.now(); }, () => { cache.current.delete(key); });
      promise = entry.promise;
    }
    promise.then(
      data => setState(piece.id, sig, { sig, status: 'ok', data, at: Date.now(), attempt }),
      () => setState(piece.id, sig, { sig, status: 'error', data: undefined, at: prev?.at ?? 0, attempt }),
    );
  }, [setState]);

  // Al releer la receta: las piezas que no cambiaron conservan sus datos; las nuevas o cambiadas piden; las sacadas desaparecen.
  useEffect(() => {
    const next: Record<string, string> = {}, kept: Record<string, PieceState> = {};
    for (const p of pieces) { next[p.id] = signature(p); if (current.current[p.id]?.sig === next[p.id]) kept[p.id] = current.current[p.id]; }
    sigs.current = next; current.current = kept; setStates(kept);
    for (const p of pieces) if (!kept[p.id]) load(p, false);
  }, [pieces, load]);

  const [now, setNow] = useState(() => Date.now());
  const piecesRef = useRef(pieces);
  useEffect(() => { piecesRef.current = pieces; }, [pieces]);
  /** Por tiempo: sólo con la pestaña a la vista; al volver, lo que venció se pide. */
  const tick = useCallback(() => {
    if (document.visibilityState !== 'visible') return;
    const t = Date.now();
    setNow(t);
    for (const p of piecesRef.current) {
      const every = INTERVALS[p.refresh], s = current.current[p.id];
      if (every && s && s.status !== 'loading' && t - s.attempt >= every) load(p, false);
    }
  }, [load]);
  useEffect(() => {
    const timer = window.setInterval(tick, TICK_MS);
    document.addEventListener('visibilitychange', tick);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [tick]);

  // En vivo: el precio llega por el socket del monitor; el histórico se pide una vez.
  const subscribe = market?.subscribeSymbol, unsubscribe = market?.unsubscribeSymbol, socket = market?.socketStatus;
  const symbols = useMemo(() => Array.from(new Set(pieces.filter(p => p.refresh === 'live').map(liveSymbol).filter(Boolean))), [pieces]);
  const symbolsKey = symbols.join('|');
  useEffect(() => {
    if (!subscribe || !unsubscribe) return;
    symbols.forEach(symbol => subscribe(symbol));
    return () => symbols.forEach(symbol => unsubscribe(symbol));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbolsKey, subscribe, unsubscribe, socket]);

  const refreshAll = () => { onReload?.(); setNow(Date.now()); for (const p of pieces) load(p, true); };

  const grid = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const el = grid.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => setWide((entries[0]?.contentRect.width ?? 0) >= 640));
    observer.observe(el);
    return () => observer.disconnect();
  }, [board]);

  if (!board) return <p className="lab-mapa-empty" role="alert">{'error' in parsed ? parsed.error : ''}</p>;
  const chat = board.from_chat ? chats?.find(c => c.id === board.from_chat) : undefined;
  return <div className="lb">
    <header className="lb-head">
      <h2>{board.title || 'Tablero'}</h2>
      {chat && (onOpenChat ? <button type="button" className="lb-chip" title="Chat donde se armó" onClick={() => onOpenChat(chat.id)}>{chat.title}</button> : <span className="lb-chip" title="Chat donde se armó">{chat.title}</span>)}
      <span className="lb-sp"/>
      <button type="button" className="lb-btn" aria-label="Actualizar todo" title="Actualizar todo" onClick={refreshAll}><RefreshCw size={15}/></button>
    </header>
    <div ref={grid} className={'lb-grid' + (wide ? ' two' : '')}>
      {pieces.map(p => <Card key={p.id} piece={p} state={states[p.id]} now={now} wide={wide && p.shape === 'candles'} onRetry={() => load(p, true)}/>)}
    </div>
  </div>;
}
