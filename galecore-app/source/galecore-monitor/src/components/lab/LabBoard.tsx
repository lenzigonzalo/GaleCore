import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChatRef, useOfferRefs, visto } from './chatRefs';
import { createPortal } from 'react-dom';
import { GridLayout, verticalCompactor } from 'react-grid-layout';
import type { Layout } from 'react-grid-layout';
import { RefreshCw, X } from 'lucide-react';
import type { IChartApi, ISeriesApi, Time } from 'lightweight-charts';
import apiClient from '../../api/client';
import { applyBoard } from '../../api/lab';
import { normalizeCandles } from '../../api/marketdata';
import { useMarketStore } from '../../store/useMarketStore';
import { boardTone, etDateParts, fmtBoardValue } from '../../utils/formatters';
import type { CandleItem } from '../../types/api';
import type { MarketProps } from './LabWork';
import { LabBoardLibrary } from './LabBoardLibrary';
import { LabBoardVega } from './LabBoardVega';
import 'react-grid-layout/css/styles.css';
import './LabBoard.css';

// Tablero como receta (WS-0107, D-0018): `files/<nombre>.board.json` lista piezas; cada una dice qué capacidad pedir a GaleCore,
// cada cuánto, con qué forma se dibuja y qué rutas de la respuesta la llenan. El monitor sólo pide y dibuja: no calcula (API-first).

/** `unit_from`/`label_from`: la unidad o el rótulo salen de otra ruta de la misma fila; `delta`: el cambio debajo del número. */
interface BoardField { path: string; label?: string; unit?: string | null; format?: string | null; unit_from?: string; label_from?: string;
  delta?: { path: string; unit?: string | null; unit_from?: string } }
export interface Rect { x: number; y: number; w: number; h: number }
export interface BoardPiece {
  layout?: Rect; info?: { what?: string; origin?: string; refresh?: string };
  id: string; title: string; shape: string; refresh: string; capability?: string; params?: Record<string, unknown>;
  fields?: BoardField[]; rows?: string; group?: { rows: string; label?: string }; sort?: { by: string; abs?: boolean; desc?: boolean }; limit?: number; series?: { x: string; y: string };
  request: { path: string; query?: Record<string, unknown>; relative?: string[] };
  /** Forma «vega»: el gráfico de Vega-Lite y las fuentes extra (cada una con su nombre en el spec). */
  spec?: Record<string, unknown>; sources?: { name: string; capability?: string; rows: string; request: BoardPiece['request'] }[];
}
interface Board { title?: string; about?: string[]; from_chat?: string | null; serves?: string | null; pieces: BoardPiece[]; version?: number }
type Status = 'loading' | 'ok' | 'error';
interface PieceState { sig: string; status: Status; data?: unknown; at: number; attempt: number; why?: string }

const INTERVALS: Record<string, number> = { '1m': 60e3, '5m': 5 * 60e3, '15m': 15 * 60e3, '1h': 3600e3, '1d': 86400e3 };
const TICK_MS = 10_000;
/** Rect en px CSS: según la versión, Chrome informa los rects con el zoom de <html> aplicado o no; se mide en el momento
 *  (como `inside` de LabTabBar) en vez de suponerlo. */
function box(el: HTMLElement) {
  const r = el.getBoundingClientRect(), k = el.offsetWidth ? r.width / el.offsetWidth : 1;
  return { left: r.left / k, right: r.right / k, top: r.top / k, bottom: r.bottom / k, k };
}

const REUSE_MS = 3_000;
const RELATIVE = /^([+-])(\d+)d$/;
const COLS = 12, ROW = 58, GAP = 10, NARROW = 640;
const DEFAULT_SIZE: Record<string, [number, number]> = { candles: [12, 4], table: [6, 4], numbers: [6, 3], number: [6, 3], line: [6, 3], vega: [6, 4] };
const REFRESH_TEXT: Record<string, string> = { live: 'en vivo', '1m': 'cada 1 min', '5m': 'cada 5 min', '15m': 'cada 15 min', '1h': 'cada hora', '1d': 'una vez al día', manual: 'a mano' };

/** Mínimo (ancho, alto) en celdas con el que la pieza todavía se dibuja bien: el mismo que valida el harness (`board.min_size`). */
// Un vega hecho sólo de textos (una cifra y su fecha) se puede achicar como una tarjeta de número.
const onlyText = (spec: unknown): boolean => {
  const s = spec as { mark?: unknown; layer?: unknown[] } | undefined;
  if (!s || typeof s !== 'object') return false;
  if (Array.isArray(s.layer)) return s.layer.length > 0 && s.layer.every(onlyText);
  const mark = typeof s.mark === 'string' ? s.mark : (s.mark as { type?: string } | undefined)?.type;
  return mark === 'text';
};

