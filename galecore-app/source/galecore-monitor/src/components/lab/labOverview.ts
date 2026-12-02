import { labRequest } from '../../api/lab';

// Portada del proyecto (GET /workspaces/<id>/overview): el Lab la arma con el harness y tarda ~1,3 s (arranque de Python).
// Se muestra al instante la última que se leyó y se refresca por detrás; dos pedidos a la vez del mismo proyecto comparten uno.
const cache = new Map<string, unknown>();
const inflight = new Map<string, Promise<unknown>>();

export function cachedOverview<T>(id: string): T | undefined { return cache.get(id) as T | undefined; }

export function loadOverview<T>(id: string): Promise<T> {
  const running = inflight.get(id);
  if (running) return running as Promise<T>;
  const request = labRequest<T>('/workspaces/' + encodeURIComponent(id) + '/overview', undefined, 65000)
    .then(value => { cache.set(id, value); return value; })
    .finally(() => inflight.delete(id));
  inflight.set(id, request);
  return request;
}

/** Para los tests. */
export function resetOverviewCache() { cache.clear(); inflight.clear(); }
