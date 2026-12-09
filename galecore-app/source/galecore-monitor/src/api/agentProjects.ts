import { useSyncExternalStore } from 'react';
import { fetchSpace } from './space';

export const AGENT_PROJECT_PREFIX = 'agent-project-';

export interface AgentProjectLink { key: string; projectId: string; createdAt?: string }

export async function readAgentProjectLinks(): Promise<Record<string, AgentProjectLink>> {
  const { items } = await fetchSpace('preference');
  const links: Record<string, AgentProjectLink> = Object.create(null);
  for (const item of items) {
    if (!item.isOwn || item.kind !== 'preference' || !item.key.startsWith(AGENT_PROJECT_PREFIX)) continue;
    try {
      const { agentKey, projectId, createdAt } = JSON.parse(item.content);
      if (typeof agentKey === 'string' && typeof projectId === 'string') links[agentKey] = { key: item.key, projectId, createdAt };
    } catch { /* Una preferencia dañada no impide leer las demás. */ }
  }
  return links;
}

export function matchingAgentProject(links: Record<string, AgentProjectLink>, agentKey: string, createdAt?: string) {
  const link = Object.prototype.hasOwnProperty.call(links, agentKey) ? links[agentKey] : undefined;
  return link?.createdAt === createdAt ? link : undefined;
}

let revision = 0;
const subscribers = new Set<() => void>();
const subscribe = (listener: () => void) => {
  subscribers.add(listener);
  return () => { subscribers.delete(listener); };
};
export function agentProjectRevision() { return revision; }
export function useAgentProjectRevision() { return useSyncExternalStore(subscribe, agentProjectRevision); }
export function notifyAgentProjectChange() {
  revision++;
  subscribers.forEach(listener => listener());
}
