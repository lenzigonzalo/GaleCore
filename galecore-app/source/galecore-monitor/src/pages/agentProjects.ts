import { useCallback, useEffect, useState } from 'react';
import { labRequest, WorkspaceProject, WorkspaceState } from '../api/lab';
import { deleteSpaceItem, fetchSpace, saveSpaceItem, SpaceItem } from '../api/space';

const PREFIX = 'agent-project-';

interface Link { key: string; projectId: string; createdAt?: string }

export function useAgentProjects() {
  const [links, setLinks] = useState<Record<string, Link>>({});
  const [projects, setProjects] = useState<WorkspaceProject[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    const [saved, catalog] = await Promise.allSettled([
      fetchSpace('preference'), labRequest<WorkspaceState>('/workspaces'),
    ]);
    if (saved.status === 'fulfilled') {
      const next: Record<string, Link> = Object.create(null);
      for (const item of saved.value.items) {
        if (!item.isOwn || item.kind !== 'preference' || !item.key.startsWith(PREFIX)) continue;
        try {
          const { agentKey, projectId, createdAt } = JSON.parse(item.content);
          if (typeof agentKey === 'string' && typeof projectId === 'string') next[agentKey] = { key: item.key, projectId, createdAt };
        } catch { /* Una preferencia dañada no impide abrir Agentes. */ }
      }
      setLinks(next);
    }
    if (catalog.status === 'fulfilled') setProjects(catalog.value.projects ?? []);
    if (saved.status === 'rejected') setError('No se pudieron leer los vínculos de los agentes.');
    else if (catalog.status === 'rejected') setError('No se pudieron consultar los proyectos. Revisá que el Lab esté abierto.');
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const matchedLink = (agentKey: string, createdAt?: string) => {
    const link = Object.prototype.hasOwnProperty.call(links, agentKey) ? links[agentKey] : undefined;
    return link?.createdAt === createdAt ? link : undefined;
  };

  const save = async (item: SpaceItem, createdAt: string | undefined, projectId: string) => {
    if (!item.isOwn || loading || error) return;
    const current = matchedLink(item.key, createdAt);
    if (!projectId) {
      if (!current) return;
      await deleteSpaceItem('preference', current.key);
      setLinks(previous => { const next = { ...previous }; delete next[item.key]; return next; });
      return;
    }
    if (!projects.some(project => project.id === projectId)) return;
    // Las claves del espacio admiten 64 caracteres. El hash reserva el prefijo sin truncar el ID del agente.
    const digest = await crypto.subtle.digest('SHA-256', Uint8Array.from(item.key, char => char.charCodeAt(0)));
    const key = current?.key ?? PREFIX + Array.from(new Uint8Array(digest).slice(0, 24), byte => byte.toString(16).padStart(2, '0')).join('');
    await saveSpaceItem('preference', key, {
      title: 'Proyecto del agente', format: 'json', visibility: 'private',
      content: JSON.stringify({ agentKey: item.key, projectId, createdAt }),
    });
    setLinks(previous => ({ ...previous, [item.key]: { key, projectId, createdAt } }));
  };

  return { projects, matchedLink, loading, error, load, save };
}
