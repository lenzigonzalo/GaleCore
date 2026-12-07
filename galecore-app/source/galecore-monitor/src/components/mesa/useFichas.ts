import { useCallback, useEffect, useState } from 'react';
import { fetchSpace, SpaceItem } from '../../api/space';
import { FichaPendiente, fichasPendientes, hayAgentes } from '../../api/hoy';

/**
 * Fichas que prepararon los agentes, compartidas entre la Mesa y las pestañas de Decisión (una sola lectura para las
 * dos). `error` distingue «no se pudo leer» de «nada pendiente».
 */
let cache: SpaceItem[] | null = null;
let failed = false;
let inflight: Promise<void> | null = null;
const subs = new Set<() => void>();

export function reloadFichas(): Promise<void> {
  inflight = fetchSpace('agent')
    .then(r => { cache = r.items; failed = false; })
    .catch(() => { failed = true; })
    .finally(() => { inflight = null; subs.forEach(f => f()); });
  return inflight;
}

export function useFichas(): { pending: FichaPendiente[]; loaded: boolean; error: boolean; agents: boolean; reload: () => Promise<void> } {
  const [, tick] = useState(0);
  useEffect(() => {
    const f = () => tick(n => n + 1);
    subs.add(f);
    if (!cache && !inflight) void reloadFichas();
    return () => { subs.delete(f); };
  }, []);
  const reload = useCallback(() => reloadFichas(), []);
  return { pending: cache ? fichasPendientes(cache) : [], loaded: cache != null || failed, error: failed, agents: cache ? hayAgentes(cache) : false, reload };
}

/** Sólo para tests. */
export function resetFichas() { cache = null; failed = false; inflight = null; }