export function minSize(piece: Pick<BoardPiece, 'shape' | 'fields'> & { spec?: unknown }): [number, number] {
  switch (piece.shape) {
    case 'candles': return [6, 3];
    case 'numbers': return [Math.max(3, 2 * (piece.fields?.length || 0) - 1), 2];
    case 'table': return [4, 4];
    case 'line': return [3, 3];
    case 'list': return [4, 3];
    case 'gex_profile': return [4, 4];
    case 'vega': return onlyText(piece.spec) ? [2, 2] : [4, 3];
    default: return [3, 2];
  }
}

const isRect = (r: unknown): r is Rect => !!r && typeof r === 'object' && ['x', 'y', 'w', 'h'].every(k => Number.isFinite((r as Record<string, unknown>)[k]));
/** Posición de cada pieza: la de la receta; las que no la traen, por defecto y al final (los saltos de fila los acomoda la compactación). */
export function layoutOf(pieces: BoardPiece[]): Record<string, Rect> {
  const out: Record<string, Rect> = {};
  let bottom = 0;
  for (const p of pieces) if (isRect(p.layout)) { out[p.id] = { x: p.layout.x, y: p.layout.y, w: p.layout.w, h: p.layout.h }; bottom = Math.max(bottom, p.layout.y + p.layout.h); }
  let x = 0, y = bottom, rowH = 0;
  for (const p of pieces) {
    if (out[p.id]) continue;
    const [w, h] = DEFAULT_SIZE[p.shape] || [6, 4];
    if (x + w > COLS) { x = 0; y += rowH; rowH = 0; }
    out[p.id] = { x, y, w, h }; x += w; rowH = Math.max(rowH, h);
  }
  return out;
}
const sameRect = (a?: Rect, b?: Rect) => !!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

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

const signature = (p: BoardPiece) => JSON.stringify([p.request, p.shape, p.fields, p.rows, p.sort, p.limit, p.series, p.refresh, p.spec, p.sources]);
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

class Boundary extends React.Component<{ reset: unknown; fallback: (why: string) => React.ReactNode; children: React.ReactNode }, { failed: boolean; why: string }> {
  state = { failed: false, why: '' };
  static getDerivedStateFromError(e: unknown) { return { failed: true, why: drawWhy(e) }; }
  componentDidUpdate(prev: { reset: unknown }) { if (prev.reset !== this.props.reset && this.state.failed) this.setState({ failed: false, why: '' }); }
  render() { return this.state.failed ? this.props.fallback(this.state.why) : this.props.children; }
}

/** El porqué en palabras del trader: lo que la pieza esperaba y no vino (los errores propios ya lo dicen). */
function drawWhy(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  if (e instanceof TypeError || !text) return 'el dato llegó sin los campos que esta pieza usa';
  return { 'rows no es una lista': 'el dato no trae la lista que esta pieza usa', 'sin velas': 'el dato llegó sin velas', 'sin puntos': 'el dato llegó sin puntos para graficar', 'sin campos': 'la pieza no tiene campos para mostrar', 'faltan campos': 'la pieza no tiene campos para mostrar', 'sin gráfico': 'la pieza no tiene gráfico', 'forma desconocida': 'el monitor no conoce esta forma de pieza' }[text] || text;
}

/** Si un bloque en el camino de la pieza vino caído (`ok: false`, como la balanza cuando INDEC no responde), el porqué
 *  en palabras del trader: «INDEC no responde (respondió 521)». Así no se dibuja una pieza vacía ni un error de receta. */
export function downWhy(piece: BoardPiece, data: unknown): string {
  const body = Array.isArray(data) && piece.shape === 'vega' ? data[0] : data;
  for (const path of [piece.rows, ...(piece.fields || []).map(f => f.path)]) {
    let cur: unknown = body;
    for (const part of (path || '').split('.')) {
      const o = cur as { ok?: unknown; error?: unknown } | null;
      if (o && typeof o === 'object' && o.ok === false) {
        const m = /^([\w.-]+):\s*(.+)$/.exec(String(o.error || ''));
        return m ? `${m[1].toUpperCase()} no responde (${m[2]})` : 'la fuente no responde' + (o.error ? ` (${o.error})` : '');
      }
      cur = getPath(cur, part);
      if (cur === undefined) break;
    }
  }
  return '';
}

/** Por qué no llegó el dato: lo que dice la respuesta de GaleCore, o que no hubo respuesta. */
function fetchWhy(e: unknown): string {
  if ((e as { outside?: boolean })?.outside) return 'la pieza pide un dato que no es de GaleCore';
  const r = (e as { response?: { status?: number } })?.response;
  if (!r) return 'GaleCore no respondió (sin conexión o se cortó)';
  if (r.status === 401) return 'la sesión venció: volvé a entrar';
  if (r.status === 403) return 'tu usuario no tiene permiso para este dato';
  if (r.status === 404) return 'GaleCore ya no tiene este dato (la ruta cambió)';
  if (r.status === 400) return 'GaleCore rechazó el pedido (parámetros de la pieza)';
  return `GaleCore respondió con error ${r.status}`;
}

