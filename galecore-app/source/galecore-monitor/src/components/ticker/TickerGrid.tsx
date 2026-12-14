import React, { useEffect, useMemo, useRef, useState } from 'react';
import { TickerCard } from './TickerCard';
import { TickerWatchlist } from './TickerWatchlist';
import { useShallow } from 'zustand/react/shallow';
import { useMarketStore } from '../../store/useMarketStore';
import { TickerState } from '../../types/market';
import { fetchMarketDataBatch, fetchPremarketBatch, PremarketQuote } from '../../api/marketdata';
import { etDateParts, etOffsetMinutes } from '../../utils/formatters';
import { regularSessionLabel } from '../../utils/marketSession';
import { useWatchlistColumns } from './watchlistColumns';

interface Props {
  active?: boolean;
  refreshKey?: number;
  layout?: 'cards' | 'list';
  sections?: {label:string; symbols:string[]}[];
  selectedSymbol: string | null;
  onSelect: (symbol: string | null) => void;
  /** Universo a mostrar. Lo pasa la estrategia dueña de la pantalla, desde su propio JSON de
   *  reglas: la grilla no conoce ningún universo por defecto. */
  symbols: string[];
  loading?: boolean;
  error?: string | null;
  /** Card extra al final de la grilla (hoy: el buscador de símbolos de GEX). */
  trailing?: React.ReactNode;
  /** Los que se pueden sacar de la grilla. La grilla no sabe por qué uno lo es y otro no. */
  removableSymbols?: string[];
  onRemoveSymbol?: (symbol: string) => void;
  groupActions?: React.ComponentProps<typeof TickerWatchlist>['groupActions'];
}

const NO_TICKERS: (TickerState | undefined)[] = [];

function needsRestPrice(symbol: string) {
  const ticker = useMarketStore.getState().tickers[symbol];
  return !ticker?.isStreaming || !ticker.lastTradeReceivedAt || Date.now() - ticker.lastTradeReceivedAt.getTime() > 30000;
}

export function applyMarketData(d: { symbol: string; open: number; prevClose?: number; volume: number; last: number; bid: number; ask: number }) {
  const store = useMarketStore.getState();
  store.setOpen(d.symbol, d.open, d.prevClose, d.volume);
  if (Number.isFinite(d.last) && d.last > 0) store.setError(d.symbol, 'price', undefined);
  if (needsRestPrice(d.symbol)) {
    store.updatePrice(d.symbol, { price: d.last, size: 0, timestamp: new Date().toISOString() }, false);
  }
  store.updateQuote(d.symbol, { bidPrice: d.bid, askPrice: d.ask, timestamp: new Date().toISOString() });
}

/** Ventana premarket (04:00–09:30 ET) del día de hoy en ET: el mismo criterio que PremarketMath del servidor. */
export function inPremarketWindowToday(at: Date, now: Date = new Date()): boolean {
  const a = etDateParts(at), n = etDateParts(now);
  if (a[0] !== n[0] || a[1] !== n[1] || a[2] !== n[2]) return false;
  const wall = new Date(at.getTime() + etOffsetMinutes(at) * 60_000);
  const minutes = wall.getUTCHours() * 60 + wall.getUTCMinutes();
  return minutes >= 4 * 60 && minutes < 9 * 60 + 30;
}

interface LiveOverlay { rest?: PremarketQuote; at: number; price: number; out: PremarketQuote }

