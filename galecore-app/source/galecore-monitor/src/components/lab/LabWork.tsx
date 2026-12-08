import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { WorkspaceState, labRequest } from '../../api/lab';
import { Mention } from './labMentions';
import { Drafts, LabChatPane, Queues } from './LabChatPane';
import { LabTabBar, inside } from './LabTabBar';
import { LabOpenMenu, OpenFilter } from './LabOpenMenu';
import { LabHome } from './LabHome';
import { LabAssistant, useAssistant } from './LabAssistant';
import { LabVigil, VigilLinks } from './LabVigil';
import { useVigilando, Vigil } from '../../api/vigilando';
import { LabFiles } from './LabFiles';
import { LabFilePanel, isBoardRecipe } from './LabFilePanel';
import { LabShadow } from '../../pages/LabShadow';
import { Gex, LabChartContext } from '../../pages/Gex';
import { Agentes } from '../../pages/Agentes';
import { stem, Overview } from './LabProyecto';
import { strategyName } from '../shadow/panelPresentation';
import { useGexStore } from '../../store/useGexStore';
import { useAppConfigStore } from '../../store/useAppConfigStore';
import { parseWatchlist } from '../ticker/watchlistPrefs';
import type { ConnectionStatus } from '../../socket/useMarketSocket';
import { DEFAULT_PROJECT, MESA, focusInicio, MIN_RATIO, TabType, Workspace, WorkTab, activeProject, allTabs, closeTab, findTab, isEmpty, isNewChat, makeTab, moveToProject, nudge, openSplit, openTab, retarget, setRatio, setTabAlias, visibleUids } from './labTabs';
import { isTextField, workspaceActions } from './labActions';
import { COLORS, projectColor } from './labColors';
import { useLabOrganization } from '../../store/useLabOrganization';
import { cachedOverview, loadOverview } from './labOverview';
import { StatusBar } from '../layout/StatusBar';
import { useAccountStore } from '../../store/useAccountStore';
import { Mesa } from '../mesa/Mesa';
import { DecisionTab } from '../mesa/DecisionTab';
import { MesaContext, MesaWork } from '../mesa/MesaLayout';
import { useChatRefs } from './chatRefs';
import { useMesaStore } from '../../store/useMesaStore';
import { useFichas } from '../mesa/useFichas';
import { Resumen } from '../../pages/Resumen';
import type { Tab } from '../layout/TabNav';
import './LabWork.css';

export interface MarketProps { subscribeSymbol: (symbol: string) => void; unsubscribeSymbol: (symbol: string) => void; socketStatus: ConnectionStatus }
const noop = () => {};

/** Pone el símbolo en el store de Mercado (fijándolo si hace falta) para que el gráfico lo muestre. Devuelve si se pudo. */
async function showSymbol(symbol: string): Promise<boolean> {
  let store = useGexStore.getState();
  if (!store.rules) { await store.loadRules(); store = useGexStore.getState(); }
  if (store.rulesError) return false;
  const selected = store.tickers.includes(symbol) || store.adHocSymbols.includes(symbol) ? symbol : store.pinAdHoc(symbol);
  if (!selected) return false;
  store.setSelectedSymbol(selected);
  return true;
}

/** Gráfico de una pestaña: al enfocarla, el símbolo de la pestaña pasa a Mercado. Se monta sólo el visible. */
function ChartView({ symbol, market, lab }: { symbol: string; market: MarketProps; lab?: LabChartContext }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { let live = true; setFailed(false); showSymbol(symbol).then(ok => { if (live && !ok) setFailed(true); }); return () => { live = false; }; }, [symbol]);
  return <div className="wt-chart">
    {failed && <p className="lab-chat-error" role="alert">No se pudo abrir el gráfico de {symbol}: la búsqueda de símbolos nuevos no está habilitada.</p>}
    <div className="wt-chart-body"><Gex compact externalWatchlist hideMetrics lab={lab} subscribeSymbol={market.subscribeSymbol} unsubscribeSymbol={market.unsubscribeSymbol} socketStatus={market.socketStatus}/></div>
  </div>;
}

const baseName = (path: string) => path.split('/').pop() || path;
const MIN_SIDE = 360;