// ── Gráficos (lightweight-charts) ──
function useChart(build: (api: typeof import('lightweight-charts'), chart: IChartApi) => (() => void) | void, deps: React.DependencyList) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!host.current) return;
    let chart: IChartApi | undefined, undo: (() => void) | void, observer: ResizeObserver | undefined, alive = true;
    void import('lightweight-charts').then(api => {
      if (!alive || !host.current) return;
      const css = getComputedStyle(host.current);
      chart = api.createChart(host.current, { width: host.current.clientWidth, height: host.current.clientHeight,
        layout: { attributionLogo: false, background: { type: api.ColorType.Solid, color: 'transparent' }, textColor: css.getPropertyValue('--text-secondary').trim() || '#b5b5b5', fontSize: 12 },
        grid: { vertLines: { visible: false }, horzLines: { color: '#262626' } },
        localization: { priceFormatter: (v: number) => fmtBoardValue(v, undefined, 'price') },
        timeScale: { borderVisible: false }, rightPriceScale: { borderVisible: false } });
      undo = build(api, chart);
      chart.timeScale().fitContent();
      // Al cambiar el tamaño de la pieza (agrandar, achicar, otro ancho de panel) el gráfico se vuelve a ajustar entero.
      if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(entries => {
          const { width, height } = entries[0]?.contentRect || { width: 0, height: 0 };
          if (chart && width > 0 && height > 0) { chart.applyOptions({ width, height }); chart.timeScale().fitContent(); }
        });
        observer.observe(host.current);
      }
    });
    return () => { alive = false; observer?.disconnect(); if (typeof undo === 'function') undo(); chart?.remove(); };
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

/** Un valor de la receta: unidad fija o la de la fila (`unit_from`, nivel como en Macro), con su color si es cambio o plata. */
function Value({ base, f, as = 'span' }: { base: unknown; f: { path: string; unit?: string | null; format?: string | null; unit_from?: string }; as?: 'span' | 'b' }) {
  const v = getPath(base, f.path);
  if (f.format === 'spark') return <Spark points={v}/>;
  const unit = f.unit_from ? String(getPath(base, f.unit_from) ?? '') : f.unit;
  const format = f.unit_from && !f.format ? 'level' : f.format;
  const Tag = as;
  return <Tag className={'lb-tone' + toneClass(boardTone(v, unit, format))}>{fmtBoardValue(v, unit, format)}</Tag>;
}

/** El último mes en una línea (`format: spark`): la ruta es una lista de {value}; verde si terminó arriba de donde empezó. */
function Spark({ points }: { points: unknown }) {
  const v = Array.isArray(points) ? points.map(p => Number((p as { value?: unknown })?.value)).filter(Number.isFinite) : [];
  if (v.length < 2) return <span/>;
  const min = Math.min(...v), span = Math.max(...v) - min || 1;
  const pts = v.map((y, i) => `${(i / (v.length - 1)) * 96 + 2},${26 - ((y - min) / span) * 22}`).join(' ');
  return <svg className="lb-spark" viewBox="0 0 100 30" aria-hidden="true"><polyline points={pts} fill="none" stroke={v[v.length - 1] >= v[0] ? 'var(--green)' : 'var(--red-gc)'} strokeWidth="1.6"/></svg>;
}

const labelOf = (base: unknown, f: BoardField) => { const l = f.label_from ? getPath(base, f.label_from) : undefined; return typeof l === 'string' && l ? l : f.label || f.path; };

function Numbers({ piece, data }: { piece: BoardPiece; data: unknown }) {
  const fields = piece.fields || [];
  if (!fields.length) throw new Error('sin campos');
  return <div className={'lb-nums' + (piece.shape === 'number' ? ' one' : '')}>
    {fields.map(f => <div key={f.path}><span>{labelOf(data, f)}</span><Value base={data} f={f} as="b"/>
      {f.delta && <Value base={data} f={{ format: 'change', ...f.delta }}/>}</div>)}
  </div>;
}

const isUrl = (v: unknown): v is string => typeof v === 'string' && /^https?:\/\//.test(v);

/** Un campo que trae un enlace no se muestra como texto: el primer campo de la fila lo abre. */
function splitLink(fields: BoardField[], rows: unknown[]) {
  const linkPaths = fields.filter(f => rows.some(r => isUrl(getPath(r, f.path)))).map(f => f.path);
  const shown = fields.filter(f => !linkPaths.includes(f.path));
  const href = (r: unknown) => linkPaths.map(p => getPath(r, p)).find(isUrl);
  return { shown: shown.length ? shown : fields, href };
}

function Linked({ href, children }: { href?: string; children: React.ReactNode }) {
  return href ? <a href={href} target="_blank" rel="noreferrer">{children}</a> : <>{children}</>;
}

