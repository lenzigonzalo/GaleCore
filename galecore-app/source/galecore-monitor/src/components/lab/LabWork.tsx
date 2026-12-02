import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChatUsage, WorkspaceProject, WorkspaceState } from '../../api/lab';
import { Mention } from './labMentions';
import { Drafts, LabChatPane, Queues } from './LabChatPane';
import { LabTabBar } from './LabTabBar';
import { LabOpenMenu, OpenFilter } from './LabOpenMenu';
import { LabHome } from './LabHome';
import { LabFiles } from './LabFiles';
import { LabFilePanel } from './LabFilePanel';
import { LabShadow } from '../../pages/LabShadow';
import { Gex } from '../../pages/Gex';
import { Agentes } from '../../pages/Agentes';
import { stem } from './LabProyecto';
import { strategyName } from '../shadow/panelPresentation';
import { useGexStore } from '../../store/useGexStore';
import { useAppConfigStore } from '../../store/useAppConfigStore';
import { parseWatchlist } from '../ticker/watchlistPrefs';
import type { ConnectionStatus } from '../../socket/useMarketSocket';
import { TabType, Workspace, WorkTab, activeTab, allTabs, closeGroup, closeTab, createGroup, findGroupByName, focusTab, isNewChat, makeTab, moveTab, openTab, projectColor, renameGroup, retarget, setActiveGroup } from './labTabs';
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
function ChartView({ symbol, market }: { symbol: string; market: MarketProps }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { let live = true; setFailed(false); showSymbol(symbol).then(ok => { if (live && !ok) setFailed(true); }); return () => { live = false; }; }, [symbol]);
  return <div className="wt-chart">
    {failed && <p className="lab-chat-error" role="alert">No se pudo abrir el gráfico de {symbol}: la búsqueda de símbolos nuevos no está habilitada.</p>}
    <div className="wt-chart-body"><Gex compact externalWatchlist hideMetrics subscribeSymbol={market.subscribeSymbol} unsubscribeSymbol={market.unsubscribeSymbol} socketStatus={market.socketStatus}/></div>
  </div>;
}

const baseName = (path: string) => path.split('/').pop() || path;

