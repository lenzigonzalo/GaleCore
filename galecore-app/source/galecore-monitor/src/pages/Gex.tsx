import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useOfferRefs, visto } from '../components/lab/chatRefs';
import { createPortal } from 'react-dom';
import { RefreshCw, Crosshair, Link2, PanelRight } from 'lucide-react';
import { MarketWatchlist } from '../components/ticker/MarketWatchlist';
import { TickerGrid, applyMarketData } from '../components/ticker/TickerGrid';
import { SymbolSearchCard } from '../components/ticker/SymbolSearchCard';
import './MarketIndicators.css';
import { DetailsPanel } from '../components/gex/DetailsPanel';
import { ExpiryPicker } from '../components/gex/ExpiryPicker';
import { VolSmile } from '../components/gex/VolSmile';
import { ExpiryEngine } from '../components/gex/ExpiryEngine';
import { fetchMarketDataBatch, fetchMarketSummary, MarketSummary } from '../api/marketdata';
import { GexChart } from '../components/chart/GexChart';
import { CHART_LAYERS, LayersMenu, positionLevels, useChartLayers } from '../components/chart/chartLayers';
import { fetchAccountOverview, PositionLine } from '../api/account';
import { useWatches, watchLabel } from '../api/watches';
import { useVigilando } from '../api/vigilando';
import { useOperations } from '../api/operations';
import { useSymbolShadow } from '../api/chartShadow';
import { upcomingEvents, useChartEvents } from '../api/chartEvents';
import { ChartPanel } from '../components/chart/ChartPanel';
import { TRADE_SYMBOL } from '../api/hilo';
import { InstrumentLinksPanel } from '../components/chart/InstrumentLinksPanel';
import { eventMarks, operationMarks, shadowMarks, watchMarks } from '../components/chart/chartMarks';
import { Attachment, matchAttachments } from '../components/chart/panelMatch';
import { StrategyOffPanel } from '../components/common/StrategyOffPanel';
import { ReferencesModal } from '../components/common/ReferencesModal';
import { getStrategyReference } from '../components/strategy/strategyReferences';
import { GEX_SWITCH_ENDPOINT, fetchGexScope } from '../api/gex';
import { useGexStore } from '../store/useGexStore';
import { useMarketStore } from '../store/useMarketStore';
import { useAppConfigStore, useSwitchEndpoint } from '../store/useAppConfigStore';
import { useSwitchEnabled, useStrategySwitchStore } from '../store/useStrategySwitchStore';
import { ConnectionStatus } from '../socket/useMarketSocket';
import {
  GexChartData, GexExpiryApi, GexScopeApi, GexStrikeApi, GLOBAL_SCOPE,
} from '../types/gex';
import { calcChange, etDateParts, fmtChangePct, fmtQuote, fmtTime, isStale } from '../utils/formatters';
import { setVisibleInterval } from '../utils/visibleInterval';

// Fallback si el JSON no declara refresh_seconds. Los barridos se serializan en el backend, así que
// lo que manda es recorrer el universo entero (~383s medidos con 4 símbolos), no un barrido suelto.
const DEFAULT_REFRESH_SECONDS = 600;

const GEX_REF = getStrategyReference('gex');

/** Temporalidades de las velas: cuántos días pide cada una y el bucket de la vela en vivo. 1h toma los valores del JSON. */
const INTERVALS = [
  { id: '5m', label: '5m', seconds: 300, fromDays: 3, limit: 400 },
  { id: '15m', label: '15m', seconds: 900, fromDays: 10, limit: 400 },
  { id: '1h', label: '1h', seconds: 3600, fromDays: 30, limit: 0 },
  { id: '1d', label: '1D', seconds: 86400, fromDays: 400, limit: 300 },
] as const;
type IntervalId = typeof INTERVALS[number]['id'];
const INTERVAL_KEY = 'galecore:market:interval';
function readInterval(): IntervalId {
  try { const v = localStorage.getItem(INTERVAL_KEY); if (INTERVALS.some(i => i.id === v)) return v as IntervalId; } catch { /* sin almacenamiento */ }
  return '1h';
}

/** Strikes de la API al shape que dibuja GexChart. Igual para un vencimiento y para el agregado. */
function toChartStrikes(strikes: GexStrikeApi[]) {
  return strikes.map((s) => ({
    strike: s.strike,
    callGex: s.callGEX,
    putGex: s.putGEX,
    netGex: s.netGEX,
    callOI: s.callOI,
    putOI: s.putOI,
    callDelta: s.callDelta,
    putDelta: s.putDelta,
  }));
}

/** Un vencimiento en el shape que dibuja GexChart. */
function toChartData(symbol: string, spot: number, expiry: GexExpiryApi | null): GexChartData | null {
  if (!expiry) return null;
  return {
    symbol,
    spot,
    dte: expiry.dte,
    expiration: expiry.expiration,
    zeroGammaLevel: expiry.gammaZeroLevel ?? 0,
    netGex: expiry.netGex,
    callWall: expiry.callWall ?? 0,
    putWall: expiry.putWall ?? 0,
    callBand: expiry.callBand,
    putBand: expiry.putBand,
    expectedMove: expiry.expectedMove,
    strikes: toChartStrikes(expiry.strikes),
  };
}