function Table({ piece, data }: { piece: BoardPiece; data: unknown }) {
  if (!piece.fields?.length) throw new Error('sin campos');
  // `group`: rows es la lista de grupos y cada grupo trae sus filas y su subtítulo (Macro: una tabla por pregunta).
  const groups = piece.group ? rowsOf(piece, data).map(g => ({ label: piece.group!.label ? getPath(g, piece.group!.label) : undefined, rows: getPath(g, piece.group!.rows) }))
    .map(g => ({ label: typeof g.label === 'string' ? g.label : '', rows: Array.isArray(g.rows) ? g.rows : [] }))
    : [{ label: '', rows: rowsOf(piece, data) }];
  const { shown: fields, href } = splitLink(piece.fields, groups.flatMap(g => g.rows));
  return <div className="lb-scroll"><table className="lb-table">
    <thead><tr>{fields.map((f, i) => <th key={f.path} className={i === 0 ? 'first' : undefined}>{f.label || f.path}</th>)}</tr></thead>
    {groups.map((g, gi) => <tbody key={gi}>
      {g.label && <tr className="lb-group"><th colSpan={fields.length} className="first">{g.label}</th></tr>}
      {g.rows.map((r, i) => <tr key={i}>{fields.map((f, k) => <td key={f.path} className={k === 0 ? 'first' : undefined}>
        {k === 0 ? <Linked href={href(r)}><Value base={r} f={f}/></Linked> : <Value base={r} f={f}/>}</td>)}</tr>)}
    </tbody>)}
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
  const rows = rowsOf(piece, data);
  if (!piece.fields?.length) throw new Error('sin campos');
  const { shown: fields, href } = splitLink(piece.fields, rows);
  return <ul className="lb-list">{rows.map((r, i) => <li key={i}>{fields.map((f, k) => <span key={f.path} className={k === 0 ? 'first' : undefined}>{k === 0 ? <Linked href={href(r)}>{fmtBoardValue(getPath(r, f.path), f.unit, f.format)}</Linked> : fmtBoardValue(getPath(r, f.path), f.unit, f.format)}</span>)}</li>)}</ul>;
}

/** Filas para Vega: las velas pasan por la misma limpieza que el gráfico de velas (DXLink manda velas con «NaN» y repetidas),
 *  con `time` en milisegundos; en las demás, un «NaN» de texto queda vacío. */
export function vegaRows(capability: string | undefined, response: unknown, rows: unknown): unknown[] {
  if (capability === 'market_data.candles') return normalizeCandles(response).map(c => ({ ...c, time: c.time * 1000 }));
  if (!Array.isArray(rows)) return [];
  return rows.map(r => r && typeof r === 'object' && !Array.isArray(r)
    ? Object.fromEntries(Object.entries(r as Record<string, unknown>).map(([k, v]) => [k, v === 'NaN' || v === 'Infinity' || v === '-Infinity' ? null : v]))
    : r);
}

/** Con fuentes extra, `data` es la lista de respuestas (la principal primero). */
function Vega({ piece, data }: { piece: BoardPiece; data: unknown }) {
  const datasets = useMemo(() => {
    const all = piece.sources?.length ? data as unknown[] : [data];
    const out: Record<string, unknown[]> = { main: vegaRows(piece.capability, all[0], rowsOf(piece, all[0])) };
    piece.sources?.forEach((s, i) => { out[s.name] = vegaRows(s.capability, all[i + 1], getPath(all[i + 1], s.rows)); });
    return out;
  }, [piece, data]);
  if (!piece.spec) throw new Error('sin gráfico');
  return <LabBoardVega spec={piece.spec} datasets={datasets}/>;
}

function Body({ piece, data }: { piece: BoardPiece; data: unknown }) {
  switch (piece.shape) {
    case 'number': case 'numbers': return <Numbers piece={piece} data={data}/>;
    case 'table': return <Table piece={piece} data={data}/>;
    case 'line': return <Line piece={piece} data={data}/>;
    case 'candles': return <Candles data={data} symbol={liveSymbol(piece)} interval={String(piece.request.query?.interval ?? piece.params?.interval ?? '')}/>;
    case 'gex_profile': return <Profile piece={piece} data={data}/>;
    case 'list': return <List piece={piece} data={data}/>;
    case 'vega': return <Vega piece={piece} data={data}/>;
    default: throw new Error('forma desconocida');
  }
}
const MemoBody = React.memo(Body);

function Failure({ text, why, hint, retryAt, onRetry }: { text: string; why?: string; hint?: string; retryAt?: number; onRetry: () => void }) {
  return <div className="lb-err" role="alert"><b>{text}</b>{why && <span>{why[0].toUpperCase() + why.slice(1)}.</span>}{hint && <span>{hint}</span>}
    {retryAt !== undefined && <span>Reintenta solo a las {clock(retryAt)}.</span>}<button type="button" onClick={onRetry} title="Vuelve a pedir el dato a GaleCore">Reintentar</button></div>;
}

