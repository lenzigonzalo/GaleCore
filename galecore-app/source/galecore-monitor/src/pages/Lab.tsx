import { createPortal } from 'react-dom';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { Tab } from '../components/layout/TabNav';
import { labRequest, WorkspaceProject, WorkspaceState, fetchPlatformSkills, PlatformSkill } from '../api/lab';
import { strategyName } from '../components/shadow/panelPresentation';
import { LabProjectList } from '../components/lab/LabProjectList';
import { LabShare, noticeText } from '../components/lab/LabShare';
import { LabSharedProjects } from '../components/lab/LabSharedProjects';
import { LabWork, MarketProps } from '../components/lab/LabWork';
import { Drafts, Queues } from '../components/lab/LabChatPane';
import { Mention, mentionsFromPlatform, mentionsFromSpace, withoutDisabled, withoutPlatformCopies } from '../components/lab/labMentions';
import { chatOpener, forgetChat, observeChat } from '../components/lab/labChatWatch';
import { Workspace, activeProject, activeTab, closeGroup, dropMatching, dropProjects, focusProject, isNewChat, loadPanel, makeTab, openTab, savePanel } from '../components/lab/labTabs';
import { fetchSpace } from '../api/space';
import { disabledSkillKeys } from '../api/skillsOff';
import { useCurrentUserStore } from '../store/useCurrentUserStore';
import { useLabLayout } from '../store/useLabLayout';
import { useLabOrganization } from '../store/useLabOrganization';
import { projectColor } from '../components/lab/labColors';
import { LabRailFavorites } from '../components/lab/LabRailFavorites';
import { ChatRef, useChatRefs } from '../components/lab/chatRefs';
import { PROJECT, type ChatOrigin, type Target } from '../api/hilo';
import './Lab.css';
import { useTextSize } from '../components/settings/TextSizeSettings';
import { setVisibleInterval } from '../utils/visibleInterval';
const limitSidebarWidth = (width: number, available: number) => Math.max(200, Math.min(width, 480, Math.max(200, available - 420)));
// Commit con el que Vercel compiló esta web (vacío en local). Una sola petición de actualización del Lab por carga de página.
const WEB_COMMIT = process.env.REACT_APP_COMMIT || '';
let updateAsked = false;
/** Abrir un proyecto desde otra pantalla (WS-0144): su portada y, si se pide, una estrategia o la ficha de un agente. */
export interface ProjectRequest { id: string; sequence: number; open?: { type: 'home' | 'strat' | 'agent' | 'chat'; id: string } }

