import { useCallback, useEffect, useState } from 'react';
import { labRequest, WorkspaceProject, WorkspaceState } from '../api/lab';
import { clearSpaceCache, deleteSpaceItem, saveSpaceItem, SpaceItem } from '../api/space';
import { AGENT_PROJECT_PREFIX, AgentProjectLink, matchingAgentProject, notifyAgentProjectChange, readAgentProjectLinks } from '../api/agentProjects';

export function useAgentProjects() {
  const [links, setLinks] = useState<Record<string, AgentProjectLink>>({});
  const [projects, setProjects] = useState<WorkspaceProject[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    const [saved, catalog] = await Promise.allSettled([
      readAgentProjectLinks(), labRequest<WorkspaceState>('/workspaces'),
    ]);
    if (saved.status === 'fulfilled') setLinks(saved.value);
    if (catalog.status === 'fulfilled') setProjects(catalog.value.projects ?? []);
    if (saved.status === 'rejected') setError('No se pudieron leer los vínculos de los agentes.');
    else if (catalog.status === 'rejected') setError('No se pudieron consultar los proyectos. Revisá que el Lab esté abierto.');
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const matchedLink = (agentKey: string, createdAt?: string) => matchingAgentProject(links, agentKey, createdAt);

  const save = async (item: SpaceItem, createdAt: string | undefined, projectId: string) => {
    if (!item.isOwn || loading || error) return;
    const current = matchedLink(item.key, createdAt);
    if (!projectId) {
      if (!current) return;
      await deleteSpaceItem('preference', current.key);
      clearSpaceCache();
      setLinks(previous => { const next = { ...previous }; delete next[item.key]; return next; });
      notifyAgentProjectChange();
      return;
    }
    if (!projects.some(project => project.id === projectId)) return;
    // Las claves del espacio admiten 64 caracteres. El hash reserva el prefijo sin truncar el ID del agente.
    const digest = await crypto.subtle.digest('SHA-256', Uint8Array.from(item.key, char => char.charCodeAt(0)));
    const key = current?.key ?? AGENT_PROJECT_PREFIX + Array.from(new Uint8Array(digest).slice(0, 24), byte => byte.toString(16).padStart(2, '0')).join('');
    await saveSpaceItem('preference', key, {
      title: 'Proyecto del agente', format: 'json', visibility: 'private',
      content: JSON.stringify({ agentKey: item.key, projectId, createdAt }),
    });
    clearSpaceCache();
    setLinks(previous => ({ ...previous, [item.key]: { key, projectId, createdAt } }));
    notifyAgentProjectChange();
  };

  return { projects, matchedLink, loading, error, load, save };
}