/** Detalle de la pieza al pasar el mouse por su estado: sólo lo que la receta sabe. */
function Detail({ piece, state, anchor }: { piece: BoardPiece; state?: PieceState; anchor: ReturnType<typeof box> }) {
  const every = INTERVALS[piece.refresh];
  const next = piece.refresh === 'live' ? '—' : piece.refresh === 'manual' ? 'a mano' : every && state?.attempt ? clock(state.attempt + every) : '—';
  const rows: [string, string | undefined][] = [['Dato', piece.info?.what], ['Origen', piece.info?.origin], ['Se actualiza', piece.info?.refresh || REFRESH_TEXT[piece.refresh]], ['Próxima', next]];
  return createPortal(<div className="lb-inf" role="tooltip" style={{ left: Math.max(8, Math.min(window.innerWidth - 300, anchor.right - 280)), top: anchor.bottom + 6 }}>
    <b>{piece.title}</b>{rows.filter(([, v]) => v).map(([k, v]) => <div key={k}><span>{k}</span>{v}</div>)}
  </div>, document.body);
}

/** La hora del dato que trae GaleCore (`asOf`; si es sólo hora, el día sale de `retrievedAt`), o nada. */
export function dataTime(data: unknown): string {
  const body = (Array.isArray(data) ? data[0] : data) as { asOf?: unknown; retrievedAt?: unknown } | undefined;
  const asOf = body && typeof body === 'object' ? body.asOf : undefined;
  if (typeof asOf !== 'string' || !asOf) return '';
  const hm = /^(\d{2}):(\d{2})(:\d{2})?$/.exec(asOf);
  if (!hm) { const shown = fmtBoardValue(asOf, undefined, /^\d{4}-\d{2}-\d{2}$/.test(asOf) ? 'date' : undefined); return shown === asOf ? '' : shown; }
  const day = typeof body?.retrievedAt === 'string' ? fmtBoardValue(body.retrievedAt).split(' ')[0] : '';
  return (day ? day + ' ' : '') + hm[1] + ':' + hm[2];
}

function Card({ piece, state, now, sizeLabel, onRetry, onRemove }: { piece: BoardPiece; state?: PieceState; now: number; sizeLabel?: string; onRetry: () => void; /** Tablero editable: quitar la pieza (× y confirmar). */ onRemove?: () => void }) {
  const interval = INTERVALS[piece.refresh];
  const [confirm, setConfirm] = useState(false);
  const down = state?.data !== undefined ? downWhy(piece, state.data) : '';
  const failed = state?.status === 'error' || !!down;
  const [tip, setTip] = useState<ReturnType<typeof box> | null>(null);
  // Fecha del dato de una línea: la más nueva, venga el orden que venga.
  const lastX = piece.shape === 'line' && state?.data !== undefined ? (() => { try { const xs = rowsOf(piece, state.data).map(r => String(getPath(r, piece.series!.x) ?? '')).filter(Boolean).sort(); return xs[xs.length - 1] || ''; } catch { return ''; } })() : '';
  let status: React.ReactNode = null;
  if (piece.refresh === 'live') status = <span className="lb-live"><i/>en vivo</span>;
  else if (state?.data !== undefined && state.status !== 'loading' && !down && dataTime(state.data) && !(piece.refresh === '1d' && lastX)) status = 'al ' + dataTime(state.data);
  else if (state?.at && state.status !== 'loading' && !down) status = piece.refresh === '1d' && lastX ? 'cierre ' + fmtBoardValue(lastX, undefined, 'date') : ago(state.at, now);   // sin fecha del dato, cuándo se trajo: nunca la de hoy como cierre
  return <section className={'lb-piece' + (failed ? ' err' : '') + (sizeLabel ? ' sizing' : '')} aria-label={piece.title}>
    <header><h3>{piece.title}</h3><span className="lb-status" data-testid="lb-status" onMouseEnter={e => setTip(box(e.currentTarget))} onMouseLeave={() => setTip(null)}>{status}</span>
      {onRemove && (confirm
        ? <button type="button" className="lb-rm sure" onClick={onRemove} onBlur={() => setConfirm(false)} autoFocus>Quitar</button>
        : <button type="button" className="lb-rm" aria-label={'Quitar ' + piece.title} title="Quitar del tablero" onClick={() => setConfirm(true)}><X size={14}/></button>)}</header>
    {!state || (state.status === 'loading' && state.data === undefined) ? <p className="lb-wait" role="status">Cargando…</p>
      : state.data === undefined ? <Failure text="No llegó el dato de GaleCore" why={state.why} retryAt={interval ? state.attempt + interval : undefined} onRetry={onRetry}/>
      : down ? <Failure text="La fuente no respondió" why={down} retryAt={interval ? state.attempt + interval : undefined} onRetry={onRetry}/>
      : <Boundary reset={state.data} fallback={why => <Failure text="No se pudo dibujar esta pieza" why={why} hint="Pedile al chat que la corrija." onRetry={onRetry}/>}><MemoBody piece={piece} data={state.data}/></Boundary>}
    {sizeLabel && <span className="lb-szl">{sizeLabel}</span>}
    {tip && status && <Detail piece={piece} state={state} anchor={tip}/>}
  </section>;
}

/** Un dato del tablero como contexto del chat (WS-0129): de dónde sale, si está en vivo, cuándo se actualizó y dónde se lee
 *  cómo se calcula (el `returns` de la capacidad en `galecore list`). Lo que la receta no declara se dice, no se inventa. */
