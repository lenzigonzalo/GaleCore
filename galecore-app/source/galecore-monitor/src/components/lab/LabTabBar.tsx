import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Bot, FileText, Folder, Home, LayoutDashboard, Lightbulb, LineChart, Maximize2, Minimize2, MessageSquare, MoreHorizontal, Plus, X } from 'lucide-react';
import { TabType, Workspace, WorkTab, activeTab, groupOf } from './labTabs';

export const TAB_ICON: Record<TabType, React.ComponentType<{ size?: number }>> = { home: Home, chat: MessageSquare, chart: LineChart, file: FileText, board: LayoutDashboard, files: Folder, agents: Bot, strat: Lightbulb };

type Menu = { kind: 'tab'; uid: string; x: number; y: number } | { kind: 'group'; id: string; x: number; y: number };
type Naming = { mode: 'new'; uid?: string; x: number; y: number } | { mode: 'rename'; id: string; name: string; x: number; y: number };

/** Barra de pestañas (WS-0107): proyecto, grupos (sólo si hay más de uno), pestañas del grupo activo, ＋ Abrir y Ampliar. */
/** Punto de pantalla a coordenadas del contenedor posicionado, sea cual sea la unidad con que el navegador informe rects y eventos con el zoom de la app. */
export function inside(container: HTMLElement | null, x: number, y: number) {
  if (!container) return { x, y };
  const r = container.getBoundingClientRect(), k = container.offsetWidth ? r.width / container.offsetWidth : 1;
  return { x: (x - r.left) / (k || 1), y: (y - r.top) / (k || 1) };
}
export function LabTabBar({ ws, container, projectName, color, labelOf, onFocus, onClose, onMove, onNewGroup, onSwitchGroup, onRenameGroup, onCloseGroup, menuOpen, onToggleMenu, menuButton, expanded, onExpand }: {
  ws: Workspace; container: React.RefObject<HTMLElement | null>; projectName: string; color: string; labelOf: (t: WorkTab) => string;
  onFocus: (uid: string) => void; onClose: (uid: string) => void; onMove: (uid: string, group: string) => void;
  onNewGroup: (name: string, uid?: string) => void; onSwitchGroup: (id: string) => void; onRenameGroup: (id: string, name: string) => void; onCloseGroup: (id: string) => void;
  menuOpen: boolean; onToggleMenu: () => void; menuButton: React.RefObject<HTMLButtonElement | null>; expanded: boolean; onExpand: () => void;
}) {
  const group = groupOf(ws), current = activeTab(ws);
  const scroller = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [naming, setNaming] = useState<Naming | null>(null);
  const [name, setName] = useState('');
  // La pestaña activa siempre a la vista, aunque haya muchas.
  useLayoutEffect(() => { (scroller.current?.querySelector('[aria-selected="true"]') as HTMLElement | null)?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' }); }, [current.uid, group.id, group.tabs.length]);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    window.addEventListener('pointerdown', close); window.addEventListener('keydown', key, true); window.addEventListener('blur', close);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', key, true); window.removeEventListener('blur', close); };
  }, [menu]);
  const at = (e: { clientX: number; clientY: number }) => inside(container.current, e.clientX, e.clientY);
  const place = (el: HTMLElement) => { const r = el.getBoundingClientRect(); return inside(container.current, r.left, r.bottom + 2); };
  const startNaming = (n: Naming, initial = '') => { setMenu(null); setName(initial); setNaming(n); };
  const confirmNaming = () => {
    const n = naming; setNaming(null);
    if (!n || !name.trim()) return;
    if (n.mode === 'new') onNewGroup(name, n.uid); else onRenameGroup(n.id, name);
  };
  const others = ws.groups.filter(g => g.id !== group.id);
  const tabMenu = menu?.kind === 'tab' ? menu : null, groupMenu = menu?.kind === 'group' ? menu : null;
  return <div className="wt-bar" role="presentation">
    <div className="wt-project" title={projectName}><i style={{ background: color }}/><strong style={{ boxShadow: `inset 0 -2px 0 ${color}` }}>{projectName}</strong></div>
    {ws.groups.length > 1 && <div className="wt-groups" role="group" aria-label="Grupos de pestañas">{ws.groups.map(g => <span key={g.id} className={'wt-group' + (g.id === group.id ? ' on' : '')} onContextMenu={e => { e.preventDefault(); setMenu({ kind: 'group', id: g.id, ...at(e) }); }}>
      <button type="button" className="wt-group-main" aria-pressed={g.id === group.id} title={g.name} onClick={() => onSwitchGroup(g.id)}>{g.name}</button>
      <button type="button" className="wt-group-more" aria-label={'Opciones del grupo ' + g.name} onClick={e => { e.stopPropagation(); setMenu(menu?.kind === 'group' && menu.id === g.id ? null : { kind: 'group', id: g.id, ...place(e.currentTarget) }); }} onPointerDown={e => e.stopPropagation()}><MoreHorizontal size={13}/></button>
    </span>)}</div>}
    <div className="wt-tabs" role="tablist" aria-label={'Pestañas de ' + group.name} ref={scroller}>
      {group.tabs.map(t => {
        const Icon = TAB_ICON[t.type], on = t.uid === current.uid, label = labelOf(t);
        return <div key={t.uid} className={'wt-tab' + (on ? ' on' : '')} style={{ '--pc': color } as React.CSSProperties} onContextMenu={e => { e.preventDefault(); setMenu({ kind: 'tab', uid: t.uid, ...at(e) }); }}
          onAuxClick={e => { if (e.button === 1) { e.preventDefault(); onClose(t.uid); } }} onMouseDown={e => { if (e.button === 1) e.preventDefault(); }}>
          <button type="button" role="tab" aria-selected={on} title={label} className="wt-tab-main" onClick={() => onFocus(t.uid)}><Icon size={14}/><span>{label}</span></button>
          <button type="button" className="wt-x" aria-label={'Cerrar ' + label} title="Cerrar" onClick={() => onClose(t.uid)}><X size={13}/></button>
        </div>;
      })}
    </div>
    <button type="button" ref={menuButton} className={'wt-btn wt-plus' + (menuOpen ? ' on' : '')} aria-label="Abrir" aria-haspopup="dialog" aria-expanded={menuOpen} title="Abrir un chat, gráfico, archivo o agente" onClick={onToggleMenu}><Plus size={16}/></button>
    <button type="button" className="wt-btn wt-expand" aria-pressed={expanded} aria-label={expanded ? 'Restaurar' : 'Ampliar'} title={expanded ? 'Restaurar (Esc)' : 'Ampliar'} onClick={onExpand}>{expanded ? <Minimize2 size={15}/> : <Maximize2 size={15}/>}</button>
    {tabMenu && <div className="wt-menu" role="menu" style={{ left: tabMenu.x, top: tabMenu.y }} onPointerDown={e => e.stopPropagation()}>
      <div className="wt-menu-title">Mover a</div>
      {others.map(g => <button key={g.id} type="button" role="menuitem" className="wt-menu-sub" onClick={() => { setMenu(null); onMove(tabMenu.uid, g.id); }}>{g.name}</button>)}
      <button type="button" role="menuitem" className="wt-menu-sub" onClick={() => startNaming({ mode: 'new', uid: tabMenu.uid, x: tabMenu.x, y: tabMenu.y })}>Nuevo grupo…</button>
      <div className="wt-menu-sep"/>
      <button type="button" role="menuitem" onClick={() => { setMenu(null); onClose(tabMenu.uid); }}>Cerrar</button>
    </div>}
    {groupMenu && <div className="wt-menu" role="menu" style={{ left: groupMenu.x, top: groupMenu.y }} onPointerDown={e => e.stopPropagation()}>
      <button type="button" role="menuitem" onClick={() => startNaming({ mode: 'rename', id: groupMenu.id, name: '', x: groupMenu.x, y: groupMenu.y }, ws.groups.find(g => g.id === groupMenu.id)?.name)}>Renombrar</button>
      <button type="button" role="menuitem" onClick={() => { setMenu(null); onCloseGroup(groupMenu.id); }}>Cerrar grupo</button>
    </div>}
    {naming && <form className="wt-menu wt-naming" style={{ left: naming.x, top: naming.y }} onSubmit={e => { e.preventDefault(); confirmNaming(); }} onPointerDown={e => e.stopPropagation()}>
      <label>{naming.mode === 'new' ? 'Nombre del grupo' : 'Nuevo nombre'}<input autoFocus value={name} maxLength={40} aria-label={naming.mode === 'new' ? 'Nombre del grupo' : 'Nuevo nombre del grupo'} onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setNaming(null); } }}/></label>
      <div><button type="button" onClick={() => setNaming(null)}>Cancelar</button><button type="submit" className="pri" disabled={!name.trim()}>{naming.mode === 'new' ? 'Crear' : 'Guardar'}</button></div>
    </form>}
  </div>;
}
