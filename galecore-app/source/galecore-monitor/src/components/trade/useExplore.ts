import { useCallback, useEffect, useRef, useState } from 'react';
import { exploreApi, Intent, RadarView, SearchRequest, SearchView } from '../../api/explore';
import type { MarketReadingData } from '../../api/marketReading';
import { tradeError } from '../../api/trade';

export const INTENTS: [Intent, string][] = [['alcista', 'Sube'], ['bajista', 'Baja'], ['rango', 'Queda en rango'], ['movimiento', 'Se mueve mucho'], ['volatilidad_sube', 'Sube la volatilidad'], ['volatilidad_baja', 'Baja la volatilidad'], ['cobertura', 'Cubrir una caída'], ['', 'Sin idea']];

/** La búsqueda y el radar. Viven fuera de las ventanas: cerrarlas no los pierde. */
export function useExplore(on: boolean, stamp: string) {
  const [radar, setRadar] = useState<RadarView | null>(null), [radarError, setRadarError] = useState(''), [view, setView] = useState<SearchView | null>(null), [asked, setAsked] = useState<SearchRequest | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [from, setFrom] = useState('');
  const [reading, setReading] = useState<MarketReadingData | null>(null), [readingError, setReadingError] = useState('');
  const n = useRef(0), read = useRef(0);
  const loadReading = useCallback(() => { setReadingError(''); exploreApi.reading().then(setReading, e => setReadingError(tradeError(e))); }, []);
  const loadRadar = useCallback(() => { read.current = Date.now(); setRadarError(''); exploreApi.radar().then(setRadar, e => setRadarError(tradeError(e))); }, []);
  // El radar y la lectura se vuelven a leer con el tablero, como mucho cada diez minutos.
  useEffect(() => { if (on && Date.now() - read.current > 600_000) { loadRadar(); loadReading(); } }, [on, stamp, loadRadar, loadReading]);
  const search = useCallback((q: SearchRequest, origin = '') => {
    const k = ++n.current; setAsked(q); setFrom(origin); setBusy(true); setError(''); setView(null);
    // Paper envía un contrato: se compara con uno, así los importes son los mismos que después tiene el borrador.
    exploreApi.search({ ...q, maxContracts: 1 }).then(v => { if (k === n.current) setView(v); }, e => { if (k === n.current) setError(tradeError(e)); }).finally(() => { if (k === n.current) setBusy(false); });
  }, []);
  return { radar, radarError, loadRadar, reading, readingError, loadReading, view, asked, error, busy, search, /** De qué hallazgo del radar salió la búsqueda; vacío si la pidió el trader. */ from };
}