export function pieceRef(project: string, name: string, boardTitle: string, p: BoardPiece, st?: PieceState): ChatRef {
  const params = { ...(p.params || {}), ...(p.request.query || {}) };
  const args = Object.entries(params).filter(([, v]) => v != null && v !== '').map(([k, v]) => k.toLowerCase() === 'symbol' ? `--symbol ${v}` : `--param ${k}=${v}`).join(' ');
  const source = p.capability ? `${p.capability}${args ? ' ' + args : ''}` : p.request.path;
  const shown = st?.status === 'ok' && st.data !== undefined ? dataTime(st.data) : '';
  const updated = st?.status === 'ok' && st.at ? `${shown ? 'dato al ' + shown : 'la fuente no da su hora'}, leído ${visto(new Date(st.at))}` : st?.status === 'error' ? `no se pudo leer${st.why ? ': ' + st.why : ''}` : 'todavía sin leer';
  return { id: `dato:${project}/${name}/${p.id}`, kind: 'dato', label: `${p.title} · ${boardTitle}`, at: visto(),
    summary: [p.info?.what !== p.title ? p.info?.what : '', `fuente: GaleCore ${source}`, p.refresh === 'live' ? 'en vivo' : `se actualiza ${REFRESH_TEXT[p.refresh] ?? p.refresh}`, updated,
      p.info?.origin ? `de dónde sale: ${p.info.origin}` : '',
      p.capability ? `cómo se calcula: buscalo en el campo «returns» de ${p.capability} (galecore list); si no lo dice, GaleCore no lo declara` : 'cómo se calcula: el tablero no lo declara'].filter(Boolean).join(' · '),
    tools: p.capability ? [`galecore get ${source}`, 'galecore list'] : [] };
}