/** Área central del Lab (WS-0107): barra de pestañas y la vista de la pestaña activa. */
export function LabWork({ ws, setWs, project, projectId, projectName, state, live, blocked, error, onRetry, drafts, setDrafts, queues, setQueues, pieces, refresh, market = { subscribeSymbol: noop, unsubscribeSymbol: noop, socketStatus: 'disconnected' }, fileToOpen, setFileToOpen, onUsage, onFollowStrategy, onMonitor, expanded, setExpanded }: {
  ws: Workspace; setWs: React.Dispatch<React.SetStateAction<Workspace>>; project?: WorkspaceProject; projectId: string; projectName: string; state: WorkspaceState | null;
  live: boolean; blocked: boolean; error: string; onRetry: () => void;
  drafts: Drafts; setDrafts: React.Dispatch<React.SetStateAction<Drafts>>; queues: Queues; setQueues: React.Dispatch<React.SetStateAction<Queues>>; pieces: Mention[]; refresh: () => Promise<void> | void;
  market?: MarketProps; fileToOpen?: string; setFileToOpen: (path?: string) => void; onUsage: (usage?: ChatUsage) => void; onFollowStrategy?: (spec: string) => void; onMonitor: () => void;
  expanded: boolean; setExpanded: (value: boolean) => void;
}) {
  const color = projectColor(projectId);
  const current = activeTab(ws);
  const [menu, setMenu] = useState<{ filter: OpenFilter } | null>(null);
  const plus = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const tickers = useAppConfigStore(s => s.tickers);
  const adHoc = useGexStore(s => s.adHocSymbols);
  const running = !!state?.chats.some(c => c.project === projectId && c.state === 'running');

  // Chats con su panel montado: uno por chat aunque esté en dos grupos (si no, la cola de mensajes saldría dos veces).
  const panes = useMemo(() => { const seen = new Set<string>(); return allTabs(ws).filter(t => t.type === 'chat' && !seen.has(t.id) && !!seen.add(t.id)); }, [ws]);
  const hasFiles = allTabs(ws).some(t => t.type === 'files');
  const labelOf = useCallback((t: WorkTab): string => {
    if (t.type === 'home') return 'Portada';
    if (t.type === 'chat') return isNewChat(t) ? 'Chat nuevo' : state?.chats.find(c => c.id === t.id)?.title || 'Chat';
    if (t.type === 'chart') return t.id;
    if (t.type === 'file') return baseName(t.id);
    if (t.type === 'board') return stem(baseName(t.id));
    if (t.type === 'files') return 'Archivos';
    if (t.type === 'agents') return 'Agentes';
    return strategyName(t.id);
  }, [state]);
  const symbols = useMemo(() => {
    let watch: string[] = [];
    try { const w = parseWatchlist(JSON.parse(localStorage.getItem('galecore.watchlist') || 'null')); if (w) watch = w.groups.flatMap(g => g.symbols); } catch { /* sin lista guardada */ }
    return Array.from(new Set([...tickers, ...watch, ...adHoc].map(s => s.toUpperCase())));
  }, [tickers, adHoc, menu]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = (type: TabType, id = '') => { setMenu(null); setWs(w => openTab(w, makeTab(type, id))); };
  const pick = (type: TabType, id: string) => { setMenu(null); open(type, id); window.setTimeout(() => plus.current?.focus(), 0); };
  const closeMenu = useCallback(() => { setMenu(null); plus.current?.focus(); }, []);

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
  useEffect(() => { if (!current || current.type !== 'chat') onUsage(undefined); }, [current?.uid, current?.type]); // eslint-disable-line react-hooks/exhaustive-deps

  const view = (() => {
    switch (current.type) {
      case 'home': return project ? <div className="wt-scroll"><LabHome project={project} name={projectName} color={color} running={running}
        onNewChat={() => open('chat')} onChart={() => setMenu({ filter: 'chart' })} onOpenMenu={() => setMenu({ filter: 'all' })}
        onOpenChat={id => open('chat', id)} onOpenFile={path => open('file', path)} onOpenBoard={path => open('board', path)} onDesign={n => open('strat', n)} onResults={onFollowStrategy ? n => onFollowStrategy(n) : undefined}/></div>
        : <p className="wt-note" role="status">{error ? 'Sin conexión con el Lab.' : 'Leyendo el proyecto…'}</p>;
      case 'chart': return <ChartView key={current.uid} symbol={current.id} market={market}/>;
      case 'file': case 'board': return project ? <div className="wt-file"><LabFilePanel key={current.type + current.id} projectId={projectId} folder={project.relative} path={current.id} board={current.type === 'board'}
        onOpen={path => open('file', path)}/></div> : null;
      case 'agents': return <div className="wt-scroll"><Agentes/></div>;
      case 'strat': return <div className="wt-scroll"><LabShadow key={projectId + current.id} mode="design" project={project} strategy={current.id} onChat={() => open('chat')} onMonitor={onMonitor}/></div>;
      default: return null;   // chats y archivos quedan montados abajo
    }
  })();
  const chatVisible = current.type === 'chat';
  return <div ref={root} className={'lab-work' + (expanded ? ' expanded' : '')} data-expanded={expanded}>
    <LabTabBar ws={ws} container={root} projectName={projectName} color={color} labelOf={labelOf}
      onFocus={uid => setWs(w => focusTab(w, uid))} onClose={uid => setWs(w => closeTab(w, uid))}
      onMove={(uid, g) => setWs(w => moveTab(w, uid, g))}
      onNewGroup={(name, uid) => setWs(w => { const made = createGroup(w, name); const g = findGroupByName(made, name); return uid && g ? moveTab(made, uid, g.id) : made; })}
      onSwitchGroup={id => setWs(w => setActiveGroup(w, id))} onRenameGroup={(id, name) => setWs(w => renameGroup(w, id, name))} onCloseGroup={id => setWs(w => closeGroup(w, id))}
      menuOpen={!!menu} onToggleMenu={() => setMenu(m => m ? null : { filter: 'all' })} menuButton={plus} expanded={expanded} onExpand={() => setExpanded(!expanded)}/>
    {menu && <LabOpenMenu anchor={plus} projectId={projectId} state={state} symbols={symbols} initialFilter={menu.filter} onPick={pick} onClose={closeMenu}/>}
    {error && <div className="lab-chat-error wt-banner" role="alert">{error}<button type="button" onClick={onRetry}>Reintentar conexión</button></div>}
    <div className="wt-stage">
      {view}
      {panes.map(p => {
        const shown = chatVisible && current.id === p.id;
        const tabUid = p.uid;
        return <div key={p.uid} className={'wt-pane' + (shown ? '' : ' off')} aria-hidden={!shown}>
          <LabChatPane project={project} projectId={projectId} state={state} chatId={isNewChat(p) ? null : p.id} draftId={isNewChat(p) ? 'new:' + p.uid : projectId + '/' + p.id}
            live={live && shown} focused={live && shown} blocked={blocked || !shown} pieces={pieces} drafts={drafts} setDrafts={setDrafts} queues={queues} setQueues={setQueues}
            onChatId={id => setWs(w => id ? retarget(w, tabUid, id) : closeTab(w, tabUid))} onOpenFile={path => open('file', path)} onUsage={onUsage} refresh={refresh}/>
        </div>;
      })}
      {hasFiles && <div className={'wt-pane' + (current.type === 'files' ? '' : ' off')} aria-hidden={current.type !== 'files'}>
        <LabFiles key={projectId} projectId={projectId} folder={project?.relative} openPath={fileToOpen} shared={!!project?.shared && project.following !== false} unsynced={project?.syncState === 'pending'} onSynced={refresh}/>
      </div>}
    </div>
  </div>;
}
