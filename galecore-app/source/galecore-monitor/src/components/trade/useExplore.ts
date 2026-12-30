import { useCallback, useEffect, useRef, useState } from 'react';
import { exploreApi, Intent, RadarView, SearchRequest, SearchView } from '../../api/explore';
import type { MarketReadingData } from '../../api/marketReading';
import { labRequest } from '../../api/lab';
import type { TradeState } from '../../api/trade';
import { tradeError } from '../../api/trade';

export const INTENTS: [Intent, string][] = [['alcista', 'Sube'], ['bajista', 'Baja'], ['rango', 'Queda en rango'], ['movimiento', 'Se mueve mucho'], ['volatilidad_sube', 'Sube la volatilidad'], ['volatilidad_baja', 'Baja la volatilidad'], ['cobertura', 'Cubrir una caída'], ['', 'Sin idea']];

/** La búsqueda y el radar. Viven fuera de las ventanas: cerrarlas no los pierde. */
export function useExplore(on: boolean, stamp: string, state?: TradeState | null) {
  type Brief = { search: string; at: string; context: string; risk: string; dayUsd: number; picks: { id: string; why: string; against: string; trigger: string; invalid: string }[] };
  const [brief, setBrief] = useState<Brief | null>(null), [thinking, setThinking] = useState(false), [failure, setFailure] = useState('');
  useEffect(() => {
    if (!brief) return;
    const timer = setTimeout(() => setBrief(null), Math.max(0, Date.parse(brief.at) + 600000 - Date.now()));
    return () => clearTimeout(timer);
  }, [brief]);
  const [radar, setRadar] = useState<RadarView | null>(null), [radarError, setRadarError] = useState(''), [view, setView] = useState<SearchView | null>(null), [asked, setAsked] = useState<SearchRequest | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [from, setFrom] = useState('');
  const [reading, setReading] = useState<MarketReadingData | null>(null), [readingError, setReadingError] = useState('');
  const n = useRef(0), read = useRef(0);
  const loadReading = useCallback(() => { setReadingError(''); exploreApi.reading().then(setReading, e => setReadingError(tradeError(e))); }, []);
  const loadRadar = useCallback(() => { read.current = Date.now(); setRadarError(''); exploreApi.radar().then(setRadar, e => setRadarError(tradeError(e))); }, []);
  // El radar y la lectura se vuelven a leer con el tablero, como mucho cada diez minutos.
  useEffect(() => { if (on && Date.now() - read.current > 600_000) { loadRadar(); loadReading(); } }, [on, stamp, loadRadar, loadReading]);
  const search = useCallback((q: SearchRequest, origin = '') => {
    const k = ++n.current; setBrief(null); setFailure(''); setAsked(q); setFrom(origin); setBusy(true); setError(''); setView(null);
    // Paper envía un contrato: se compara con uno, así los importes son los mismos que después tiene el borrador.
    exploreApi.search({ ...q, maxContracts: 1 }).then(v => { if (k === n.current) setView(v); }, e => { if (k === n.current) setError(tradeError(e)); }).finally(() => { if (k === n.current) setBusy(false); });
  }, []);
  async function analyze() {
    if (!state || !view || thinking || !view.spot) return;
    const key = n.current;
    const levels = Array.from(new Set([view.spot, ...state.levels.map(l => l.price)].filter(p => p > 0))).slice(0, 10);
    const signals = levels.flatMap(p => ['SPY > ' + p, 'SPY < ' + p]);
    const ideas = view.alternatives.slice(0, 15).map(a => ({
      id: a.id, structure: a.structure, legs: a.legs, cashUsd: a.cashUsd, risk: a.risk.maxLossUsd, popPct: a.popPct,
      costsUsd: a.roundTripUsd, exit: a.dates?.planned, target: a.target?.netUsd, stop: a.stop?.netUsd,
      events: a.events.crossed.map(e => [e.date, e.name]), missing: a.events.missing, scenarios: a.cases,
    }));
    const macro = [reading?.last, reading?.week].flatMap(w => w ? [w.spy, ...w.legs]
      .filter(l => l.move != null && l.state !== 'viejo' && l.state !== 'sin_dato')
      .map(l => [l.name, l.move, l.unit, w.sessions, l.asOf, l.source]) : []);
    setThinking(true); setFailure('');
    try {
      const result = await labRequest<Brief>('/trade/brief', { search: view.id, at: view.dataAt, quality: view.quality,
        spot: view.spot, signals, macro, missing: reading?.missing, cases: view.cases, ideas }, 105000);
      if (key !== n.current) return;
      if (result.search !== view.id || result.at !== view.dataAt || Date.now() - Date.parse(result.at) > 600000) {
        setFailure('Actualizá la búsqueda. Cambiaron los datos.'); return;
      }
      setBrief(result);
    } catch (e) {
      if (key === n.current) setFailure(e instanceof Error && 'status' in e ? e.message : 'Conectá GaleCore-AI en el Lab para leer las jugadas.');
    } finally { setThinking(false); }
  }
  return { brief, analyze, thinking, failure, radar, radarError, loadRadar, reading, readingError, loadReading, view, asked, error, busy, search, /** De qué hallazgo del radar salió la búsqueda; vacío si la pidió el trader. */ from };
}