/** Tablero vivo: dibuja la receta `text` (el contenido de un `.board.json`). */
export function LabBoard({ text, project, name, market, chats, onOpenChat, onReload, onTitle }: {
  text: string; /** Proyecto y nombre del tablero: con ellos se puede mover, agrandar y sumar piezas (se guarda con `board apply`). */ project?: string; name?: string; market?: Pick<MarketProps, 'subscribeSymbol' | 'unsubscribeSymbol'> & Partial<Pick<MarketProps, 'socketStatus'>>;
  /** Chats del proyecto, para nombrar el chat del que salió el tablero. */ chats?: { id: string; title: string }[]; onOpenChat?: (id: string) => void;
  /** Vuelve a leer la receta (lo hace el panel que la contiene). */ onReload?: () => void; onTitle?: (title: string) => void;
}) {
  const parsed = useMemo(() => parseBoard(text), [text]);
  const board = 'board' in parsed ? parsed.board : null;
  // Un gráfico vega guardado antes de 03/12 con «live» se redibuja por tiempo (lo mismo que hace hoy el harness).
  const pieces = useMemo(() => (board?.pieces || []).filter(p => p && typeof p.id === 'string' && p.request?.path)
    .map(p => p.shape === 'vega' && p.refresh === 'live' ? { ...p, refresh: '5m' } : p), [board]);
  const [states, setStates] = useState<Record<string, PieceState>>({});
  const live = useRef(true), current = useRef<Record<string, PieceState>>({}), sigs = useRef<Record<string, string>>({});
  const cache = useRef(new Map<string, { promise?: Promise<unknown>; at: number; data?: unknown }>());
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => { if (board?.title) onTitle?.(board.title); }, [board?.title, onTitle]);
  // Contexto del chat (chatRefs, WS-0107/0118): el tablero ofrece qué muestra y cómo leerlo entero.
  useOfferRefs('tablero:' + (project ?? '') + '/' + (name ?? ''), board && project && name ? [{ id: `tablero:${project}/${name}`, kind: 'tablero', label: board.title || name, at: visto(),
    summary: [board.about?.length ? `sobre ${board.about.join(', ')}` : '', `piezas: ${pieces.map(p => p.title).join(', ')}`].filter(Boolean).join(' · '),
    tools: [`board show ${name} --project ${project}`] },
    ...pieces.map(p => pieceRef(project, name, board.title || name, p, states[p.id]))] : []);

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
    const fetchOne = (path: string, params: Record<string, unknown>, key: string): Promise<unknown> => {
      const hit = cache.current.get(key);
      if (hit?.promise) return hit.promise;
      if (!force && hit && hit.data !== undefined && attempt - hit.at < REUSE_MS) return Promise.resolve(hit.data);
      const entry: { promise?: Promise<unknown>; at: number; data?: unknown } = { at: 0 };
      // Sólo rutas de GaleCore: una receta tocada a mano no puede mandar el pedido (con la sesión) a otro sitio.
      entry.promise = /^\/[A-Za-z]/.test(path) ? apiClient.get(path, { params }).then(r => r.data) : Promise.reject(Object.assign(new Error('ruta'), { outside: true }));
      cache.current.set(key, entry);
      entry.promise.then(d => { entry.promise = undefined; entry.data = d; entry.at = Date.now(); }, () => { cache.current.delete(key); });
      return entry.promise;
    };
    const keyOf = (path: string, q: Record<string, unknown>) => path + '?' + JSON.stringify(Object.keys(q).sort().map(k => [k, q[k]]));
    const main = fetchOne(piece.request.path, query, key);
    const promise: Promise<unknown> = piece.sources?.length
      ? Promise.all([main, ...piece.sources.map(s => { const q = resolveQuery(s.request); return fetchOne(s.request.path, q, keyOf(s.request.path, q)); })])
      : main;
    promise.then(
      data => setState(piece.id, sig, { sig, status: 'ok', data, at: Date.now(), attempt }),
      e => setState(piece.id, sig, { sig, status: 'error', data: undefined, at: prev?.at ?? 0, attempt, why: fetchWhy(e) }),
    );
  }, [setState]);

  // A la vista de verdad: con el Lab oculto (otra sección del monitor) o la pestaña del grupo en otra, no se pide nada
  // ni se escucha el precio (revisión de Codex, 04/12). Sin IntersectionObserver (tests), siempre a la vista.
  const grid = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(true);
  const shownRef = useRef(true);
  useEffect(() => {
    const el = grid.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => { const on = entries[entries.length - 1].isIntersecting; shownRef.current = on; setShown(on); });
    observer.observe(el);
    return () => observer.disconnect();
  }, [board]);   // la grilla aparece cuando la receta se pudo leer
  // Al releer la receta: las piezas que no cambiaron conservan sus datos; las nuevas o cambiadas piden; las sacadas desaparecen.
  useEffect(() => {
    const next: Record<string, string> = {}, kept: Record<string, PieceState> = {};
    for (const p of pieces) { next[p.id] = signature(p); if (current.current[p.id]?.sig === next[p.id]) kept[p.id] = current.current[p.id]; }
    sigs.current = next; current.current = kept; setStates(kept);
    if (shownRef.current) for (const p of pieces) if (!kept[p.id]) load(p, false);   // oculto: lo pide tick al volver
  }, [pieces, load]);

  const [now, setNow] = useState(() => Date.now());
  const piecesRef = useRef(pieces);
  useEffect(() => { piecesRef.current = pieces; }, [pieces]);
  /** Por tiempo: sólo con la pestaña a la vista; al volver, lo que venció se pide. */
  const tick = useCallback(() => {
    if (document.visibilityState !== 'visible' || !shownRef.current) return;
    const t = Date.now();
    setNow(t);
    for (const p of piecesRef.current) {
      const every = INTERVALS[p.refresh], s = current.current[p.id];
      if (!s || (every && s.status !== 'loading' && t - s.attempt >= every)) load(p, false);
    }
  }, [load]);
  useEffect(() => {
    const timer = window.setInterval(tick, TICK_MS);
    document.addEventListener('visibilitychange', tick);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [tick]);
  useEffect(() => { if (shown) tick(); }, [shown, tick]);

  // En vivo: el precio llega por el socket del monitor; el histórico se pide una vez.
  const subscribe = market?.subscribeSymbol, unsubscribe = market?.unsubscribeSymbol, socket = market?.socketStatus;
  const symbols = useMemo(() => Array.from(new Set(pieces.filter(p => p.refresh === 'live').map(liveSymbol).filter(Boolean))), [pieces]);
  const symbolsKey = symbols.join('|');
  useEffect(() => {
    if (!subscribe || !unsubscribe || !shown) return;
    symbols.forEach(symbol => subscribe(symbol));
    return () => symbols.forEach(symbol => unsubscribe(symbol));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbolsKey, subscribe, unsubscribe, socket, shown]);

  const refreshAll = () => { onReload?.(); setNow(Date.now()); for (const p of pieces) load(p, true); };

  // Ancho del tablero: menos de 640 px es una columna, sin mover ni agrandar.
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = grid.current;
    if (!el) return;
    if (typeof ResizeObserver === 'undefined') { setWidth(1280); return; }
    setWidth(el.clientWidth);
    const observer = new ResizeObserver(entries => setWidth(Math.floor(entries[0]?.contentRect.width ?? 0)));
    observer.observe(el);
    return () => observer.disconnect();
  }, [board]);
  const narrow = width < NARROW;
  const editable = !!project && !!name && !narrow;

  // Posiciones: las de la receta; al soltar se muestran ya (optimista) y se guardan con una sola llamada.
  const base = useMemo(() => layoutOf(pieces), [pieces]);
  const [layout, setLayout] = useState(base);
  const layoutRef = useRef(base);
  useEffect(() => { setLayout(base); layoutRef.current = base; }, [base]);
  const [saveError, setSaveError] = useState('');
  const [sizing, setSizing] = useState<{ id: string; w: number; h: number } | null>(null);
  const commit = useCallback((next: Layout) => {
    setSizing(null);
    if (!project || !name) return;
    const prev = layoutRef.current, merged = { ...prev }, items: ({ id: string } & Rect)[] = [];
    for (const it of next) {
      const r = { x: it.x, y: it.y, w: it.w, h: it.h };
      merged[it.i] = r;
      if (!sameRect(prev[it.i], r)) items.push({ id: it.i, ...r });
    }
    if (!items.length) return;
    setSaveError(''); setLayout(merged); layoutRef.current = merged;
    const back = (message: string) => { setSaveError(message); setLayout(prev); layoutRef.current = prev; };
    applyBoard(project, name, [{ op: 'layout', items }]).then(
      res => { if (res.failed?.length) back(res.failed[0].message || 'No se pudo guardar la posición.'); else onReload?.(); },
      e => back(e instanceof Error ? e.message : 'No se pudo guardar la posición.'),
    );
  }, [project, name, onReload]);
  const cells = useMemo(() => pieces.map(p => {
    const r = layout[p.id] || { x: 0, y: 0, w: 6, h: 4 }, [minW, minH] = minSize(p);
    return { i: p.id, x: r.x, y: r.y, w: Math.max(r.w, minW), h: Math.max(r.h, minH), minW, minH, maxH: 8 };
  }), [pieces, layout]);

  const [adding, setAdding] = useState(false);
  const remove = useCallback((id: string) => {
    if (!project || !name) return;
    setSaveError('');
    applyBoard(project, name, [{ op: 'remove', id }]).then(
      res => { if (res.failed?.length) setSaveError(res.failed[0].message || 'No se pudo quitar la pieza.'); else onReload?.(); },
      e => setSaveError(e instanceof Error ? e.message : 'No se pudo quitar la pieza.'),
    );
  }, [project, name, onReload]);
  const symbol = useMemo(() => {
    const count = new Map<string, number>();
    for (const p of pieces) { const s = liveSymbol(p); if (s) count.set(s, (count.get(s) || 0) + 1); }
    return Array.from(count).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
  }, [pieces]);

  if (!board) return <p className="lab-mapa-empty" role="alert">{'error' in parsed ? parsed.error : ''}</p>;
  const chat = board.from_chat ? chats?.find(c => c.id === board.from_chat) : undefined;
  return <div className="lb-root">
    <div className={'lb' + (editable ? ' edit' : '')}>
      <header className="lb-head">
        <h2>{board.title || 'Tablero'}</h2>
        {chat && (onOpenChat ? <button type="button" className="lb-chip" title="Chat donde se armó" onClick={() => onOpenChat(chat.id)}>{chat.title}</button> : <span className="lb-chip" title="Chat donde se armó">{chat.title}</span>)}
        <span className="lb-sp"/>
        {saveError && <span className="lb-note" role="alert">{saveError}</span>}
        {editable && <button type="button" className="lb-add" onClick={() => setAdding(a => !a)}>＋ Pieza</button>}
        <button type="button" className="lb-btn" aria-label="Actualizar todo" title="Actualizar todo" onClick={refreshAll}><RefreshCw size={15}/></button>
      </header>
      <div ref={grid} className="lb-grid">
        {width > 0 && (narrow
          ? <div className="lb-stack">{[...cells].sort((a, b) => a.y - b.y || a.x - b.x).map(c => {
              const p = pieces.find(q => q.id === c.i)!;
              return <div key={c.i} className="lb-cell" style={{ height: c.h * ROW + (c.h - 1) * GAP }}><Card piece={p} state={states[p.id]} now={now} onRetry={() => load(p, true)}/></div>;
            })}</div>
          : <GridLayout width={width} layout={cells} compactor={verticalCompactor}
              gridConfig={{ cols: COLS, rowHeight: ROW, margin: [GAP, GAP], containerPadding: [0, 0], maxRows: Infinity }}
              dragConfig={{ enabled: editable, bounded: false, cancel: 'button, .lb-status, .react-resizable-handle', threshold: 3 }}
              resizeConfig={{ enabled: editable, handles: ['s', 'e', 'se'] }}
              onDragStop={commit}
              onResizeStart={(_l, _o, item) => item && setSizing({ id: item.i, w: item.w, h: item.h })}
              onResize={(_l, _o, item) => item && setSizing({ id: item.i, w: item.w, h: item.h })}
              onResizeStop={commit}>
              {pieces.map(p => <div key={p.id} className="lb-cell"><Card piece={p} state={states[p.id]} now={now} sizeLabel={sizing?.id === p.id ? `${sizing.w} × ${sizing.h}` : undefined} onRetry={() => load(p, true)} onRemove={editable ? () => remove(p.id) : undefined}/></div>)}
            </GridLayout>)}
      </div>
    </div>
    {adding && project && name && <LabBoardLibrary project={project} name={name} symbol={symbol} existing={pieces.map(p => p.id)}
      onClose={() => setAdding(false)} onAdded={() => { setAdding(false); onReload?.(); }}
      onAskChat={chat && onOpenChat ? () => { setAdding(false); onOpenChat(chat.id); } : undefined}/>}
  </div>;
}