export function TickerGrid({
  selectedSymbol, onSelect, symbols, loading, error,
  trailing, removableSymbols, onRemoveSymbol, groupActions, sections, layout = 'cards', active = true, refreshKey = 0,
}: Props) {
  // El estado de carga es el de quien pasa el universo — la grilla no lo deriva de ningún store.
  const rulesLoading = loading ?? false;
  const rulesError = error ?? null;
  const { initTicker, setLoading, setError } = useMarketStore.getState();
  // Sólo los símbolos mostrados (y SPY para la sesión): un tick de otro símbolo no re-renderiza la
  // grilla, y oculta no escucha nada; al volver a activarse lee el estado vigente (WS-0070).
  const shown = useMarketStore(useShallow((s) => active
    ? [s.tickers.SPY, ...symbols.map((symbol) => s.tickers[symbol])]
    : NO_TICKERS));
  const tickers: Record<string, TickerState | undefined> = {};
  if (active) { tickers.SPY = shown[0]; symbols.forEach((symbol, i) => { tickers[symbol] = shown[i + 1]; }); }
  /** Qué símbolos ya se pidieron. NO es un booleano de "ya cargué": el universo cambia. */
  const loadedRef   = useRef<Set<string>>(new Set());
  const refreshRef = useRef(refreshKey);
  const pollRef     = useRef<ReturnType<typeof setInterval> | null>(null);
  const [premarket, setPremarket] = useState<Record<string, PremarketQuote>>({});
  const [premarketLoading, setPremarketLoading] = useState(false);
  const [premarketError, setPremarketError] = useState(false);
  const [, setClock] = useState(0);
  useEffect(() => {
    if (!active || layout !== 'list') return;
    const timer = setInterval(() => setClock(value => value + 1), 1000);
    return () => clearInterval(timer);
  }, [active, layout]);
  const sessionTicker = tickers.SPY ?? symbols.map(symbol => tickers[symbol]).find(ticker => ticker?.marketStatusSourceAt);
  const session = regularSessionLabel(new Date(), sessionTicker, !!sessionTicker?.isStreaming);
  // Premarket en vivo (BF-0025): el REST es la base (cierre previo, fecha de sesión) y un TradeETH de hoy,
  // dentro de la ventana y más nuevo que el del REST, lo sobreescribe. Se cachea por símbolo para que una
  // fila sólo reciba un objeto nuevo cuando cambia de verdad (las filas son React.memo).
  const overlayRef = useRef<Record<string, LiveOverlay>>({});
  const premarketLive = useMemo(() => {
    const out: Record<string, PremarketQuote> = {};
    const now = new Date();
    const keys = new Set(Object.keys(premarket));
    symbols.forEach(symbol => keys.add(symbol));
    keys.forEach(symbol => {
      const rest = premarket[symbol];
      const t = tickers[symbol];
      const previousClose = rest?.previousClose;
      if (rest) out[symbol] = rest;
      if (!t?.premarketAt || t.premarketPrice == null || previousClose == null || !(previousClose > 0)) return;
      const restAt = rest?.timestamp ? Date.parse(rest.timestamp) : NaN;
      const at = t.premarketAt.getTime();
      if (!inPremarketWindowToday(t.premarketAt, now) || (Number.isFinite(restAt) && restAt >= at)) return;
      const cached = overlayRef.current[symbol];
      if (cached && cached.rest === rest && cached.at === at && cached.price === t.premarketPrice) { out[symbol] = cached.out; return; }
      const [year, month, day] = etDateParts(t.premarketAt);
      const merged: PremarketQuote = {
        ...rest!, price: t.premarketPrice, timestamp: t.premarketAt.toISOString(),
        changePercent: (t.premarketPrice / previousClose - 1) * 100,
        session: 'premarket', freshness: 'fresh', reason: null,
        sessionDate: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
        source: 'DXLink TradeETH (SignalR)',
      };
      overlayRef.current[symbol] = { rest, at, price: t.premarketPrice, out: merged };
      out[symbol] = merged;
    });
    return out;
  }, [premarket, shown]); // eslint-disable-line react-hooks/exhaustive-deps
  const columns = useWatchlistColumns();
  const showPremarket = !columns.hidden.includes('premarket') && (session === 'Rueda regular cerrada' || session === 'Fuera de rueda regular');

  // Premarket tiene su propia fuente, sesión y frescura, incluso cuando Trade regular sigue conectado.
  useEffect(() => {
    if (!active || layout !== 'list' || !symbols.length || !showPremarket) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      setPremarketLoading(true);
      try {
        const results = await fetchPremarketBatch(symbols);
        if (alive) {
          const [year, month, day] = etDateParts();
          const today = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          setPremarket(previous => Object.fromEntries(results.map(quote => {
            const last = previous[quote.symbol];
            const keep = quote.session === 'unavailable' && quote.reason === 'missing_extended_hours' &&
              last?.session === 'premarket' && last.sessionDate === today;
            return [quote.symbol, keep ? { ...last, freshness: 'stale', reason: 'no_new_execution' } : quote];
          })));
          setPremarketError(false);
        }
      } catch {
        if (alive) setPremarketError(true);
      } finally {
        if (alive) {
          setPremarketLoading(false);
          timer = setTimeout(refresh, 30000);
        }
      }
    };
    refresh();
    return () => { alive = false; clearTimeout(timer); };
  }, [symbols.join(','), active, layout, refreshKey, showPremarket]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Carga inicial por lote, solo del delta ────────────────────────────────
  // El guard era `loadedRef.current` booleano: con la primera lista cargada, cualquier universo
  // posterior entraba y salía sin pedir nada, y sus cards se quedaban en precio 0 hasta que
  // tickeara el socket. Con un universo fijo desde el arranque nunca se notó.
  useEffect(() => {
    if (!active) { loadedRef.current.clear(); return; }
    if (refreshRef.current !== refreshKey) { loadedRef.current.clear(); refreshRef.current = refreshKey; }
    // Lo que ya no se muestra sale del registro: si vuelve, su precio se vuelve a pedir en vez
    // de mostrarse el de la vez anterior. Se recorre con forEach y no con spread porque el
    // target del tsconfig es es5, donde iterar un Set exige downlevelIteration.
    const stillShown = new Set<string>();
    loadedRef.current.forEach((s) => { if (symbols.includes(s)) stillShown.add(s); });
    loadedRef.current = stillShown;

    const pending = symbols.filter((s) => !loadedRef.current.has(s));
    if (!pending.length) return;

    pending.forEach((s) => {
      loadedRef.current.add(s);
      initTicker(s);
      setLoading(s, 'price', true);
    });

    fetchMarketDataBatch(pending)
      .then((results) => {
        results.forEach(applyMarketData);
        pending.filter(s => !results.some(d => d.symbol === s && Number.isFinite(d.last) && d.last > 0)).forEach(s => {
          loadedRef.current.delete(s);
          setError(s, 'price', 'GaleCore no devolvió una cotización válida para este símbolo.');
        });
      })
      .catch((e) => {
        // Un símbolo que falló NO queda marcado como cargado: el próximo intento tiene que
        // volver a pedirlo, o queda en 0 para siempre.
        pending.forEach((s) => {
          loadedRef.current.delete(s);
          setError(s, 'price', e.message);
        });
      })
      .finally(() => {
        pending.forEach((s) => setLoading(s, 'price', false));
      });
  }, [symbols.join(','), active, refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── REST fallback polling (single batch call) ─────────────────────────────
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => {
      if (!pollRef.current) {
        pollRef.current = setInterval(() => {
          const noStream = symbols.filter(needsRestPrice);
          if (!noStream.length) return;
          fetchMarketDataBatch(noStream)
            .then((results) => {
              results.forEach(applyMarketData);
              noStream.filter(s => !results.some(d => d.symbol === s && Number.isFinite(d.last) && d.last > 0)).forEach(s => {
                useMarketStore.getState().setError(s, 'price', 'GaleCore no devolvió una cotización válida para este símbolo.');
              });
            })
            .catch(e => noStream.forEach(s => useMarketStore.getState().setError(s, 'price', e.message)));
        }, 30000);
      }
    }, 10000);
    return () => {
      clearTimeout(timer);
      if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
    };
  }, [symbols.join(','), active]); // eslint-disable-line react-hooks/exhaustive-deps

  if (rulesLoading) {
    return (
      <div className="p-4 text-xs" style={{ color: 'var(--text-muted)' }}>
        Cargando tickers…
      </div>
    );
  }

  if (rulesError) {
    return (
      <div className="p-4 text-xs" style={{ color: 'var(--red-gc)' }}>
        Error cargando reglas: {rulesError}
      </div>
    );
  }

  // Sin universo, la grilla igual se dibuja si hay card extra: el buscador es justamente lo que
  // permite salir de un universo vacío.
  if (!symbols.length && !trailing && !sections?.length) {
    return (
      <div className="p-4 text-xs" style={{ color: 'var(--text-muted)' }}>
        No hay tickers configurados
      </div>
    );
  }

  if (layout === 'list') return <>
    <TickerWatchlist sections={sections} showPremarket={showPremarket} hiddenColumns={columns.hidden} premarket={premarketLive} premarketLoading={premarketLoading} premarketError={premarketError} tickers={symbols.map(symbol => tickers[symbol] ?? {
      symbol, price: 0, open: 0, bid: 0, ask: 0, lastUpdate: null, isStreaming: false,
      loading: { price: true, ivRank: true, iv: true, gex: false }, error: {},
    })} selectedSymbol={selectedSymbol} onSelect={onSelect}
      removableSymbols={removableSymbols} onRemoveSymbol={onRemoveSymbol} groupActions={groupActions} />
    {trailing}
  </>;

  return (
    <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))' }}>
      {symbols.map((symbol) => {
        const tickerState = tickers[symbol] ?? {
          symbol, price: 0, open: 0, bid: 0, ask: 0,
          lastUpdate: null, isStreaming: false,
          loading: { price: true, ivRank: true, iv: true, gex: false },
          error: {},
        };
        return (
          <TickerCard
            key={symbol}
            ticker={tickerState}
            selected={selectedSymbol === symbol}
            onClick={() => onSelect(selectedSymbol === symbol ? null : symbol)}
            onRemove={removableSymbols?.includes(symbol) && onRemoveSymbol
              ? () => onRemoveSymbol(symbol)
              : undefined}
          />
        );
      })}
      {trailing}
    </div>
  );
}