/**
 * El agregado de toda la cadena en el mismo shape. ZGL y muros ya vienen calculados sobre los
 * strikes agregados, así que el gráfico no hace nada distinto: dibuja otro scope.
 *
 * `dte: 0` y `expiration: GLOBAL_SCOPE` son relleno del contrato — el agregado no tiene ninguno de
 * los dos. Nadie los lee: `expiration` no se usa en el chart, y `dte` solo entra en las bandas
 * ±1σ/±2σ, que en global no se dibujan porque no hay IV ATM que las alimente.
 *
 * **El sombreado de la banda va en null**, por lo mismo que el expected move: su ancho es una
 * fracción del EM y el agregado no tiene un `t`. El muro sí sale, porque el argmax es un máximo
 * sobre strikes y no necesita EM.
 */
function globalToChartData(symbol: string, spot: number, global: GexScopeApi): GexChartData | null {
  if (!global.strikes.length) return null;
  return {
    symbol,
    spot,
    dte: 0,
    expiration: GLOBAL_SCOPE,
    zeroGammaLevel: global.gammaZeroLevel ?? 0,
    netGex: global.netGex,
    callWall: global.callWall ?? 0,
    putWall: global.putWall ?? 0,
    callBand: null,
    putBand: null,
    expectedMove: null,
    strikes: toChartStrikes(global.strikes),
  };
}

/**
 * Mercado — indicadores informativos con un símbolo activo y lectura del JSON GEX:
 * cards del universo, cuadro Details (checks + diagnóstico, sin microestructura) con el GEX GLOBAL,
 * y el cuadro Graph con la cadena por vencimiento. No calcula ni muestra setup candidato.
 */
export type MarketIndicator = 'price' | 'metrics';

interface GexProps {
  subscribeSymbol: (symbol: string) => void;
  unsubscribeSymbol: (symbol: string) => void;
  socketStatus: ConnectionStatus;
  externalWatchlist?: boolean;
  compact?: boolean;
  indicator?: MarketIndicator;
  onIndicatorChange?: (indicator: MarketIndicator) => void;
  /** Sin Métricas (pestaña de gráfico del Lab): sólo Precio, sin selector y sin portal al header global. */
  hideMetrics?: boolean;
  /** Sólo el gráfico de una pestaña del Lab (WS-0107): el panel «En este gráfico» y lo que sabe del proyecto activo. */
  lab?: LabChartContext;
  /** Mercado (WS-0144): el panel «Vínculos» del símbolo y cómo abrir cada cosa que lista. */
  links?: InstrumentLinksNav;
}

export interface InstrumentLinksNav {
  onProject: (project: string) => void;
  onStrategy: (project: string, strategy: string) => void;
  onAgent: (project: string, agent: string) => void;
  /** Abrir Trade: sólo para el símbolo que se opera ahí. */ onTrade?: () => void;
}
/** El panel «Vínculos» queda abierto al ir a un proyecto y volver (sesión de esta pestaña del navegador). */
const LINKS_KEY = 'galecore:market:links';
const readLinksOpen = () => { try { return sessionStorage.getItem(LINKS_KEY) === '1'; } catch { return false; } };

/** Lo que el Lab le da al gráfico de un símbolo: los chats y archivos del proyecto y cómo abrirlos. */
export interface LabChartContext {
  chats: { id: string; title: string }[];
  files: { path: string; name: string; title?: string }[];
  onOpenChat: (id: string, project?: string) => void;
  onOpenFile: (path: string) => void;
  /** Abre la ficha de una vigilancia (regla o `agent:<key>`). */
  onOpenVigil: (id: string) => void;
}

/** Hoy (hora de Nueva York) como AAAA-MM-DD. */
const todayIso = () => { const [y, m, d] = etDateParts(); return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; };

