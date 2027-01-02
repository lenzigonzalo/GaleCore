import { useCallback, useEffect, useRef, useState } from 'react';
import { Expiry, liveSource, TradeChain, tradeError } from '../../api/trade';
import { day } from '../trade/format';

/** Cuántas cadenas se piden a la vez: cada una abre cotizaciones en vivo en la API. */
const AT_ONCE = 2;
export interface Chains { chains: Record<string, TradeChain>; errors: Record<string, string>; need: (expiries: Expiry[], first?: boolean) => void; refresh: (e: Expiry) => void }

/** Las cadenas por vencimiento, compartidas entre el gráfico, las ventanas y el perfil. Se renuevan con cada lectura mientras hay mercado. */
export function useChains(stamp: string, trading: boolean): Chains {
  const [chains, setChains] = useState<Record<string, TradeChain>>({}), [errors, setErrors] = useState<Record<string, string>>({});
  const read = useRef(new Map<string, string>()), queue = useRef<Expiry[]>([]), running = useRef(new Set<string>()), alive = useRef(true), now = useRef(stamp), again = useRef(new Map<string, number>());
  now.current = stamp;
  useEffect(() => { const timers = again.current; alive.current = true; return () => { alive.current = false; queue.current = []; timers.forEach(t => window.clearTimeout(t)); }; }, []);
  const pump = useCallback(() => {
    while (alive.current && running.current.size < AT_ONCE && queue.current.length) {
      const e = queue.current.shift()!, asked = now.current; running.current.add(e.label);
      liveSource.chain(e).then(c => {
        if (!alive.current) return;
        if (c.expiry.label !== e.label) throw new Error(`Llegó la cadena de otro vencimiento (${day(c.expiry.label, true)}).`);
        read.current.set(e.label, asked); setChains(all => ({ ...all, [e.label]: c })); setErrors(({ [e.label]: _, ...rest }) => rest);
        // Lo que falta llega después: se vuelve a pedir hasta que esté.
        window.clearTimeout(again.current.get(e.label));
        if (c.loading) again.current.set(e.label, window.setTimeout(() => { read.current.delete(e.label); queue.current.push(e); pump(); }, 3000));
      }).catch(x => { if (alive.current) { read.current.set(e.label, asked); setErrors(all => ({ ...all, [e.label]: x instanceof Error && !(x as { isAxiosError?: boolean }).isAxiosError ? x.message : tradeError(x) })); } })
        .finally(() => { running.current.delete(e.label); pump(); });
    }
  }, []);
  const need = useCallback((expiries: Expiry[], first = false) => {
    const missing = expiries.filter(e => { const at = read.current.get(e.label); return !running.current.has(e.label) && (at == null || (trading && at !== now.current)); });
    if (!missing.length) return;
    const labels = new Set(missing.map(e => e.label)), rest = queue.current.filter(e => !labels.has(e.label));
    queue.current = first ? [...missing, ...rest] : [...rest, ...missing.filter(e => !queue.current.some(q => q.label === e.label)), ...queue.current.filter(e => labels.has(e.label))];
    pump();
  }, [pump, trading]);
  const refresh = useCallback((e: Expiry) => { read.current.delete(e.label); need([e], true); }, [need]);
  return { chains, errors, need, refresh };
}
