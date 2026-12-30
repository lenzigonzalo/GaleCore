import { useEffect, useState } from 'react';
import type { TradeChain } from '../../api/trade';
import { useMarketStore } from '../../store/useMarketStore';
import type { IdeaLeg } from './ideas';

/** A partir de acá el precio se muestra con su hora. */
export const OLD_MS = 60_000;
export interface Subscribe { subscribeSymbol: (s: string) => void; unsubscribeSymbol: (s: string) => void }
/** El precio del combo en vivo, con el signo de un crédito. `at`: la punta más vieja. Sólo para mirar: lo que se opera lo calcula la API. */
export interface LiveCombo { credit: number; at: number; old: boolean }

/** Suscribe las patas que están en la barra y las suelta al sacarlas o salir. Sin las puntas de todas, no hay precio. */
export function useLegQuotes(legs: IdeaLeg[], chain: TradeChain | null, { subscribeSymbol, unsubscribeSymbol }: Subscribe): LiveCombo | null {
  const found = legs.map(l => chain?.rows.find(r => r.type === l.type && r.strike === l.strike)?.streamer ?? '');
  const key = found.length && found.every(Boolean) ? found.join(',') : '';
  useEffect(() => { if (!key) return; const all = key.split(','); all.forEach(s => subscribeSymbol(s)); return () => all.forEach(s => unsubscribeSymbol(s)); }, [key, subscribeSymbol, unsubscribeSymbol]);
  // Una sola cadena de texto: así no se redibuja con las cotizaciones de otros símbolos.
  const seen = useMarketStore(s => !key ? '' : key.split(',').map(k => { const t = s.tickers[k]; return t && t.bid > 0 && t.ask > 0 ? `${(t.bid + t.ask) / 2}/${Math.max(t.bidTime ?? 0, t.askTime ?? 0) || t.lastQuoteReceivedAt?.getTime() || 0}` : ''; }).join(';'));
  const [now, setNow] = useState(Date.now);
  useEffect(() => { if (!key) return; const t = window.setInterval(() => setNow(Date.now()), 5000); return () => window.clearInterval(t); }, [key]);
  const quotes = seen.split(';');
  if (!key || quotes.length !== legs.length || !quotes.every(Boolean)) return null;
  const parts = quotes.map(q => q.split('/').map(Number)), at = Math.min(...parts.map(p => p[1]));
  return { credit: parts.reduce((sum, p, i) => sum + (legs[i].side === 'SELL' ? p[0] : -p[0]), 0), at, old: Math.max(now, Date.now()) - at > OLD_MS };
}