export function Lab({ onMonitor, onNavigate = () => {}, sidebarHidden = false, onLogout, embedded = false, active = false, projectRequest, chatDraftRequest, chartRequest, market, userId, onFollowStrategy, onOpenRef }: { /** Abrir en su pantalla lo que nombra una referencia del chat. */ onOpenRef?: (target: Target, origin: ChatOrigin) => void | Promise<void>; embedded?: boolean; active?: boolean; projectRequest?: ProjectRequest; chatDraftRequest?: { project?: string; text: string; refs?: ChatRef[]; sequence: number }; chartRequest?: { symbol: string; sequence: number }; market?: MarketProps; userId?: string; onFollowStrategy?: (spec: string) => void; onMonitor: () => void; onNavigate?: (tab: Tab) => void; sidebarHidden?: boolean; onSidebarToggle?: () => void; onLogout?: () => void }) {
  const storeUser = useCurrentUserStore(s => s.user?.userId);
  const uid = userId || storeUser || 'anon';
  const [projectHost, setProjectHost] = useState<HTMLElement | null>(null);
  const chatSize = useTextSize('chat');
  const chatFontSize = chatSize ? `${chatSize}px` : undefined;
  useEffect(() => { if (embedded) setProjectHost(document.getElementById('workspace-projects')); }, [embedded]);
  // En la página del Lab el título va en la barra superior: una franja menos para el trabajo.
  const [headerHost, setHeaderHost] = useState<HTMLElement | null>(null);
  useEffect(() => { setHeaderHost(active && !embedded ? document.getElementById('workspace-header-slot') : null); }, [active, embedded]);
  // Favoritos en el riel de la barra general (sólo con la lista de proyectos oculta): su hueco existe mientras se está en el Chat.
  const listHidden = useLabLayout(s => s.listHidden), toggleList = useLabLayout(s => s.toggleList);
  const organization = useLabOrganization(s => s.organization);
  const [railHost, setRailHost] = useState<HTMLElement | null>(null);
  useEffect(() => { setRailHost(active && !embedded && listHidden ? document.getElementById('workspace-rail-slot') : null); }, [active, embedded, listHidden]);
  const handledRequest = useRef<number | undefined>(undefined);
  const handledChart = useRef<number | undefined>(undefined);
  const handledDraft = useRef<number | undefined>(undefined);
  const [state, setState] = useState<WorkspaceState | null>(null);
  const [sharedOpen, setSharedOpen] = useState(false);
  // La disposición del panel (proyectos abiertos, pestañas, subgrupos, división) es una por persona, en este navegador.
  const [ws, setWs] = useState<Workspace>(() => loadPanel(uid));
  const projectId = activeProject(ws);
  const [maximized, setMaximized] = useState(false);
  const [fileToOpen, setFileToOpen] = useState<string | undefined>();
  const [agentToOpen, setAgentToOpen] = useState<{ project: string; id: string; seq: number }>();
  const [drafts, setDrafts] = useState<Drafts>({});
  const [queues, setQueues] = useState<Queues>({});
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    try {
      const stored = Number(localStorage.getItem('galecore:lab:sidebar-width'));
      return limitSidebarWidth(stored >= 200 && Number.isFinite(stored) ? stored : 310, window.innerWidth);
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
      if (kind === 'project') setWs(w => closeGroup(w, id));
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
  const resizeSidebar = (width: number) => setSidebarWidth(limitSidebarWidth(width, workspace.current?.clientWidth || window.innerWidth));

  useEffect(() => { savePanel(uid, ws); }, [uid, ws]);
  // Los proyectos abiertos que ya no existen (archivados, otro Lab) se sacan de la barra; si no queda ninguno, el personal.
  useEffect(() => {
    if (!state?.projects.length) return;
    const exists = (id: string) => state.projects.some(p => p.id === id);
    setWs(w => dropProjects(w, exists, state.projects.find(p => p.id === 'personal')?.id || state.projects[0].id));
  }, [state]);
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

  const [sharingOpen, setSharingOpen] = useState<WorkspaceProject | null>(null);
  const selectProject = (p: WorkspaceProject) => { setWs(w => focusProject(w, p.id)); setExpanded(v => ({ ...v, [p.id]: true })); setError(''); };
  useEffect(() => {
    if (!projectRequest || handledRequest.current === projectRequest.sequence || !state) return;
    const target = state.projects.find(item => item.id === projectRequest.id);
    // «Cobré pesos» se pide desde otras pantallas: sin ese proyecto, se dice en vez de no hacer nada.
    if (!target && projectRequest.id === PROJECT.pesos) { handledRequest.current = projectRequest.sequence; setError('No tenés el proyecto Argentina en el Chat: crealo para usar «Cobré pesos».'); }
    if (!target) return;
    handledRequest.current = projectRequest.sequence; selectProject(target);
    const open = projectRequest.open;
    // Desde Vínculos el proyecto abre su portada, no la última pestaña (que puede ser un gráfico de otro símbolo).
    if (open?.type === 'home') setWs(w => openTab(w, makeTab('home', '', target.id)));
    if (open?.type === 'strat') setWs(w => openTab(w, makeTab('strat', open.id, target.id)));
    if (open?.type === 'chat') setWs(w => openTab(w, makeTab('chat', open.id, target.id)));
    if (open?.type === 'agent') { setWs(w => openTab(w, makeTab('home', '', target.id))); setAgentToOpen({ project: target.id, id: open.id, seq: projectRequest.sequence }); }
  }, [projectRequest, state]); // eslint-disable-line react-hooks/exhaustive-deps
  // Hoy › «Preguntar en el chat»: un chat nuevo del proyecto pedido (o el primero) con el borrador ya escrito.
  useEffect(() => {
    if (!chatDraftRequest || handledDraft.current === chatDraftRequest.sequence || !state) return;
    handledDraft.current = chatDraftRequest.sequence;
    const project = state.projects.find(p => p.id === chatDraftRequest.project)?.id ?? state.projects[0]?.id;
    const tab = makeTab('chat', '', project);
    setDrafts(d => ({ ...d, ['new:' + tab.uid]: chatDraftRequest.text }));
    chatDraftRequest.refs?.forEach(r => useChatRefs.getState().attach('new:' + tab.uid, r));
    setWs(w => openTab(w, tab));
  }, [chatDraftRequest, state]); // eslint-disable-line react-hooks/exhaustive-deps
  // Un símbolo elegido en la watchlist abre o enfoca su gráfico en el grupo activo.
  useEffect(() => {
    if (!chartRequest || handledChart.current === chartRequest.sequence) return;
    handledChart.current = chartRequest.sequence;
    setWs(w => openTab(w, makeTab('chart', chartRequest.symbol, activeProject(w))));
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
    setSharedOpen(false); setFileToOpen(path); setWs(w => openTab(w, makeTab('files', '', p?.id || activeProject(w))));
  };
  const [confirmRemove, setConfirmRemove] = useState(false);   // «Quitar de mi Lab» borra la copia: segundo clic
  const noticeAction: { label: string; run: () => void } | null = !project?.syncNotice ? null
    : project.syncState === 'error' && project.action === 'reshare' ? { label: 'Compartir acá', run: () => setSharingOpen(project) }
    : project.syncState === 'error' && project.action === 'remove' ? { label: confirmRemove ? 'Sí, quitar la copia' : 'Quitar de mi Lab', run: () => { if (!confirmRemove) { setConfirmRemove(true); return; } setConfirmRemove(false); void remove('project', project.id); } }
    : project.syncState === 'error' ? { label: 'Reintentar', run: () => { labRequest('/workspaces/' + encodeURIComponent(project.id) + '/sync', {}, 180000).then(refresh).catch(e => setError(e instanceof Error ? e.message : 'No se pudo sincronizar.')); } }
    : project.syncNotice.conflicts.length ? { label: 'Ver', run: () => viewConflict(project.id, project.syncNotice!.conflicts[0].copy || project.syncNotice!.conflicts[0].path) }
    : null;
  const selectChat = (p: WorkspaceProject, c: WorkspaceState['chats'][number]) => { setError(''); setWs(w => openTab(w, makeTab('chat', c.id, p.id))); };
  const newChat = (p: WorkspaceProject) => { setError(''); setWs(w => openTab(w, makeTab('chat', '', p.id))); };
  // Aviso de chat terminado o con permiso pendiente: el clic abre la pestaña de ese chat.
  chatOpener.current = id => { const c = state?.chats.find(x => x.id === id), p = c && state?.projects.find(x => x.id === c.project); if (c && p) selectChat(p, c); };
  // La lista (cada 4 s) avisa por los chats que no se ven; los que se ven los avisa su propio panel (cada 1 s).
  useEffect(() => { state?.chats.forEach(c => { if (c.id === chatId && (active || embedded)) forgetChat('l:', c.id); else observeChat('l:', c.id, c.title, c.state, c.permission?.id); }); }, [state, chatId, active, embedded]);
  const projectName = useCallback((id: string) => { const p = state?.projects.find(x => x.id === id); return p ? name(p.id, p.label) : id; }, [state, aliases]); // eslint-disable-line react-hooks/exhaustive-deps
  const blocked = !!sharingOpen || sharedOpen;
  // El nombre del proyecto ya está en la barra de pestañas y el uso del chat está en su caja de texto: el encabezado queda vacío.
  const chatHeader = <header className={"lab-chat-header" + (headerHost ? " in-global-header" : "")}><div className="lab-project-title"/><div className="lab-header-actions"/></header>;
  const hideList = sidebarHidden || (!embedded && listHidden);
  const projectSidebar = <aside className="lab-chat-sidebar" id="lab-project-sidebar">
      <LabProjectList state={state} projectId={projectId} chatId={chatId} expanded={expanded}
        onToggle={id => setExpanded(v => ({ ...v, [id]: !v[id] }))} onProject={selectProject} onChat={selectChat}
        onNewChat={newChat} onCreateProject={() => setSharedOpen(true)}
        name={name} onRename={startEdit} editing={editing} renameInput={renameInput} onDelete={remove} onShare={p => setSharingOpen(p)} onToggleSync={toggleSync} onSync={syncNow} onHide={embedded ? undefined : toggleList}/>
    </aside>;
  const favorites = organization.favorites.filter(key => key.startsWith('p:')).map(key => state?.projects.find(p => p.id === key.slice(2))).filter((p): p is WorkspaceProject => !!p);
  return <div ref={workspace} className={'lab-chat-workspace' + (embedded ? ' embedded' : '') + (hideList ? ' sidebar-hidden' : '')} style={{ '--lab-sidebar-width': sidebarWidth + 'px', '--lab-chat-font-size': chatFontSize } as React.CSSProperties}>
    <LabRailFavorites host={railHost} projects={favorites} chats={state?.chats || []} activeId={projectId} name={p => name(p.id, p.label)} color={id => projectColor(organization, id)}
      onProject={selectProject} onHome={p => setWs(w => openTab(w, makeTab('home', '', p.id)))} onChat={selectChat} onNewChat={newChat}/>
    {embedded ? (projectHost && createPortal(projectSidebar, projectHost)) : projectSidebar}
    {!embedded && !hideList && <div className="lab-sidebar-resize" role="separator" tabIndex={0} aria-label="Ancho de proyectos" aria-orientation="vertical" aria-controls="lab-project-sidebar"
      aria-valuemin={200} aria-valuemax={limitSidebarWidth(480, workspace.current?.clientWidth || window.innerWidth)} aria-valuenow={sidebarWidth}
      title="Arrastrá para ajustar · flechas para cambiar ancho · doble clic para restablecer"
      onPointerDown={e => { if (e.button !== 0) return; e.currentTarget.focus(); e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) resizeSidebar(e.clientX - (workspace.current?.getBoundingClientRect().left || 0)); }}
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
      <LabWork ws={ws} setWs={setWs} projectName={projectName} state={state} onError={setError} live={active || embedded} blocked={blocked}
        error={error} onRetry={refresh} drafts={drafts} setDrafts={setDrafts} queues={queues} setQueues={setQueues} pieces={pieces} refresh={refresh} market={market}
        fileToOpen={fileToOpen} setFileToOpen={setFileToOpen} agentToOpen={agentToOpen} onFollowStrategy={onFollowStrategy} onMonitor={onMonitor} onOpenRef={onOpenRef}
        onOpenProject={id => { const p = state?.projects.find(x => x.id === id); if (p) selectProject(p); }} onCreateProject={() => setSharedOpen(true)} expanded={maximized} setExpanded={setMaximized}/>
    </section>
    {sharingOpen && <LabShare project={sharingOpen} onClose={() => setSharingOpen(null)} onChanged={refresh}/>}
    {sharedOpen && <LabSharedProjects localProjects={state?.projects} onClose={() => setSharedOpen(false)} onChanged={refresh} onView={viewConflict} onShare={id => { const p = state?.projects.find(x => x.id === id); if (p) { setSharedOpen(false); setSharingOpen(p); } }} onRemove={id => remove('project', id)} onOpen={async id => { const data = await labRequest<WorkspaceState>('/workspaces'); setState(data); const p = data.projects.find(p => p.id === id); if (p) { selectProject(p); setSharedOpen(false); } }}/>}
  </div>;
}
