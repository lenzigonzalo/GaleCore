import { labRequest } from '../../api/lab';
import { agentProjectRevision, matchingAgentProject, readAgentProjectLinks } from '../../api/agentProjects';
import { fetchSpace } from '../../api/space';
import type { Overview, OverviewAgent, OverviewRun } from './LabProyecto';

// Portada del proyecto (GET /workspaces/<id>/overview): el Lab la arma con el harness y tarda ~1,3 s (arranque de Python).
// Se muestra al instante la última que se leyó y se refresca por detrás; dos pedidos a la vez del mismo proyecto comparten uno.
const cache = new Map<string, unknown>();
const inflight = new Map<string, Promise<unknown>>();

export function cachedOverview<T>(id: string): T | undefined { return cache.get(id) as T | undefined; }

function publishedRun(run: { at?: string; result?: string; failed?: boolean } | undefined): OverviewRun[] {
  if (!run?.at || !run.result) return [];
  const health = run.failed || ['ERROR', 'FAILED'].includes(run.result) ? 'failed'
    : ['INCOMPLETE', 'DEGRADED'].includes(run.result) ? 'no_data' : 'ok';
  return [{ at: run.at, health, summary: '' }];
}

export async function withAgentLinks(id: string, overview: Overview): Promise<Overview> {
  try {
    const links = await readAgentProjectLinks();
    if (!Object.values(links).some(link => link.projectId === id)) return overview;
    const { items } = await fetchSpace('agent');
    const agents = new Map<string, OverviewAgent>((overview.agents ?? []).map(agent => [agent.id, agent]));
    for (const item of items) {
      if (!item.isOwn || item.kind !== 'agent' || !links[item.key]) continue;
      try {
        const a = JSON.parse(item.content);
        if (typeof a?.id !== 'string' || typeof a.status !== 'string' || a.status === 'cancelled' || a.capability === 'supervisor') continue;
        if (matchingAgentProject(links, item.key, a.created_at)?.projectId !== id) continue;
        const existingId = agents.has(a.id) ? a.id : item.key;
        const existing = agents.get(existingId);
        agents.set(existingId, {
          id: existingId, name: item.title || a.id, schedule: typeof a.schedule === 'string' ? a.schedule : '',
          runs_on: a.runs_on === 'cloud' ? 'cloud' : a.runs_on === 'vps' ? 'vps' : 'pc', status: a.status,
          runs: publishedRun(a.last_run), ...existing, linked: true,
        });
      } catch { /* Un agente dañado no oculta la portada. */ }
    }
    return { ...overview, agents: Array.from(agents.values()) };
  } catch {
    return { ...overview, agentLinksUnavailable: true };
  }
}

export function loadOverview<T>(id: string): Promise<T> {
  const key = `${id}:${agentProjectRevision()}`;
  const running = inflight.get(key);
  if (running) return running as Promise<T>;
  const request = labRequest<Overview>('/workspaces/' + encodeURIComponent(id) + '/overview', undefined, 65000)
    .then(value => { cache.set(id, value); return withAgentLinks(id, value); })
    .finally(() => inflight.delete(key));
  inflight.set(key, request);
  return request as Promise<T>;
}

/** Para los tests. */
export function resetOverviewCache() { cache.clear(); inflight.clear(); }
