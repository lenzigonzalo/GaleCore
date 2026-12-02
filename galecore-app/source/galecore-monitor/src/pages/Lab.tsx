import { createPortal } from 'react-dom';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import type { Tab } from '../components/layout/TabNav';
import { labRequest, WorkspaceProject, WorkspaceState, ChatUsage, fetchPlatformSkills, PlatformSkill } from '../api/lab';
import { strategyName } from '../components/shadow/panelPresentation';
import { LabProjectList } from '../components/lab/LabProjectList';
import { LabUsage } from '../components/lab/LabUsage';
import { LabShare, noticeText } from '../components/lab/LabShare';
import { LabSharedProjects } from '../components/lab/LabSharedProjects';
import { LabWork, MarketProps } from '../components/lab/LabWork';
import { Drafts, Queues } from '../components/lab/LabChatPane';
import { Mention, mentionsFromPlatform, mentionsFromSpace, withoutDisabled, withoutPlatformCopies } from '../components/lab/labMentions';
import { chatOpener, forgetChat, observeChat } from '../components/lab/labChatWatch';
import { Workspace, activeTab, dropMatching, isNewChat, loadLastProject, loadWorkspace, makeTab, openTab, saveLastProject, saveWorkspace } from '../components/lab/labTabs';
import { fetchSpace } from '../api/space';
import { disabledSkillKeys } from '../api/skillsOff';
import { useCurrentUserStore } from '../store/useCurrentUserStore';
import './Lab.css';
import { useTextSize } from '../components/settings/TextSizeSettings';
import { cssPx } from '../utils/appZoom';
import { setVisibleInterval } from '../utils/visibleInterval';
const limitSidebarWidth = (width: number, available: number) => Math.max(200, Math.min(width, 480, Math.max(200, available - 420)));
// Commit con el que Vercel compiló esta web (vacío en local). Una sola petición de actualización del Lab por carga de página.
const WEB_COMMIT = process.env.REACT_APP_COMMIT || '';
let updateAsked = false;
const startProject = (uid: string) => loadLastProject(uid) || sessionStorage.getItem('galecore:lab:project') || 'personal';
export function Lab({ onMonitor, onNavigate = () => {}, sidebarHidden = false, onSidebarToggle, onLogout, embedded = false, active = false, projectRequest, chartRequest, market, userId, onFollowStrategy }: { embedded?: boolean; active?: boolean; projectRequest?: { id: string; sequence: number }; chartRequest?: { symbol: string; sequence: number }; market?: MarketProps; userId?: string; onFollowStrategy?: (spec: string) => void; onMonitor: () => void; onNavigate?: (tab: Tab) => void; sidebarHidden?: boolean; onSidebarToggle?: () => void; onLogout?: () => void }) {
  const storeUser = useCurrentUserStore(s => s.user?.userId);
  const uid = userId || storeUser || 'anon';
  const [projectHost, setProjectHost] = useState<HTMLElement | null>(null);
  const chatSize = useTextSize('chat');
  const chatFontSize = chatSize ? `${chatSize}px` : undefined;
  useEffect(() => { if (embedded) setProjectHost(document.getElementById('workspace-projects')); }, [embedded]);
  // En la página del Lab el título va en la barra superior: una franja menos para el trabajo.
  const [headerHost, setHeaderHost] = useState<HTMLElement | null>(null);
  useEffect(() => { setHeaderHost(active && !embedded ? document.getElementById('workspace-header-slot') : null); }, [active, embedded]);
  const handledRequest = useRef<number | undefined>(undefined);
  const handledChart = useRef<number | undefined>(undefined);
  const [state, setState] = useState<WorkspaceState | null>(null);
  const [sharedOpen, setSharedOpen] = useState(false);
  // Último proyecto de esta persona y su disposición de pestañas (por usuario y proyecto, en este navegador).
  const [projectId, setProjectId] = useState(() => startProject(uid));
  const [ws, setWs] = useState<Workspace>(() => loadWorkspace(uid, startProject(uid)));
  const [maximized, setMaximized] = useState(false);
  const [fileToOpen, setFileToOpen] = useState<string | undefined>();
  const [usage, setUsage] = useState<ChatUsage | undefined>();
  const [drafts, setDrafts] = useState<Drafts>({});
  const [queues, setQueues] = useState<Queues>({});
  const [collapsed, setCollapsed] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    try {
      const stored = Number(localStorage.getItem('galecore:lab:sidebar-width'));
      return limitSidebarWidth(stored >= 200 && Number.isFinite(stored) ? stored : 310, cssPx(window.innerWidth));
    } catch { return 310; }
  });
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [error, setError] = useState('');
  const [aliases, setAliases] = useState<Record<string, string>>(() => { try { return JSON.parse(localStorage.getItem('galecore:lab:aliases') || '{}'); } catch { return {}; } });
  const [editing, setEditing] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  // Nombres escritos todo en minúscula («iwm prima condor 30 45d») se muestran con el mismo formato que Estrategias.
  const name = (key: string, label: string) => aliases[key] || (label === label.toLowerCase() ? strategyName(label.trim().replace(/\s+/g, '_')) : label);
  const startEdit = (key: string, label: string) => { setEditing(key); setEditValue(name(key, label)); };
  const saveEdit = async (key: string, original: string) => {
    const value = editValue.trim(); setEditing(null);
    if (!value || value === name(key, original)) return;
    const isChat = !!state?.chats.some(c => c.id === key);
    try {
      await labRequest(isChat ? '/chats/' + key + '/rename' : '/workspaces/' + key + '/rename', isChat ? { title: value } : { label: value });
      const next = { ...aliases }; delete next[key]; setAliases(next);
      try { localStorage.setItem('galecore:lab:aliases', JSON.stringify(next)); } catch { /* sólo caché */ }
      await refresh();
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo renombrar.'); }
  };
  const remove = async (kind: 'project' | 'chat', id: string) => {
    try {
      await labRequest(kind === 'chat' ? '/chats/' + id + '/delete' : '/workspaces/' + id + '/archive', {});
      if (kind === 'chat') setWs(w => dropMatching(w, t => t.type === 'chat' && t.id === id));
      if (kind === 'project' && projectId === id) go('personal');
      await refresh();
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo eliminar.'); }
  };
  const renameInput = (key: string, original: string) => <input className="lab-rename" autoFocus aria-label="Nuevo nombre" value={editValue} onChange={e => setEditValue(e.target.value)}
    onBlur={() => saveEdit(key, original)} onKeyDown={e => { if (e.key === 'Enter') saveEdit(key, original); if (e.key === 'Escape') setEditing(null); }} onClick={e => e.stopPropagation()} />;
  const workspace = useRef<HTMLDivElement>(null);
  const project = state?.projects.find(p => p.id === projectId);
  const refresh = useCallback(async () => {
    try {
      const next = await labRequest<WorkspaceState>('/workspaces');
      setState(next);
      // WS-0082: el deploy compiló esta web con su commit; si el Lab está en otro, le pide actualizarse (una sola vez por carga).
      if (WEB_COMMIT && next.update?.updatable && next.update.commit && next.update.commit !== WEB_COMMIT && !updateAsked) {
        updateAsked = true;
        labRequest('/update', { commit: WEB_COMMIT }).catch(() => {});
      }
      setError(old => old === 'No se pudo conectar con el Lab local.' ? '' : old);
    } catch { setError('No se pudo conectar con el Lab local.'); }
  }, []);
  // WS-0106: la página queda montada (oculta) al salir del Chat; oculta no consulta cada 4 s y al volver carga al instante.
  const live = active || embedded;
  useEffect(() => { refresh(); if (!live) return; return setVisibleInterval(refresh, 4000); }, [refresh, live]);
  useEffect(() => {
    const element = workspace.current;
    // Embebido, la lista de proyectos vive en la barra lateral: ajustar su ancho acá cambia el tamaño del propio
    // espacio y el observador se vuelve a disparar sin fin (colgaba el navegador al abrir el Chat).
    if (!element || embedded) return;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth > 700) setSidebarWidth(width => limitSidebarWidth(width, element.clientWidth));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [embedded]);
  useEffect(() => {
    try { localStorage.setItem('galecore:lab:sidebar-width', String(sidebarWidth)); } catch { /* disponible hasta recargar */ }
  }, [sidebarWidth]);
  const resizeSidebar = (width: number) => setSidebarWidth(limitSidebarWidth(width, workspace.current?.clientWidth || cssPx(window.innerWidth)));

  // Cambiar de proyecto restaura su disposición; `then` abre algo ahí mismo (un chat, un archivo).
  // Lo no guardado (un chat nuevo con su borrador) se conserva al ir y volver entre proyectos en esta sesión.
  const projectRef = useRef(projectId); projectRef.current = projectId;
  const wsRef = useRef(ws); wsRef.current = ws;
  const opened = useRef(new Map<string, Workspace>());
  const go = useCallback((id: string, then?: (w: Workspace) => Workspace) => {
    if (id === projectRef.current) { if (then) setWs(then); return; }
    opened.current.set(projectRef.current, wsRef.current);
    projectRef.current = id; setProjectId(id);
    const loaded = opened.current.get(id) || loadWorkspace(uid, id);
    setWs(then ? then(loaded) : loaded);
  }, [uid]);
  useEffect(() => { saveWorkspace(uid, projectId, ws); saveLastProject(uid, projectId); sessionStorage.setItem('galecore:lab:project', projectId); }, [uid, projectId, ws]);
  // Si el proyecto guardado ya no existe (archivado, otro Lab), vuelve al personal.
  useEffect(() => { if (state?.projects.length && !state.projects.some(p => p.id === projectId)) go(state.projects.find(p => p.id === 'personal')?.id || state.projects[0].id); }, [state, projectId, go]);
  // «/» skills y «@» agentes del espacio (propios y compartidos): los usan las cajas de chat.
  const [pieces, setPieces] = useState<Mention[]>([]);
  useEffect(() => {
    let live = true;
    Promise.all([fetchSpace('skill'), fetchSpace('agent'), fetchPlatformSkills().catch(() => [] as PlatformSkill[]), fetchSpace('convention').catch(() => ({ items: [], shared: [] }))]).then(([sk, ag, platform, conv]) => {
      if (!live) return;
      const space = mentionsFromSpace(withoutPlatformCopies([sk, ag].flatMap(d => [...d.items, ...d.shared]), platform));
      setPieces(withoutDisabled([...space, ...mentionsFromPlatform(platform, space)], disabledSkillKeys(conv.items)));
    }).catch(() => { /* sin espacio: no hay menú */ });
    return () => { live = false; };
  }, []);
  const current = activeTab(ws);
  const chatId = current.type === 'chat' && !isNewChat(current) ? current.id : null;
  useEffect(() => { if (current.type !== 'chat') setUsage(undefined); }, [current.type]);

  const [sharingOpen, setSharingOpen] = useState<WorkspaceProject | null>(null);
  const selectProject = (p: WorkspaceProject) => { go(p.id); setExpanded(v => ({ ...v, [p.id]: true })); setError(''); };
  useEffect(() => {
    if (!projectRequest || handledRequest.current === projectRequest.sequence || !state) return;
    const target = state.projects.find(item => item.id === projectRequest.id);
    if (!target) return;
    handledRequest.current = projectRequest.sequence; selectProject(target);
  }, [projectRequest, state]); // eslint-disable-line react-hooks/exhaustive-deps
  // Un símbolo elegido en la watchlist abre o enfoca su gráfico en el grupo activo.
  useEffect(() => {
    if (!chartRequest || handledChart.current === chartRequest.sequence) return;
    handledChart.current = chartRequest.sequence;
    setWs(w => openTab(w, makeTab('chart', chartRequest.symbol)));
  }, [chartRequest]);
  // Pausar/Reanudar el seguimiento de un compartido (menú «⋯»): la ruta usa el id del compartido, no el local.
  const toggleSync = async (p: WorkspaceProject, follow: boolean) => {
    try {
      const catalog = await labRequest<{ projects: { id: string; local: string | null }[] }>('/workspaces/shared', undefined, 180000);
      const shared = catalog.projects.find(x => x.local === p.id);
      if (!shared) throw new Error('No se encontró el proyecto compartido.');
      await labRequest('/shared-projects/' + encodeURIComponent(shared.id) + '/' + (follow ? 'subscribe' : 'pause'), {}, 180000);
      await refresh();
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo cambiar la sincronización.'); }
  };
  // «Sincronizar» del menú «⋯»: el mismo sync que «Actualizar» de Archivos.
  const syncNow = (p: WorkspaceProject) => { labRequest('/workspaces/' + encodeURIComponent(p.id) + '/sync', {}, 180000).then(refresh).catch(e => setError(e instanceof Error ? e.message : 'No se pudo sincronizar.')); };
  // Conflicto «Ver»: abre en Archivos la copia en conflicto del proyecto.
  const viewConflict = (id: string, path: string) => {
    const p = state?.projects.find(x => x.id === id);
    setSharedOpen(false); setFileToOpen(path); go(p?.id || projectId, w => openTab(w, makeTab('files')));
  };
  const [confirmRemove, setConfirmRemove] = useState(false);   // «Quitar de mi Lab» borra la copia: segundo clic
  const noticeAction: { label: string; run: () => void } | null = !project?.syncNotice ? null
    : project.syncState === 'error' && project.action === 'reshare' ? { label: 'Compartir acá', run: () => setSharingOpen(project) }
    : project.syncState === 'error' && project.action === 'remove' ? { label: confirmRemove ? 'Sí, quitar la copia' : 'Quitar de mi Lab', run: () => { if (!confirmRemove) { setConfirmRemove(true); return; } setConfirmRemove(false); void remove('project', project.id); } }
    : project.syncState === 'error' ? { label: 'Reintentar', run: () => { labRequest('/workspaces/' + encodeURIComponent(project.id) + '/sync', {}, 180000).then(refresh).catch(e => setError(e instanceof Error ? e.message : 'No se pudo sincronizar.')); } }
    : project.syncNotice.conflicts.length ? { label: 'Ver', run: () => viewConflict(project.id, project.syncNotice!.conflicts[0].copy || project.syncNotice!.conflicts[0].path) }
    : null;
  const selectChat = (p: WorkspaceProject, c: WorkspaceState['chats'][number]) => { setError(''); go(p.id, w => openTab(w, makeTab('chat', c.id))); };
  const newChat = (p: WorkspaceProject) => { setError(''); go(p.id, w => openTab(w, makeTab('chat'))); };
  // Aviso de chat terminado o con permiso pendiente: el clic abre la pestaña de ese chat.
  chatOpener.current = id => { const c = state?.chats.find(x => x.id === id), p = c && state?.projects.find(x => x.id === c.project); if (c && p) selectChat(p, c); };
  // La lista (cada 4 s) avisa por los chats que no se ven; los que se ven los avisa su propio panel (cada 1 s).
  useEffect(() => { state?.chats.forEach(c => { if (c.id === chatId && (active || embedded)) forgetChat('l:', c.id); else observeChat('l:', c.id, c.title, c.state, c.permission?.id); }); }, [state, chatId, active, embedded]);
  const blocked = !!sharingOpen || sharedOpen;
  // El nombre del proyecto ya está en la barra de pestañas: acá sólo queda lo que no se repite (el uso del chat enfocado).
  const chatHeader = <header className={"lab-chat-header" + (headerHost ? " in-global-header" : "")}><div className="lab-project-title"/><div className="lab-header-actions"><LabUsage usage={usage}/></div></header>;
  const projectSidebar = <aside className="lab-chat-sidebar" id="lab-project-sidebar">
      <div className="lab-sidebar-heading">{!embedded && !onSidebarToggle && <button className="lab-icon" aria-label={collapsed ? 'Mostrar proyectos' : 'Ocultar proyectos'} onClick={()=>setCollapsed(v=>!v)}>{collapsed ? <PanelLeftOpen size={18}/> : <PanelLeftClose size={18}/>}</button>}</div>
      {!collapsed && <LabProjectList state={state} projectId={projectId} chatId={chatId} expanded={expanded}
        onToggle={id => setExpanded(v => ({ ...v, [id]: !v[id] }))} onProject={selectProject} onChat={selectChat}
        onNewChat={newChat} onCreateProject={() => setSharedOpen(true)}
        name={name} onRename={startEdit} editing={editing} renameInput={renameInput} onDelete={remove} onShare={p => setSharingOpen(p)} onToggleSync={toggleSync} onSync={syncNow}/> }
    </aside>;
  return <div ref={workspace} className={'lab-chat-workspace' + (embedded ? ' embedded' : '') + (sidebarHidden ? ' sidebar-hidden' : collapsed ? ' sidebar-collapsed' : '')} style={{ '--lab-sidebar-width': sidebarWidth + 'px', '--lab-chat-font-size': chatFontSize } as React.CSSProperties}>
    {embedded ? (projectHost && createPortal(projectSidebar, projectHost)) : projectSidebar}
    {!embedded && !collapsed && !sidebarHidden && <div className="lab-sidebar-resize" role="separator" tabIndex={0} aria-label="Ancho de proyectos" aria-orientation="vertical" aria-controls="lab-project-sidebar"
      aria-valuemin={200} aria-valuemax={limitSidebarWidth(480, workspace.current?.clientWidth || cssPx(window.innerWidth))} aria-valuenow={sidebarWidth}
      title="Arrastrá para ajustar · flechas para cambiar ancho · doble clic para restablecer"
      onPointerDown={e => { if (e.button !== 0) return; e.currentTarget.focus(); e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) resizeSidebar(cssPx(e.clientX - (workspace.current?.getBoundingClientRect().left || 0))); }}
      onPointerUp={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); }}
      onPointerCancel={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); }}
      onDoubleClick={() => resizeSidebar(310)}
      onKeyDown={e => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        resizeSidebar(e.key === 'Home' ? 200 : e.key === 'End' ? 480 : sidebarWidth + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 40 : 10));
      }}/>}
    <section className="lab-chat-main">
      {headerHost ? createPortal(chatHeader, headerHost) : chatHeader}
      {state?.update?.notice && <p className="lab-sync-notice" role="status"><span>{state.update.notice}</span></p>}
      {project?.syncNotice && <p className="lab-sync-notice" role="status"><span>{noticeText(project.syncNotice)}</span><span className="lab-sync-actions">{noticeAction && <button className="lab-files-button" onClick={noticeAction.run}>{noticeAction.label}</button>}<button className="lab-icon" aria-label="Cerrar aviso" onClick={() => labRequest('/workspaces/' + project.id + '/notice', {}).then(refresh).catch(() => {})}><X size={16}/></button></span></p>}
      <LabWork ws={ws} setWs={setWs} project={project} projectId={projectId} projectName={project ? name(project.id, project.label) : projectId} state={state} live={active || embedded} blocked={blocked}
        error={error} onRetry={refresh} drafts={drafts} setDrafts={setDrafts} queues={queues} setQueues={setQueues} pieces={pieces} refresh={refresh} market={market}
        fileToOpen={fileToOpen} setFileToOpen={setFileToOpen} onUsage={setUsage} onFollowStrategy={onFollowStrategy} onMonitor={onMonitor} expanded={maximized} setExpanded={setMaximized}/>
    </section>
    {sharingOpen && <LabShare project={sharingOpen} onClose={() => setSharingOpen(null)} onChanged={refresh}/>}
    {sharedOpen && <LabSharedProjects localProjects={state?.projects} onClose={() => setSharedOpen(false)} onChanged={refresh} onView={viewConflict} onShare={id => { const p = state?.projects.find(x => x.id === id); if (p) { setSharedOpen(false); setSharingOpen(p); } }} onRemove={id => remove('project', id)} onOpen={async id => { const data = await labRequest<WorkspaceState>('/workspaces'); setState(data); const p = data.projects.find(p => p.id === id); if (p) { selectProject(p); setSharedOpen(false); } }}/>}
  </div>;
}