export function Gex({ subscribeSymbol, unsubscribeSymbol, socketStatus, externalWatchlist = false, compact = false, indicator: controlledIndicator, onIndicatorChange, hideMetrics = false, lab, links }: GexProps) {
  const {
    tickers, display, rulesLoading, rulesError, loadRules,
    cache, loading, error, errorCode, selectedExpiry, fetchGex, selectExpiry,
    adHocSearch, adHocSymbols, pinAdHoc, unpinAdHoc, selectedSymbol, setSelectedSymbol,
  } = useGexStore();

  const platformTickers = useAppConfigStore((s) => s.tickers);

  // El switch es el mismo que muestra la card de GEX en Main: mismo endpoint, mismo store.
  const switchEndpoint = useSwitchEndpoint('gex', GEX_SWITCH_ENDPOINT);
  const switchEnabled = useSwitchEnabled(switchEndpoint);
  // Mercado puede ser lo primero que se abre: sin leer el switch acá quedaba «desconocido» y no se pedía nada.
  const readSwitch = useStrategySwitchStore((s) => s.read);
  useEffect(() => { readSwitch(switchEndpoint); }, [readSwitch, switchEndpoint]);

  const [refOpen, setRefOpen] = useState(false);
  const [localIndicator, setLocalIndicator] = useState<MarketIndicator>('price');
  const layers = useChartLayers(CHART_LAYERS);
  const gexLayerOn = CHART_LAYERS.some(l => l.needsGex && layers.on[l.id]);
  // Owner 06/11: vencimientos y zona gamma son de las barras por strike; sin ellas no ocupan lugar.
  const barsOn = !!layers.on.bars;
  useEffect(() => { setAlineado(barsOn); }, [barsOn]);
  const [intervalId, setIntervalId] = useState<IntervalId>(readInterval);
  const interval = INTERVALS.find(i => i.id === intervalId)!;
  const pickInterval = (id: IntervalId) => { setIntervalId(id); try { localStorage.setItem(INTERVAL_KEY, id); } catch { /* sin almacenamiento */ } };
  // Posiciones reales (API de la cuenta, la misma de Inicio). Sin cuenta vinculada no se dibuja nada.
  const [positions, setPositions] = useState<PositionLine[]>([]);
  useEffect(() => { fetchAccountOverview().then(o => setPositions(o.positions ?? [])).catch(() => setPositions([])); }, []);
  // Una preferencia vieja 'iv' (la pestaña Volatilidad ya no existe) cae a Métricas.
  const rawIndicator = controlledIndicator ?? localIndicator;
  const indicator: MarketIndicator = hideMetrics ? 'price' : (rawIndicator as string) === 'iv' ? 'metrics' : rawIndicator;
  const setIndicator = onIndicatorChange ?? setLocalIndicator;
  // Como el Lab con Chat/Archivos/Shell: las pestañas van en la barra superior global (si no existe, quedan en su lugar).
  const [headerHost, setHeaderHost] = useState<HTMLElement | null>(null);
  useEffect(() => { setHeaderHost(hideMetrics ? null : document.getElementById('workspace-header-slot')); }, [hideMetrics]);

  // El universo del JSON más lo que el operador pineó con el buscador. Los ad-hoc van al final y no
  // se mezclan con los declarados: son de esta sesión y de esta persona.
  const gridSymbols = useMemo(
    () => [...tickers, ...adHocSymbols],
    [tickers, adHocSymbols],
  );

  const active = selectedSymbol ?? tickers[0] ?? null;
  const { watches, remove: removeWatch } = useWatches(active);
  const posLevels = useMemo(() => (active ? positionLevels(positions, active) : []), [positions, active]);
  // WS-0107: marcas sobre el precio y panel «En este gráfico». Lo que nadie mira (capa apagada y panel plegado) no se pide.
  const [panelOpen, setPanelOpen] = useState(false);
  const [linksOpen, setLinksOpen] = useState(readLinksOpen);
  const toggleLinks = () => setLinksOpen(open => { try { sessionStorage.setItem(LINKS_KEY, open ? '0' : '1'); } catch { /* sin almacenamiento */ } return !open; });
  const watching = !!lab && panelOpen;
  const { operations, remove: removeOperation } = useOperations(active, !!layers.on.operations || watching);
  const shadow = useSymbolShadow(active, !!layers.on.shadow || watching);
  const vigilando = useVigilando(layers.on.alerts || watching ? active : null);
  const chartEvents = useChartEvents(active, !!layers.on.earnings || !!layers.on.macro || watching);
  const marks = useMemo(() => {
    const events = eventMarks(chartEvents);
    return {
      operation: operationMarks(operations),
      shadow: active ? shadowMarks(shadow.positions, active, shadow.names) : [],
      earnings: events.filter(m => m.kind === 'earnings'),
      macro: events.filter(m => m.kind === 'macro'),
      watch: watchMarks(vigilando.items),
    };
  }, [operations, shadow, chartEvents, active, vigilando.items]);
  // Lo que el encuadre deja a la vista además de las velas: avisos y posiciones, si su capa está prendida.
  const extraLevels = useMemo(() => [
    ...(layers.on.alerts ? watches.map(w => w.threshold) : []),
    ...(layers.on.positions ? posLevels.filter(l => l.main).map(l => l.price) : []),
  ], [layers.on.alerts, layers.on.positions, watches, posLevels]);
  const isAdHoc = !!active && adHocSymbols.includes(active);

  const ticker = useMarketStore((s) => (active ? s.tickers[active] : undefined));
  const intervalRef = useRef<(() => void) | null>(null);
  /**
   * El botón «Encuadrar»: ON fija el eje de precio en la zona gamma. Va prendido mientras la capa
   * «Barras por strike» está prendida. Vive acá y no en el gráfico porque éste se remonta por símbolo.
   */
  const [alineado, setAlineado] = useState(false);
  /** Vencimientos que se comparan con el elegido (sus muros van como líneas). Es del símbolo: se vacía al cambiar. */
  const [compare, setCompare] = useState<string[]>([]);
  useEffect(() => { setCompare([]); }, [selectedSymbol]);
  // Contexto del chat (chatRefs, WS-0107/0118): el gráfico ofrece el símbolo con su período, las capas a la vista y lo
  // que se comparaba. No se pega solo a ningún chat: el trader lo suma con el «+» de la caja.
  const capas = CHART_LAYERS.filter(l => layers.on[l.id]).map(l => l.name);
  useOfferRefs(lab ? 'grafico:' + (active ?? '') : 'mercado', active ? [{ id: `grafico:${active}:${interval.id}`, kind: 'gráfico', label: `${active} · ${interval.label}`, at: visto(),
    summary: [`velas de ${interval.label} de los últimos ${interval.fromDays} días`,
      capas.length ? `capas a la vista: ${capas.join(', ')}` : '', compare.length ? `vencimientos comparados: ${compare.join(', ')}` : ''].filter(Boolean).join(' · '),
    tools: [`galecore get market_data.candles --symbol ${active} --param interval=${interval.id}`, `galecore get market_data.quote --symbol ${active}`, `galecore get compute.gex_analysis --symbol ${active}`] }] : []);

  useEffect(() => { if (!useGexStore.getState().rules) loadRules(); }, [loadRules]);

  // Suscribir al hub el DELTA del universo de GEX: los símbolos de su JSON que la plataforma no
  // streamea. App ya suscribe universe.tickers del config de app (SPY/QQQ); acá completamos el resto
  // (AAPL, SKM…) para que sus cards tengan precio/quote/estado de mercado en vivo, no solo el REST
  // inicial. Se excluye lo que ya suscribe la plataforma para no desuscribírselo al salir de la
  // pestaña: la conexión del hub es única y compartida con Monitor/RPF/Home.
  //
  // Gateado por el switch: en OFF la estrategia no puede seguir ocupando el hub con símbolos que
  // solo ella necesita. Apagarla tiene que apagar TODA su actividad, no solo el barrido.
  // Incluye a los ad-hoc: un símbolo pineado tiene que tener precio en vivo como cualquier otro, y
  // al despinearlo el cleanup lo desuscribe.
  const extraTickersKey = gridSymbols.filter((s) => !platformTickers.includes(s)).join(',');
  useEffect(() => {
    if (externalWatchlist || socketStatus !== 'connected' || !switchEnabled) return;
    const extras = extraTickersKey ? extraTickersKey.split(',') : [];
    extras.forEach(subscribeSymbol);
    return () => extras.forEach(unsubscribeSymbol);
  }, [externalWatchlist, extraTickersKey, socketStatus, switchEnabled, subscribeSymbol, unsubscribeSymbol]);

  // Carga inicial + auto-refresh del símbolo activo. El período sale del JSON (display_config).
  // Con el switch en OFF no se programa nada: el backend igual rechazaría el barrido, pero pedirlo
  // sería ruido. Se hace una sola lectura para traer el dato congelado a la pantalla.
  const refreshSeconds = display?.refresh_seconds ?? DEFAULT_REFRESH_SECONDS;

  // El símbolo ad-hoc no entra al intervalo: lo declara `ad_hoc_search.auto_refresh`, y no es una
  // preferencia de UI. Los barridos se serializan en un semáforo del backend y recorrer el universo
  // ya toma minutos, así que un símbolo de paso que se refresca solo entra a esa misma ronda.
  // El primer barrido sí sale: elegirlo en el buscador ES el acto manual.
  const autoRefresh = !isAdHoc || (adHocSearch?.auto_refresh ?? false);

  useEffect(() => {
    // En OFF no se pide NADA, ni siquiera la lectura inicial: antes se hacía un fetch para traer el
    // dato congelado a pantalla, pero con la pantalla reducida al cartel de apagado ese dato no se
    // muestra en ningún lado. Era una request al backend cuyo resultado nadie miraba.
    if (!active || !switchEnabled) return;
    if (!cache[active]) fetchGex(active);
    if (!autoRefresh) return;

    intervalRef.current = setVisibleInterval(() => fetchGex(active), refreshSeconds * 1000);
    return () => { intervalRef.current?.(); };
  }, [active, refreshSeconds, switchEnabled, autoRefresh]); // eslint-disable-line react-hooks/exhaustive-deps

  const entry = active ? cache[active] : undefined;
  const data = entry?.data ?? null;
  const isLoading = active ? loading[active] ?? false : false;
  const err = active ? error[active] ?? null : null;
  // 409 con code: el símbolo existe pero no se puede barrer. Es una respuesta, no una avería.
  const chainMissing = (active ? errorCode[active] : null) === 'option_chain_not_found';

  const expiries = useMemo(() => data?.gex.byExpiry ?? [], [data]);
  // Sin elección explícita manda el más cercano — que en día hábil es el 0DTE. El agregado global
  // NO es el default: es una lectura distinta (sin vencimiento, sin DTE) y se pide a mano.
  // Si el elegido ya no está en la cadena (p. ej. el 0DTE después del cierre), pasa al más cercano.
  const picked = active ? selectedExpiry[active] : null;
  const activeExpiration = picked && (picked === GLOBAL_SCOPE || expiries.some((e) => e.expiration === picked))
    ? picked
    : expiries[0]?.expiration ?? null;
  const isGlobalScope = activeExpiration === GLOBAL_SCOPE;
  const activeExpiry = useMemo(
    () => (isGlobalScope ? null : expiries.find((e) => e.expiration === activeExpiration) ?? null),
    [expiries, activeExpiration, isGlobalScope],
  );

  // Vencimientos elegidos (principal + comparados). Con más de uno, la API calcula muros y ZGL de la
  // selección sobre el último barrido (Gex/Scope); el front sólo los dibuja.
  const chosenKey = !active || isGlobalScope || !activeExpiration
    ? ''
    : expiries.filter((e) => e.expiration === activeExpiration || compare.includes(e.expiration)).map((e) => e.expiration).join(',');
  const multiSelection = chosenKey.includes(',');
  const [scopeResult, setScopeResult] = useState<{ key: string; scope: GexScopeApi } | null>(null);
  const scopeStamp = data?.timestamp;
  useEffect(() => {
    if (!active || !multiSelection) return;
    const key = `${active}|${chosenKey}`;
    let cancelled = false;
    fetchGexScope(active, chosenKey.split(','))
      .then((scope) => { if (!cancelled) setScopeResult({ key, scope }); })
      .catch(() => { if (!cancelled) setScopeResult(null); });
    return () => { cancelled = true; };
  }, [active, chosenKey, multiSelection, scopeStamp]);
  const selScope = multiSelection && active && scopeResult?.key === `${active}|${chosenKey}` ? scopeResult.scope : null;

  // Memoizado: sin esto el objeto se rehace en CADA render de la pantalla —o sea con cada tick de
  // precio— y el gráfico lo ve como datos nuevos. El encuadre del eje cuelga de ese cambio, así que
  // se recalculaba varias veces por segundo y le peleaba la escala al operador mientras la movía.
  const chartData = useMemo(() => {
    if (!active || !data) return null;
    if (isGlobalScope) return globalToChartData(active, data.spotPrice ?? 0, data.gex.global);
    const main = toChartData(active, data.spotPrice ?? 0, activeExpiry);
    if (!main) return null;
    // Con varios vencimientos elegidos, UN solo par de muros y UN ZGL: los de la selección (API).
    // Mientras carga o si falla, quedan los del principal.
    return selScope
      ? { ...main, callWall: selScope.callWall ?? 0, putWall: selScope.putWall ?? 0, zeroGammaLevel: selScope.gammaZeroLevel ?? 0 }
      : main;
  }, [active, data, isGlobalScope, activeExpiry, selScope]);

  // IV del vencimiento seleccionado, anualizada en % — alimenta las bandas ±1σ/±2σ del gráfico.
  // En global queda undefined y las bandas no se dibujan: el agregado no tiene IV ATM (ni un solo
  // vencimiento del que sacarla), y tomar la del más cercano sería mostrar otro scope.
  const iv30 = activeExpiry?.atmIv != null ? activeExpiry.atmIv * 100 : undefined;

  // Un vencimiento sin Greeks no aporta al agregado: el GEX da más chico sin que se note.
  const partialScan = !!data
    && data.gex.global.expirationsRequested > data.gex.global.expirationsIncluded;

  // Switch en OFF: lo que se ve es el último barrido y nadie lo va a actualizar. Se marca con la
  // hora del dato para que no se lea como vigente.
  const frozen = switchEnabled === false || !!data?.frozen;

  const updated = entry?.updatedAt ?? null;
  // El amarillo de "dato viejo" mide contra la cadencia del auto-refresh. Para un símbolo que nadie
  // va a refrescar, envejecer es el estado normal y no una anomalía: en vez del amarillo lleva la
  // etiqueta MANUAL, que dice por qué la hora no se mueve.
  const stale = autoRefresh && isStale(updated, refreshSeconds * 1000 * 1.5);

  const hasPrice = !!ticker && Number.isFinite(ticker.price) && ticker.price > 0 && !ticker.error.price;
  // Variación, volumen, máximo y mínimo del día: los calcula la API con las velas diarias (el socket sólo trae precio).
  const [summary, setSummary] = useState<MarketSummary | null>(null);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    setSummary(null);
    const load = () => fetchMarketSummary(active).then(s => { if (alive) setSummary(s); }).catch(() => {});
    load();
    const stop = setVisibleInterval(load, 30_000);
    return () => { alive = false; stop(); };
  }, [active]);
  // El cierre anterior de la cotización, una vez por símbolo si todavía no está (el watchlist ya lo trae de los suyos).
  useEffect(() => {
    if (!active || useMarketStore.getState().tickers[active]?.prevClose) return;
    let alive = true;
    fetchMarketDataBatch([active]).then(r => { if (alive) r.forEach(applyMarketData); }).catch(() => undefined);
    return () => { alive = false; };
  }, [active]);
  // Fuera de la sesión regular el número grande es el cierre de la API (el mismo dato que el %), no el último trade del socket.
  const closedLast = summary && summary.sessionOpen === false && summary.last != null ? summary.last : null;
  // Owner 08/12: la variación sigue al precio en vivo contra el cierre anterior de la cotización (el mismo que usa el
  // watchlist); el del resumen sale de la vela diaria y puede diferir. Sin cotización, la del resumen.
  const shownLast = closedLast ?? (hasPrice ? ticker!.price : null);
  const prevClose = ticker?.prevClose && ticker.prevClose > 0 ? ticker.prevClose : summary?.prevClose ?? null;
  const change = shownLast != null && prevClose ? calcChange(shownLast, prevClose)
    : summary?.change != null && summary.changePct != null ? { abs: summary.change, pct: summary.changePct } : null;
  const volume = summary?.volume != null ? (summary.volume >= 1e6 ? `${(summary.volume / 1e6).toLocaleString('es-AR', { maximumFractionDigits: 1 })} M` : summary.volume.toLocaleString('es-AR')) : '—';
  // Owner 06/11: las métricas de precio y gamma van en su pestaña (Métricas); Volatilidad conserva su franja.
  const quoteTitle = [
    summary?.high != null && `Máx. ${fmtQuote(summary.high)}`,
    summary?.low != null && `Mín. ${fmtQuote(summary.low)}`,
    prevClose != null && `Cierre anterior ${fmtQuote(prevClose)}`,
    ticker?.lastUpdate ? `Actualizado ${fmtTime(ticker.lastUpdate)} ET` : 'Sin cotización',
  ].filter(Boolean).join(' · ');
  const refreshTitle = frozen
    ? 'Barrido detenido: prendé la estrategia para rebarrer'
    : ['Rebarrer la cadena',
      data && `${data.gex.global.expirationsIncluded} vtos${data.gex.config.maxDte != null ? ` ≤ ${data.gex.config.maxDte} DTE` : ''}`,
      updated && `Último barrido ${fmtTime(updated)}`].filter(Boolean).join(' · ');

  if (rulesLoading) {
    return <div className="p-4 text-xs" style={{ color: 'var(--text-muted)' }}>Cargando reglas de GEX…</div>;
  }
  if (rulesError) {
    return <div className="p-4 text-xs" style={{ color: 'var(--red-gc)' }}>Error cargando reglas de GEX: {rulesError}</div>;
  }

  const errorLine = active && err && (
    /* El símbolo sin cadena no es una avería: se dice con el texto de la API y sin el rojo de error. */
    <p className={chainMissing ? 'market-metrics-note' : 'market-metrics-error'}>
      {chainMissing ? err : `No se pudo leer la cadena de opciones: ${err}`}
    </p>
  );

  const actions = active && (
    <div className="market-metrics-actions">
      {indicator === 'price' && (
        <div className="market-interval" role="group" aria-label="Velas">
          {INTERVALS.map(i => <button key={i.id} type="button" aria-pressed={intervalId === i.id} onClick={() => pickInterval(i.id)}>{i.label}</button>)}
        </div>
      )}
      {frozen && <span className="market-badge market-badge-red" title={updated ? `Último barrido: ${fmtTime(updated)}` : 'Sin barrido en esta sesión'}>Detenido</span>}
      {isAdHoc && !frozen && <span className="market-badge" title="Símbolo pineado con el buscador: no entra al auto-refresh del universo. Se rebarre con Actualizar.">Manual</span>}
      {partialScan && <span className="market-badge market-badge-yellow tabular-nums" title={`Faltaron ${(data!.gex.global.expirationsRequested - data!.gex.global.expirationsIncluded)} vencimientos · cobertura ${data!.gex.global.coveragePct}% de los símbolos`}>Parcial {data!.gex.global.expirationsIncluded}/{data!.gex.global.expirationsRequested}</span>}
      {indicator === 'price' && gexLayerOn && isLoading && !data && <span className="market-toolbar-note"><span className="spinner" /> Barriendo la cadena…</span>}
      {indicator === 'price' && barsOn && expiries.length > 0 && (
        <ExpiryPicker expiries={expiries} selected={activeExpiration}
          onSelect={(scope) => selectExpiry(active, scope)} compared={compare} onCompare={setCompare}
          globalNetGex={data?.gex.global.netGex} maxDte={data?.gex.config.maxDte}
          engine={<ExpiryEngine
            scope={isGlobalScope && data
              ? { kind: 'global', global: data.gex.global, maxDte: data.gex.config.maxDte ?? null }
              : selScope
                ? { kind: 'selection', selection: selScope, requested: chosenKey.split(',').length }
                : { kind: 'expiry', expiry: activeExpiry }}
            label={display?.expiry_engine?.label}
          />} />
      )}
      {/* La mira: fija el eje en la zona gamma; se suelta sola al arrastrar la escala de precio. */}
      {indicator === 'price' && barsOn && (
        <button onClick={() => setAlineado(v => !v)} disabled={!chartData} className="btn market-frame-btn market-icon-btn" aria-pressed={alineado}
          aria-label="Encuadrar zona gamma" title={alineado ? 'Zona gamma encuadrada — clic para soltar' : 'Encuadrar la escala en la zona gamma'}>
          <Crosshair size={14} />
        </button>
      )}
      {lab && indicator === 'price' && (
        <button type="button" className="btn market-icon-btn" aria-pressed={panelOpen} aria-label="En este gráfico" title="En este gráfico"
          onClick={() => setPanelOpen(v => !v)}><PanelRight size={14} /></button>
      )}
      {links && indicator === 'price' && (
        <button type="button" className="btn market-icon-btn" aria-pressed={linksOpen} aria-label="Vínculos" title="Vínculos: exposición, proyectos, estrategias y agentes"
          onClick={toggleLinks}><Link2 size={14} /></button>
      )}
      {indicator === 'price' && (
        <LayersMenu defs={CHART_LAYERS} on={layers.on} onToggle={layers.toggle}
          panel={{ alerts: watches.map(w => ({ id: w.id, label: watchLabel(w), onRemove: () => removeWatch(w.id) })) }} />
      )}
      <button onClick={() => fetchGex(active, true)} disabled={isLoading || frozen} className="btn market-icon-btn" title={refreshTitle} aria-label="Actualizar"
        style={{ ...(frozen ? { opacity: 0.45, cursor: 'default' } : null), ...(stale ? { color: 'var(--yellow-gc)' } : null) }}>
        <RefreshCw size={14} className={isLoading ? 'animate-spin' : ''} />
      </button>
    </div>
  );

  const indicatorTabs = <nav className={'market-indicator-tabs' + (headerHost ? ' in-global-header' : '')} aria-label="Indicadores de mercado">{([{ id: 'price', label: 'Precio' }, { id: 'metrics', label: 'Métricas' }] as const).map(item => <button key={item.id} aria-pressed={indicator === item.id} onClick={() => setIndicator(item.id)}>{item.label}</button>)}</nav>;
  const renderedTabs = headerHost ? createPortal(indicatorTabs, headerHost) : indicatorTabs;

  return (
    <div className={'market-workspace' + (compact ? ' market-workspace-compact' : '')}><div className="market-analysis">
      <header className="market-symbol-header">
        <div className="market-symbol-price">
          <span className="market-active-symbol">{active || 'Mercado'}</span>
          <strong>{fmtQuote(shownLast)}</strong>
          <span className={change && change.abs !== 0 ? (change.abs > 0 ? 'market-up' : 'market-down') : 'market-neutral'}
            title={change ? `${fmtQuote(change.abs, 2, true)} en el día` : undefined}>{change ? fmtChangePct(change.pct) : ''}</span>
          {summary?.extendedLast != null && (
            <span className={'market-extended ' + (summary.extendedChange ? (summary.extendedChange > 0 ? 'market-up' : 'market-down') : 'market-neutral')}
              title={`${summary.extendedSession === 'premarket' ? 'Pre-market' : 'After-hours'}${summary.extendedAt ? ` · ${fmtTime(new Date(summary.extendedAt))} ET` : ''}`}>
              Fuera de hora {fmtQuote(summary.extendedLast)}{summary.extendedChangePct != null ? ` ${fmtChangePct(summary.extendedChangePct)}` : ''}
            </span>
          )}
          <span className="market-quote-detail" title={quoteTitle}>
            <span>Bid <b>{ticker?.bid && ticker.bid > 0 ? fmtQuote(ticker.bid) : '—'}</b></span>
            <span>Ask <b>{ticker?.ask && ticker.ask > 0 ? fmtQuote(ticker.ask) : '—'}</b></span>
            <span>Vol <b>{volume}</b></span>
          </span>
        </div>
        {/* Owner 17/10: el ON/OFF del barrido pasó a Configuración → Plataforma. */}
        {!hideMetrics && renderedTabs}
        {switchEnabled !== false && actions}
        {ticker?.error.price && <p className="market-price-error" role="status">{ticker.error.price}</p>}
      </header>

      {GEX_REF && (
        <ReferencesModal
          open={refOpen}
          onClose={() => setRefOpen(false)}
          title="Qué es cada indicador"
          accentColor={GEX_REF.accentColor}
          definitions={GEX_REF.definitions}
          fetchJson={GEX_REF.fetchJson}
        />
      )}

      {/* Switch en OFF: la pantalla se reduce al encabezado y un cartel. Cortar el árbol acá apaga
          actividad real, no solo píxeles — TickerGrid hace su propio polling REST de respaldo y el
          gráfico mantiene series vivas. Mostrar el último barrido "congelado" era peor: un panel
          lleno de números se lee como vigente aunque diga que no lo está. */}
      {switchEnabled === false && (!externalWatchlist || indicator !== 'price') ? (
        <div className="px-3">
          <StrategyOffPanel detail={externalWatchlist ? "Barrido GEX apagado. La watchlist mantiene sus cotizaciones; Gamma Exposure no se actualiza hasta activar el barrido." : "Apagada para TODA la plataforma: no se barre la cadena, no se toca DXLink ni a pedido, y no se suscribe ningun simbolo propio de la estrategia. El estado se guarda, asi que un reinicio no la vuelve a prender sola."} />
        </div>
      ) : (
      <>
      {active && (
        <>
          {errorLine}

          {indicator === 'price' && <section className="market-price-panel" aria-label="Gráfico de precio">
            <div className="market-chart-body">
              <div className="market-price-chart"><GexChart key={'price-' + active} readable symbol={active}
                alertLevels={watches.map(w => ({ id: w.id, price: w.threshold, label: `Aviso ${watchLabel(w)}` }))}
                currentPrice={hasPrice ? ticker!.price : (data?.spotPrice ?? 0)} openPrice={ticker?.open ?? 0}
                iv30={iv30} gexData={chartData}
                candleInterval={interval.id === '1h' ? (display?.candles?.interval ?? '1h') : interval.id} candleBucketSeconds={interval.seconds}
                maxCandles={interval.limit || (display?.candles?.count ?? 100)} candleFromDays={interval.fromDays}
                rightPadBars={display?.candles?.right_pad_bars ?? 10}
                positionLevels={layers.on.positions ? posLevels : []} extraLevels={extraLevels}
                alineado={alineado} onDesalinear={() => setAlineado(false)}
                layers={CHART_LAYERS} layerOn={layers.on} marks={marks}
                onOpenChat={lab ? (chat, project) => lab.onOpenChat(chat, project) : undefined} onDeleteOperation={removeOperation}
                onOpenVigil={lab ? lab.onOpenVigil : undefined} /></div>
              {lab && panelOpen && <ChartPanel symbol={active} lastPrice={closedLast ?? (hasPrice ? ticker!.price : null)}
                vigils={vigilando.items} onOpenVigil={lab.onOpenVigil} positions={positions} operations={operations}
                shadowOpen={shadow.positions.filter(p => p.status === 'OPEN')} shadowNames={shadow.names}
                upcoming={upcomingEvents(chartEvents, todayIso())}
                attachments={matchAttachments(active, lab.chats, lab.files)}
                onOpenAttachment={(a: Attachment) => (a.kind === 'chat' ? lab.onOpenChat(a.id) : lab.onOpenFile(a.id))} />}
              {links && linksOpen && <InstrumentLinksPanel symbol={active} onProject={links.onProject} onStrategy={links.onStrategy} onAgent={links.onAgent} onTrade={active === TRADE_SYMBOL ? links.onTrade : undefined} />}
            </div>
          </section>}

          {indicator === 'metrics' && (
            <section className="market-metrics-panel" aria-label={'Métricas de ' + active} style={GEX_REF ? { cursor: 'help' } : undefined}
              title={GEX_REF ? 'Clic: qué es cada indicador' : undefined} onClick={GEX_REF ? () => setRefOpen(true) : undefined}>
              <DetailsPanel data={data} groups={display?.details_panel?.groups} subtitle={undefined} />
            </section>
          )}

          {indicator === 'metrics' && (() => {
            const smileMain = activeExpiry ?? expiries[0] ?? null;
            const smileOthers = expiries.filter((e) => compare.includes(e.expiration) && e.expiration !== smileMain?.expiration);
            return (
              <section className="market-iv-graph" aria-label="Smile y skew">
                <div className="market-iv-main">
                  <header className="market-iv-heading"><h2>Smile y skew · {active}</h2>
                    <ExpiryPicker expiries={expiries} selected={smileMain?.expiration ?? null}
                      onSelect={(scope) => selectExpiry(active, scope)} compared={compare} onCompare={setCompare} />
                  </header>
                  <div className="market-iv-skew">
                    <span>Skew 25Δ put / ATM<b className="tabular-nums">{smileMain?.putSkew25d != null ? smileMain.putSkew25d.toFixed(2) : '—'}</b></span>
                    {smileMain?.put25DeltaStrike != null && <span>Put 25Δ<b className="tabular-nums">{smileMain.put25DeltaStrike}</b></span>}
                    <span>IV ATM<b className="tabular-nums">{smileMain?.atmIv != null ? `${(smileMain.atmIv * 100).toFixed(1)}%` : '—'}</b></span>
                  </div>
                  <VolSmile main={smileMain} others={smileOthers} spot={ticker?.price || data?.spotPrice || 0} />
                </div>
              </section>
            );
          })()}
        </>
      )}
      </>
      )}
    </div>
    {!externalWatchlist && switchEnabled !== false && (      <MarketWatchlist>
        <TickerGrid layout="list"
          symbols={gridSymbols}
          selectedSymbol={active}
          onSelect={setSelectedSymbol}
          removableSymbols={adHocSymbols}
          onRemoveSymbol={(symbol) => {
            // Si se saca el que estaba abierto, la pantalla vuelve al primero del universo en vez
            // de quedarse mostrando un símbolo que ya no está en la grilla.
            if (active === symbol) setSelectedSymbol(null);
            unpinAdHoc(symbol);
          }}
          trailing={adHocSearch?.enabled ? (
            <SymbolSearchCard compact
              minQueryLength={adHocSearch.min_query_length}
              maxResults={adHocSearch.max_results}
              instrumentTypes={adHocSearch.allowed_instrument_types}
              onPick={(symbol) => {
                const pinned = pinAdHoc(symbol);
                if (pinned) setSelectedSymbol(pinned);
              }}
            />
          ) : undefined}
        />
      </MarketWatchlist>)}
    </div>
  );
}
