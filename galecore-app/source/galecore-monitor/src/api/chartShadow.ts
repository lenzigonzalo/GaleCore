import { useEffect, useState } from 'react';
import { fetchShadowPositions, fetchShadowStatus } from './shadow';
import type { ShadowPosition } from '../types/shadow';
import { setVisibleInterval } from '../utils/visibleInterval';

/**
 * Posiciones SHADOW de un símbolo, de todas las instancias del runtime (WS-0107): cada una trae su entrada y, si cerró,
 * su salida; de ahí salen las marcas del gráfico. `names` dice de qué estrategia es cada instancia.
 */
export interface SymbolShadow { positions: ShadowPosition[]; names: Record<string, string> }

const MAX_INSTANCES = 30;
const REFRESH_MS = 300_000;

export async function fetchSymbolShadow(symbol: string): Promise<SymbolShadow> {
  const sym = symbol.trim().toUpperCase();
  const status = await fetchShadowStatus();
  const instances = [...(status.instances ?? [])].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')).slice(0, MAX_INSTANCES);
  const names = Object.fromEntries(instances.map(i => [i.instanceId, i.specName]));
  const lists = await Promise.allSettled(instances.map(i => fetchShadowPositions(i.instanceId)));
  const positions = lists.flatMap(l => (l.status === 'fulfilled' ? l.value : [])).filter(p => (p.symbol || '').toUpperCase() === sym);
  return { positions, names };
}

const EMPTY: SymbolShadow = { positions: [], names: {} };

/** Posiciones SHADOW del símbolo, refrescadas cada 5 min; sin runtime o con error, nada. */
export function useSymbolShadow(symbol: string | null | undefined, enabled = true): SymbolShadow {
  const [data, setData] = useState<SymbolShadow>(EMPTY);
  useEffect(() => {
    if (!symbol || !enabled) { setData(EMPTY); return; }
    let alive = true;
    const load = () => { fetchSymbolShadow(symbol).then(d => { if (alive) setData(d); }).catch(() => { if (alive) setData(EMPTY); }); };
    load();
    const stop = setVisibleInterval(load, REFRESH_MS);
    return () => { alive = false; stop(); };
  }, [symbol, enabled]);
  return data;
}