/** Área central del Lab (WS-0107): barra de pestañas tipo Chrome y la vista (única o dividida) de lo enfocado. */
export function LabWork({ ws, setWs, projectName, state, live, blocked, error, onRetry, onError, drafts, setDrafts, queues, setQueues, pieces, refresh, market = { subscribeSymbol: noop, unsubscribeSymbol: noop, socketStatus: 'disconnected' }, fileToOpen, onFollowStrategy, onMonitor, onOpenProject, onCreateProject, expanded, setExpanded, onNavigate = noop }: {
  ws: Workspace; setWs: React.Dispatch<React.SetStateAction<Workspace>>; projectName: (project: string) => string; state: WorkspaceState | null;
  live: boolean; blocked: boolean; error: string; onRetry: () => void; onError: (message: string) => void;
  drafts: Drafts; setDrafts: React.Dispatch<React.SetStateAction<Drafts>>; queues: Queues; setQueues: React.Dispatch<React.SetStateAction<Queues>>; pieces: Mention[]; refresh: () => Promise<void> | void;
  market?: MarketProps; fileToOpen?: string; setFileToOpen: (path?: string) => void; onFollowStrategy?: (spec: string) => void; onMonitor: () => void;
  /** Abrir un proyecto que no estaba en la barra / crear uno nuevo (lo mismo que en la lista de proyectos). */ onOpenProject?: (id: string) => void; onCreateProject?: () => void;
  expanded: boolean; setExpanded: (value: boolean) => void; onNavigate?: (tab: Tab) => void;
}) {
  const projectId = activeProject(ws);
  /** Menú «Agregar a <proyecto>»: de qué proyecto es y con qué filtro se abre. */
  const [menu, setMenu] = useState<{ filter: OpenFilter; project: string } | null>(null);
  const [dragUid, setDragUid] = useState<string | null>(null);
  /** Menú corto de clic derecho sobre el fondo de un panel (cerrar, quitar de la vista, abrir a la derecha). */
  const [paneMenu, setPaneMenu] = useState<{ uid: string; x: number; y: number } | null>(null);
  const organization = useLabOrganization(s => s.organization), organize = useLabOrganization(s => s.organize), hydrate = useLabOrganization(s => s.hydrate);
  useEffect(() => { hydrate(); }, [hydrate]);
  // Precarga de a uno las portadas de los proyectos abiertos que todavía no se leyeron: el primer clic en la casita ya la encuentra.
  const openProjects = ws.groups.map(g => g.id).join('|');
  useEffect(() => {
    let live = true;
    (async () => { for (const id of openProjects.split('|')) { if (!live) return; if (id && id !== MESA && !cachedOverview(id)) await loadOverview(id).catch(() => undefined); } })();
    return () => { live = false; };
  }, [openProjects]);
  /** El color de cada proyecto es uno solo: el de la lista del Lab. */
  // La Mesa no es un proyecto: lleva el color de marca.
  const colorOf = useCallback((id: string) => id === MESA ? '#19d3c5' : projectColor(organization, id), [organization]);
  const plus = useRef<HTMLElement | null>(null);   // el botón ＋ del que cuelga el menú abierto
  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const tickers = useAppConfigStore(s => s.tickers);
  const adHoc = useGexStore(s => s.adHocSymbols);
  const projectOf = useCallback((id: string) => state?.projects.find(p => p.id === id), [state]);
  const label = useCallback((id: string) => ws.prefs[id]?.alias || projectName(id), [ws.prefs, projectName]);
  const visible = visibleUids(ws);
  // Turnos de chat terminados por proyecto (de «running» a otro estado): los archivos abiertos de ese proyecto se vuelven a leer.
  const chatStates = useRef<Record<string, string>>({});
  const [turns, setTurns] = useState<Record<string, number>>({});
  useEffect(() => {
    const prev = chatStates.current, next: Record<string, string> = {}, done: string[] = [];
    for (const c of state?.chats || []) { next[c.id] = c.state; if (prev[c.id] === 'running' && c.state !== 'running') done.push(c.project); }
    chatStates.current = next;
    if (done.length) setTurns(t => { const n = { ...t }; for (const p of done) n[p] = (n[p] || 0) + 1; return n; });
  }, [state]);
  const split = ws.split;
  // Asistente (paso 2): aparece solo con una única vista (chat o portada) y lugar; sus avisos se consultan acá mientras el Chat está a la vista.
  const focusType = findTab(ws, ws.focus)?.tab.type;
  const vig = useVigilando(null, true);
  // Sobre la Mesa el costado es el detalle de la cartera: el Asistente (de un proyecto) no aplica.
  const asst = useAssistant({ live, stage, vigils: vig.items, single: !split && projectId !== MESA && (focusType === 'chat' || focusType === 'home') });
  const fichas = useFichas();
  const [agentRequest, setAgentRequest] = useState<{ project: string; id: string; seq: number } | null>(null);
  /** Clic en un agente del asistente: abre la portada del proyecto en la vista de ese agente. */
  const openAgent = (id: string) => { setAgentRequest(r => ({ project: projectId, id, seq: (r?.seq || 0) + 1 })); setWs(w => openTab(w, makeTab('home', '', activeProject(w)))); };

  /** Título de cada tablero como receta ya leído (el nombre de su pestaña). */
  const [boardTitles, setBoardTitles] = useState<Record<string, string>>({});
  const onBoardTitle = useCallback((path: string, title: string) => setBoardTitles(t => t[path] === title ? t : { ...t, [path]: title }), []);
  const labelOf = useCallback((t: WorkTab): string => {
    if (t.alias) return t.alias;
    if (t.type === 'home') return t.project === MESA ? 'Mesa' : 'Portada';
    if (t.type === 'decision') { const d = fichas.pending.find(p => p.ficha.id === t.id)?.ficha.decision; return d ? (d.length > 42 ? d.slice(0, 40) + '…' : d) : 'Decisión'; }
    if (t.type === 'cuentas') return 'Cuentas';
    if (t.type === 'cartera') return 'Cartera';
    if (t.type === 'chat') return isNewChat(t) ? 'Chat nuevo' : state?.chats.find(c => c.id === t.id)?.title || 'Chat';
    if (t.type === 'chart') return t.id;
    if (t.type === 'file') return stem(baseName(t.id));
    if (t.type === 'board') return boardTitles[t.id] || stem(baseName(t.id));
    if (t.type === 'files') return 'Archivos';
    if (t.type === 'agents') return 'Agentes';
    if (t.type === 'watch') return vig.items.find(v => v.id === t.id)?.name || 'Vigilancia';
    return strategyName(t.id);
  }, [state, boardTitles, vig.items, fichas.pending]);
  const symbols = useMemo(() => {
    let watch: string[] = [];
    try { const w = parseWatchlist(JSON.parse(localStorage.getItem('galecore.watchlist') || 'null')); if (w) watch = w.groups.flatMap(g => g.symbols); } catch { /* sin lista guardada */ }
    return Array.from(new Set([...tickers, ...watch, ...adHoc].map(s => s.toUpperCase())));
  }, [tickers, adHoc, menu]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Con la vista dividida, lo que se abre desde adentro de un panel (`from`) va al otro lado; desde la barra reemplaza el lado enfocado. */
  const open = (type: TabType, id = '', project = projectId, from?: string) => { setMenu(null); setWs(w => openTab(w, makeTab(type === 'file' && isBoardRecipe(id) ? 'board' : type, id, project), from ? { from } : undefined)); };
  const pick = (type: TabType, id: string) => { const project = menu?.project ?? projectId; setMenu(null); open(type, id, project); window.setTimeout(() => plus.current?.focus(), 0); };
  /** Abre el menú «Agregar a» de un proyecto anclado a su ＋ (si el grupo está colapsado, a su bloque). */
  const openMenuFor = useCallback((project: string, filter: OpenFilter = 'all', anchor?: HTMLElement | null) => {
    const block = Array.from(root.current?.querySelectorAll<HTMLElement>('.wt-block') || []).find(b => b.getAttribute('aria-label') === 'Proyecto ' + label(project));
    plus.current = anchor || block?.querySelector<HTMLElement>('.wt-add') || block || root.current?.querySelector<HTMLElement>('.wt-bar') || null;
    setMenu({ filter, project });
  }, [label]);
  const onAdd = (project: string, anchor: HTMLElement) => { if (menu?.project === project) setMenu(null); else openMenuFor(project, 'all', anchor); };
  const closeMenu = useCallback(() => { setMenu(null); plus.current?.focus(); }, []);

  // Acciones de la barra: lo de la disposición es local; renombrar o mover un chat pasa por el Lab.
  const actions = useMemo(() => {
    const base = workspaceActions(setWs);
    return {
      ...base,
      dragging: setDragUid,
      color: (project: string, color: string) => organize(o => ({ ...o, colors: { ...o.colors, ['p:' + project]: color as keyof typeof COLORS } })),
      renameTab: (uid: string, name: string) => {
        const hit = findTab(ws, uid), title = name.trim();
        if (!hit || !title) return;
        if (hit.tab.type !== 'chat' || isNewChat(hit.tab)) { setWs(w => setTabAlias(w, uid, title)); return; }
        labRequest('/chats/' + hit.tab.id + '/rename', { title }).then(() => refresh()).catch(e => onError(e instanceof Error ? e.message : 'No se pudo renombrar.'));
      },
      moveChat: (uid: string, project: string, before?: string) => {
        const hit = findTab(ws, uid);
        if (!hit || hit.tab.project === project) return;
        if (isNewChat(hit.tab)) { setWs(w => moveToProject(w, uid, project, before)); return; }
        labRequest('/chats/' + hit.tab.id + '/move', { project }).then(() => { setWs(w => moveToProject(w, uid, project, before)); return refresh(); })
          .catch(e => onError(e instanceof Error ? e.message : 'No se pudo mover el chat.'));
      },
    };
  }, [ws, setWs, refresh, onError, organize]);

  useEffect(() => {
    if (!paneMenu) return;
    const close = () => setPaneMenu(null);
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    window.addEventListener('pointerdown', close); window.addEventListener('keydown', key, true); window.addEventListener('blur', close);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', key, true); window.removeEventListener('blur', close); };
  }, [paneMenu]);
  /** Clic derecho en una zona sin interacción propia del panel: el menú nativo queda para campos de texto, links, botones, texto seleccionado y lo que ya usa el clic derecho. */
  const paneContext = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement, pane = target.closest?.('.wt-pane') as HTMLElement | null, uid = pane?.dataset.uid;
    if (e.defaultPrevented || !uid || isTextField(target) || target.closest?.('a, button, select, [role="button"], [role="tab"], [role="menuitem"], .wt-menu') || window.getSelection?.()?.toString()) return;
    e.preventDefault(); setPaneMenu({ uid, ...inside(root.current, e.clientX, e.clientY) });
  };
  const paneTab = paneMenu ? findTab(ws, paneMenu.uid)?.tab : undefined;

  // Ampliar: Esc restaura (en la captura, antes que el Esc del chat, que corta la respuesta).
  useEffect(() => {
    if (!expanded) return;
    const on = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if ((e.target as HTMLElement | null)?.closest?.('[role="dialog"], [role="listbox"], [role="combobox"], .wt-menu, .lab-rename')) return;
      e.preventDefault(); setExpanded(false);
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [expanded, setExpanded]);
  // Ctrl+T / Cmd+T: el menú «Agregar a» del proyecto de la pestaña enfocada (el navegador puede no dejarlo; no se insiste).
  useEffect(() => {
    if (!live) return;
    const on = (e: KeyboardEvent) => {
      if ((!e.ctrlKey && !e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 't') return;
      e.preventDefault(); openMenuFor(activeProject(ws));
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [live, ws, openMenuFor]);
  // Ctrl+Mayús+←/→ mueve la pestaña enfocada un lugar.
  useEffect(() => {
    if (!live) return;
    const on = (e: KeyboardEvent) => {
      if (!e.ctrlKey || !e.shiftKey || e.altKey || e.metaKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || isTextField(e.target)) return;
      e.preventDefault(); setWs(w => nudge(w, w.focus, e.key === 'ArrowLeft' ? -1 : 1));
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [live, setWs]);

  // ── Vista dividida: lugar de cada pestaña visible ──
  const ratio = split?.ratio ?? 1;
  const slot = (uid: string): React.CSSProperties | undefined => {
    if (!split) return uid === ws.focus ? { left: 0, right: 0 } : undefined;
    if (uid === split.left) return { left: 0, right: `calc(${(1 - ratio) * 100}% + 3px)` };
    if (uid === split.right) return { left: `calc(${ratio * 100}% + 3px)`, right: 0 };
    return undefined;
  };
  const limit = (r: number) => { const w = stage.current?.offsetWidth || 0, lo = w ? Math.min(0.5, MIN_SIDE / w) : MIN_RATIO; return Math.min(1 - lo, Math.max(lo, r)); };
  const dragDivider = (e: React.PointerEvent<HTMLDivElement>) => { if (e.currentTarget.hasPointerCapture(e.pointerId) && stage.current) setWs(w => setRatio(w, limit(inside(stage.current, e.clientX, 0).x / (stage.current!.offsetWidth || 1)))); };
  const paneProps = (uid: string, project: string) => ({
    'data-uid': uid,
    style: { ...slot(uid), '--pc': colorOf(project) } as React.CSSProperties,
    onPointerDownCapture: () => { if (split && ws.focus !== uid) setWs(w => w.split && (w.split.left === uid || w.split.right === uid) ? { ...w, focus: uid } : w); },
  });
  const paneClass = (uid: string) => 'wt-pane' + (visible.includes(uid) ? '' : ' off') + (split && ws.focus === uid ? ' focused' : '');

  /** Lo que el gráfico de una pestaña sabe de su proyecto: chats y archivos (la portada ya leída) y cómo abrirlos (WS-0107). */
  const chartContext = (t: WorkTab): LabChartContext => {
    const overview = cachedOverview<Overview>(t.project);
    return {
      chats: (state?.chats || []).filter(c => c.project === t.project).map(c => ({ id: c.id, title: c.title })),
      files: [...(overview?.files || []), ...(overview?.boards || [])].map(f => ({ path: f.path, name: f.name, title: f.title })),
      onOpenChat: (id, project) => open('chat', id, project || t.project, t.uid),
      onOpenFile: path => open('file', path, t.project, t.uid),
      onOpenVigil: id => open('watch', id, t.project, t.uid),
    };
  };
  /** Lo que la ficha de una vigilancia puede abrir: su estrategia (si tiene pestaña), su chat de origen y «Editar en el chat». */
  const vigilLinks = (v: Vigil, t: WorkTab): VigilLinks => {
    const project = v.rule?.project || v.agent?.project || t.project;
    const named = v.rule?.strategy || v.agent?.purpose?.name;
    const norm = (x: string) => x.trim().toLowerCase();
    const strat = named && v.agent?.purpose?.kind !== 'study'
      ? cachedOverview<Overview>(project)?.strategies?.find(s => norm(s.name || s.id) === norm(named) || norm(s.id) === norm(named)) : undefined;
    const chatId = v.rule?.from_chat || v.agent?.from_chat;
    const chat = chatId ? state?.chats.find(c => c.id === chatId) : undefined;
    const text = `Sobre: ${v.rule ? v.what : v.name}`;
    return {
      strategy: strat ? { id: strat.id, name: strat.name || strat.id } : undefined,
      chat: chat ? { id: chat.id, title: chat.title } : undefined,
      onOpenStrategy: id => open('strat', id, project, t.uid),
      onOpenChat: id => open('chat', id, chat?.project || project, t.uid),
      onEdit: () => {
        if (chat) { const key = chat.project + '/' + chat.id; setDrafts(d => ({ ...d, [key]: d[key]?.trim() ? d[key] : text })); open('chat', chat.id, chat.project, t.uid); return; }
        const tab = makeTab('chat', '', project);
        setDrafts(d => ({ ...d, ['new:' + tab.uid]: text }));
        setWs(w => openTab(w, tab, { from: t.uid }));
      },
    };
  };
  // ── Mesa (WS-0118): la Mesa, la Cartera y las decisiones abren pestañas y el chat con los mecanismos del Lab.
  const chatId = useMesaStore(s => s.chatId), setChatId = useMesaStore(s => s.setChatId);
  // El chat de la mesa es un hilo de «Personal» (o del primer proyecto): se ve al costado o en su pestaña, el mismo hilo.
  const mesaProject = state?.projects.find(p => p.id === DEFAULT_PROJECT)?.id ?? state?.projects[0]?.id ?? DEFAULT_PROJECT;
  /** Volver a Inicio desde una decisión: se cierra su pestaña (no se acumulan) y se enfoca la portada. */
  const toMesa = (uid?: string) => setWs(w => focusInicio(uid ? closeTab(w, uid) : w));
  const mesaWork: MesaWork = {
    renderChat: ({ live: on }) => <LabChatPane project={projectOf(mesaProject)} projectId={mesaProject} state={state} chatId={chatId}
      draftId={chatId ? mesaProject + '/' + chatId : 'new:mesa'} live={live && on} focused={live && on} blocked={blocked || !on} pieces={pieces}
      drafts={drafts} setDrafts={setDrafts} queues={queues} setQueues={setQueues} onChatId={setChatId}
      onOpenFile={path => open('file', path, mesaProject)} refresh={refresh} welcome="Preguntá lo que quieras"/>,
    askAbout: ref => useChatRefs.getState().attach(chatId ? mesaProject + '/' + chatId : 'new:mesa', ref),
    openChatTab: () => { if (chatId) setWs(w => openTab(w, makeTab('chat', chatId, mesaProject))); },
    // Desde Inicio o Cartera el gráfico se abre en Mercado (Inicio no es un espacio de pestañas).
    openChart: symbol => { void showSymbol(symbol).then(ok => { if (ok) onNavigate('gex'); }); },
    renderChart: symbol => <ChartView key={symbol} symbol={symbol} market={market}/>,
    openDecision: id => setWs(w => openTab(w, makeTab('decision', id, MESA))),
    openChat: (project, id) => setWs(w => openTab(w, makeTab('chat', id, project))),
    openAgentes: () => onNavigate('agentes'),
    recientes: (state?.chats ?? []).map(c => ({ id: c.id, project: c.project, projectName: label(c.project), title: c.title, at: c.turnStartedAt || Date.parse(c.createdAt ?? '') || 0 }))
      .filter(c => c.at > 0).sort((x, y) => y.at - x.at),
  };
  const viewOf = (t: WorkTab): React.ReactNode => {
    const project = projectOf(t.project);
    switch (t.type) {
      case 'decision': return <div className="wt-fill"><DecisionTab id={t.id} onBack={() => toMesa(t.uid)}/></div>;
      case 'cuentas': return <div className="wt-scroll"><Resumen onNavigate={onNavigate}/></div>;
      case 'home': return project ? <div className="wt-scroll"><LabHome project={project} name={label(t.project)} color={colorOf(t.project)} running={!!state?.chats.some(c => c.project === t.project && c.state === 'running')}
        onNewChat={() => open('chat', '', t.project, t.uid)} onChart={() => openMenuFor(t.project, 'chart')} onOpenMenu={() => openMenuFor(t.project)}
        onOpenChat={id => open('chat', id, t.project, t.uid)} onOpenFile={path => open('file', path, t.project, t.uid)} onOpenBoard={path => open('board', path, t.project, t.uid)} onDesign={n => open('strat', n, t.project, t.uid)} onResults={onFollowStrategy ? n => onFollowStrategy(n) : undefined} agent={agentRequest?.project === t.project ? agentRequest : undefined}/></div>
        : <p className="wt-note" role="status">{error ? 'Sin conexión con el Lab.' : 'Leyendo el proyecto…'}</p>;
      case 'chart': return <ChartView key={t.uid} symbol={t.id} market={market} lab={chartContext(t)}/>;
      case 'file': case 'board': return project ? <div className="wt-file"><LabFilePanel key={t.type + t.id} projectId={t.project} folder={project.relative} path={t.id} board={t.type === 'board'} turns={turns[t.project] || 0}
        onOpen={path => open('file', path, t.project, t.uid)} market={market} onTitle={onBoardTitle}
        chats={state?.chats.filter(c => c.project === t.project)} onOpenChat={id => open('chat', id, t.project, t.uid)}/></div> : null;
      case 'agents': return <div className="wt-scroll"><Agentes/></div>;
      case 'watch': return <div className="wt-scroll"><LabVigil key={t.id} id={t.id} vig={vig} links={v => vigilLinks(v, t)}/></div>;
      case 'strat': return <div className="wt-scroll"><LabShadow key={t.project + t.id} mode="design" project={project} strategy={t.id} onChat={() => open('chat', '', t.project, t.uid)} onMonitor={onMonitor}/></div>;
      default: return null;   // chats y archivos quedan montados abajo
    }
  };
  const tabs = allTabs(ws);
  const chats = tabs.filter(t => t.type === 'chat');
  const explorers = tabs.filter(t => t.type === 'files');
  // La Mesa y la Cartera quedan montadas (como los chats): al volver conservan ámbito, filtros, selección y scroll.
  const isMesa = (t: WorkTab) => t.type === 'home' && t.project === MESA;
  const mesas = tabs.filter(isMesa);
  const viewTabs = visible.map(uid => findTab(ws, uid)?.tab).filter((t): t is WorkTab => !!t && t.type !== 'chat' && t.type !== 'files' && !isMesa(t));
  const accountUpdate = useAccountStore(s => s.lastUpdate);
  return <MesaContext.Provider value={mesaWork}><div ref={root} className={'lab-work' + (expanded ? ' expanded' : '')} data-expanded={expanded}>
    {projectId !== MESA && <LabTabBar ws={ws} container={root} nameOf={label} colorOf={colorOf} projects={(state?.projects || []).map(p => ({ id: p.id, name: label(p.id) }))} labelOf={labelOf} on={actions}
      addOpen={menu?.project ?? null} onAdd={onAdd} onOpenProject={id => onOpenProject?.(id)} onCreateProject={onCreateProject} assistant={expanded || projectId === MESA ? undefined : { count: asst.count, open: asst.on, onToggle: asst.toggle }} expanded={expanded} onExpand={() => setExpanded(!expanded)} status={expanded ? <StatusBar connectionStatus={market.socketStatus} lastUpdate={accountUpdate}/> : undefined}/>}
    {menu && <LabOpenMenu key={menu.project} anchor={plus} projectId={menu.project} title={'Agregar a ' + label(menu.project)} state={state} symbols={symbols} initialFilter={menu.filter} onPick={pick} onClose={closeMenu}/>}
    {error && <div className="lab-chat-error wt-banner" role="alert">{error}<button type="button" onClick={onRetry}>Reintentar conexión</button></div>}
    <div ref={stage} className={'wt-stage' + (split ? ' split' : '') + (asst.docked ? ' withasst' : '')} onContextMenu={paneContext}>
      {isEmpty(ws) && <div className="wt-empty">
        <p>No tenés nada abierto.</p>
        <button type="button" className="wt-act pri" onClick={() => setWs(w => openTab(w, makeTab('chat', '', 'personal')))}>Nuevo chat</button>
        {!!state?.projects.length && <div className="wt-empty-list" role="group" aria-label="Abrir un proyecto">
          {state.projects.map(p => <button key={p.id} type="button" className="wt-act" onClick={() => onOpenProject?.(p.id)}><i style={{ background: colorOf(p.id) }}/>{label(p.id)}</button>)}
        </div>}
      </div>}
      {viewTabs.map(t => <div key={t.uid} className={paneClass(t.uid)} {...paneProps(t.uid, t.project)}>{viewOf(t)}</div>)}
      {chats.map(p => {
        const shown = visible.includes(p.uid), focused = live && ws.focus === p.uid;
        return <div key={p.uid} className={paneClass(p.uid)} aria-hidden={!shown} {...paneProps(p.uid, p.project)}>
          <LabChatPane project={projectOf(p.project)} projectId={p.project} state={state} chatId={isNewChat(p) ? null : p.id} draftId={isNewChat(p) ? 'new:' + p.uid : p.project + '/' + p.id}
            live={live && shown} focused={focused} blocked={blocked || !shown} pieces={pieces} drafts={drafts} setDrafts={setDrafts} queues={queues} setQueues={setQueues}
            onChatId={id => setWs(w => id ? retarget(w, p.uid, id) : closeTab(w, p.uid))} onOpenFile={path => open('file', path, p.project, p.uid)} refresh={refresh}/>
        </div>;
      })}
      {mesas.map(p => <div key={p.uid} className={paneClass(p.uid)} aria-hidden={!visible.includes(p.uid)} {...paneProps(p.uid, p.project)}><div className="wt-fill"><Mesa visible={live && visible.includes(p.uid)}/></div></div>)}
      {explorers.map(p => <div key={p.uid} className={paneClass(p.uid)} aria-hidden={!visible.includes(p.uid)} {...paneProps(p.uid, p.project)}>
        <LabFiles key={p.project} projectId={p.project} folder={projectOf(p.project)?.relative} openPath={p.project === projectId ? fileToOpen : undefined} shared={!!projectOf(p.project)?.shared && projectOf(p.project)?.following !== false} unsynced={projectOf(p.project)?.syncState === 'pending'} onSynced={refresh}/>
      </div>)}
      {split && <div className="wt-divider" role="separator" tabIndex={0} aria-orientation="vertical" aria-label="Ancho de las dos vistas" aria-valuemin={Math.round(MIN_RATIO * 100)} aria-valuemax={100 - Math.round(MIN_RATIO * 100)} aria-valuenow={Math.round(ratio * 100)}
        title="Arrastrá para ajustar · doble clic para dejar mitad y mitad" style={{ left: `calc(${ratio * 100}% - 3px)` }}
        onPointerDown={e => { if (e.button !== 0) return; e.currentTarget.focus(); e.currentTarget.setPointerCapture(e.pointerId); }} onPointerMove={dragDivider}
        onPointerUp={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); }}
        onDoubleClick={() => setWs(w => setRatio(w, 0.5))}
        onKeyDown={e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); setWs(w => w.split ? setRatio(w, limit(w.split.ratio + (e.key === 'ArrowLeft' ? -0.02 : 0.02))) : w); } }}/>}
      {dragUid && <div className="wt-dropzone" role="presentation" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); const uid = dragUid; setDragUid(null); if (uid) setWs(w => openSplit(w, uid)); }}><span>Abrir a la derecha</span></div>}
      {expanded && !asst.on && <button type="button" className="wt-asst-btn wt-asst-float" aria-label={'Asistente' + (asst.count ? `, ${asst.count} ${asst.count === 1 ? 'aviso nuevo' : 'avisos nuevos'}` : '')} title="Avisos y agentes del proyecto" onClick={asst.toggle}>Asistente{asst.count > 0 && <em>{asst.count}</em>}</button>}
      {asst.on && <LabAssistant assistant={asst} projectId={projectId} projectName={label(projectId)} onOpenAgent={openAgent} onOpenVigil={id => open('watch', id)}/>}
    </div>
    {paneMenu && paneTab && <div className="wt-menu" role="menu" aria-label="Pestaña" style={{ left: paneMenu.x, top: paneMenu.y }} onPointerDown={e => e.stopPropagation()}>
      {split && visible.includes(paneMenu.uid) ? <>
        <button type="button" role="menuitem" onClick={() => { setPaneMenu(null); actions.leaveSplit(paneMenu.uid); }}>Quitar de la vista</button>
        <button type="button" role="menuitem" onClick={() => { setPaneMenu(null); actions.swapSplit(paneMenu.uid); }}>{paneMenu.uid === split.left ? 'Mover a la derecha' : 'Mover a la izquierda'}</button>
      </> : paneTab.type !== 'home' && <button type="button" role="menuitem" onClick={() => { setPaneMenu(null); actions.close(paneMenu.uid); }}>Cerrar pestaña</button>}
      {!split && <button type="button" role="menuitem" onClick={() => { setPaneMenu(null); actions.openRight(paneMenu.uid); }}>Abrir a la derecha</button>}
    </div>}
  </div></MesaContext.Provider>;
}
