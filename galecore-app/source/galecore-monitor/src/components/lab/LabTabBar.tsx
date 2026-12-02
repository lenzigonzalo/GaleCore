import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Bot, FileText, Folder, Home, LayoutDashboard, Lightbulb, LineChart, Maximize2, Minimize2, MessageSquare, Plus, X } from 'lucide-react';
import { PALETTE, ProjectGroup, SubGroup, TabType, Workspace, WorkTab, colorOf, findTab, ordered, visibleUids } from './labTabs';
import type { BarActions } from './labActions';

export const TAB_ICON: Record<TabType, React.ComponentType<{ size?: number }>> = { home: Home, chat: MessageSquare, chart: LineChart, file: FileText, board: LayoutDashboard, files: Folder, agents: Bot, strat: Lightbulb };

type Menu = { kind: 'tab'; uid: string; x: number; y: number } | { kind: 'group'; project: string; x: number; y: number } | { kind: 'sub'; project: string; sub: string; x: number; y: number };
type Naming = { mode: 'newSub'; project: string; uid?: string; x: number; y: number } | { mode: 'renameTab'; uid: string; x: number; y: number } | { mode: 'renameGroup'; project: string; x: number; y: number } | { mode: 'renameSub'; project: string; sub: string; x: number; y: number };
type Drop = { uid: string; after: boolean } | { pill: string } | { sub: string };

/** Punto de pantalla a coordenadas del contenedor posicionado, sea cual sea la unidad con que el navegador informe rects y eventos con el zoom de la app. */
export function inside(container: HTMLElement | null, x: number, y: number) {
  if (!container) return { x, y };
  const r = container.getBoundingClientRect(), k = container.offsetWidth ? r.width / container.offsetWidth : 1;
  return { x: (x - r.left) / (k || 1), y: (y - r.top) / (k || 1) };
}

/** Barra de pestañas tipo Chrome (WS-0107): un grupo por proyecto abierto (etiqueta de color), subgrupos opcionales, fijadas, ＋ Abrir y Ampliar. */
export function LabTabBar({ ws, container, nameOf, projects, labelOf, on, menuOpen, onToggleMenu, menuButton, expanded, onExpand, onUnsplit }: {
  ws: Workspace; container: React.RefObject<HTMLElement | null>; nameOf: (project: string) => string; projects: { id: string; name: string }[];
  labelOf: (t: WorkTab) => string; on: BarActions;
  menuOpen: boolean; onToggleMenu: () => void; menuButton: React.RefObject<HTMLButtonElement | null>; expanded: boolean; onExpand: () => void; /** Con la vista dividida: volver a una sola vista. */ onUnsplit?: () => void;
}) {
  const current = findTab(ws, ws.focus)?.tab, shown = visibleUids(ws);
  const scroller = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [naming, setNaming] = useState<Naming | null>(null);
  const [name, setName] = useState('');
  const [drag, setDrag] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  // La pestaña enfocada siempre a la vista, aunque haya muchas.
  useLayoutEffect(() => { (scroller.current?.querySelector('[aria-selected="true"]') as HTMLElement | null)?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' }); }, [ws.focus]);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    window.addEventListener('pointerdown', close); window.addEventListener('keydown', key, true); window.addEventListener('blur', close);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', key, true); window.removeEventListener('blur', close); };
  }, [menu]);
  const at = (e: { clientX: number; clientY: number }) => inside(container.current, e.clientX, e.clientY);
  const startNaming = (n: Naming, initial = '') => { setMenu(null); setName(initial); setNaming(n); };
  const confirmNaming = () => {
    const n = naming; setNaming(null);
    if (!n || !name.trim()) return;
    if (n.mode === 'newSub') on.newSub(n.project, name, n.uid);
    else if (n.mode === 'renameTab') on.renameTab(n.uid, name);
    else if (n.mode === 'renameGroup') on.renameGroup(n.project, name);
    else on.renameSub(n.project, n.sub, name);
  };
  const endDrag = () => { setDrag(null); setDrop(null); on.dragging(null); };
  const dragged = drag ? findTab(ws, drag) : undefined;
  // Soltar sobre otra pestaña: junto a ella (mismo proyecto) o, si es un chat, en el proyecto de ella.
  const dropOn = (target: WorkTab, after: boolean) => {
    if (!dragged || dragged.tab.uid === target.uid) return;
    if (dragged.tab.project === target.project) on.reorder(dragged.tab.uid, target.uid, after);
    else if (dragged.tab.type === 'chat') { const list = ordered(findTab(ws, target.uid)!.group), i = list.findIndex(t => t.uid === target.uid); on.moveChat(dragged.tab.uid, target.project, after ? list[i + 1]?.uid : target.uid); }
  };
  const overTab = (t: WorkTab) => (e: React.DragEvent) => {
    if (!dragged || dragged.tab.uid === t.uid || (dragged.tab.project !== t.project && dragged.tab.type !== 'chat')) return;
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    setDrop({ uid: t.uid, after: e.clientX > r.left + r.width / 2 });
  };
  const dropClass = (uid: string) => drop && 'uid' in drop && drop.uid === uid ? (drop.after ? ' drop-after' : ' drop-before') : '';

  const tabEl = (t: WorkTab, g: ProjectGroup, color: string) => {
    const Icon = TAB_ICON[t.type], on_ = t.uid === ws.focus, vis = shown.length > 1 && shown.includes(t.uid), label = labelOf(t);
    return <div key={t.uid} className={'wt-tab' + (on_ ? ' on' : vis ? ' vis' : '') + (t.pinned ? ' pinned' : '') + (drag === t.uid ? ' dragging' : '') + dropClass(t.uid)} style={{ '--pc': color } as React.CSSProperties}
      draggable onDragStart={e => { e.dataTransfer.setData('text/plain', t.uid); e.dataTransfer.effectAllowed = 'move'; setDrag(t.uid); on.dragging(t.uid); }} onDragEnd={endDrag}
      onDragOver={overTab(t)} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop(d => d && 'uid' in d && d.uid === t.uid ? null : d); }}
      onDrop={e => { e.preventDefault(); const d = drop && 'uid' in drop ? drop : null; endDrag(); if (d) dropOn(t, d.after); }}
      onContextMenu={e => { e.preventDefault(); setMenu({ kind: 'tab', uid: t.uid, ...at(e) }); }}
      onAuxClick={e => { if (e.button === 1) { e.preventDefault(); on.close(t.uid); } }} onMouseDown={e => { if (e.button === 1) e.preventDefault(); }}>
      <button type="button" role="tab" aria-selected={on_} title={label} aria-label={t.pinned ? label : undefined} className="wt-tab-main" onClick={() => on.focus(t.uid)}><Icon size={14}/>{!t.pinned && <span>{label}</span>}</button>
      {!t.pinned && <button type="button" className="wt-x" aria-label={'Cerrar ' + label} title="Cerrar" onClick={() => on.close(t.uid)}><X size={13}/></button>}
    </div>;
  };
  const subPill = (g: ProjectGroup, s: SubGroup, color: string) => <button key={'s' + s.id} type="button" className={'wt-sub' + (s.collapsed ? ' collapsed' : '') + (drop && 'sub' in drop && drop.sub === s.id ? ' drop' : '')} style={{ '--pc': color } as React.CSSProperties}
    aria-expanded={!s.collapsed} title={s.name} onClick={() => on.toggleSub(g.id, s.id)} onContextMenu={e => { e.preventDefault(); setMenu({ kind: 'sub', project: g.id, sub: s.id, ...at(e) }); }}
    onDragOver={e => { if (dragged && dragged.tab.project === g.id) { e.preventDefault(); setDrop({ sub: s.id }); } }} onDragLeave={() => setDrop(d => d && 'sub' in d && d.sub === s.id ? null : d)}
    onDrop={e => { e.preventDefault(); const d = dragged; endDrag(); if (d && d.tab.project === g.id) on.moveToSub(d.tab.uid, s.id); }}><span>{s.name}</span></button>;
  const block = (g: ProjectGroup) => {
    const color = colorOf(ws, g.id), label = nameOf(g.id), list = ordered(g);
    const pinned = list.filter(t => t.pinned), free = list.filter(t => !t.pinned), ids = new Set(g.subs.map(s => s.id));
    const loose = free.filter(t => !t.sub || !ids.has(t.sub));
    return <div key={g.id} className={'wt-block' + (g.collapsed ? ' collapsed' : '') + (current?.project === g.id ? ' on' : '')} role="group" aria-label={'Proyecto ' + label} style={{ '--pc': color } as React.CSSProperties}>
      <button type="button" aria-label={'Grupo ' + label} className={'wt-pill' + (drop && 'pill' in drop && drop.pill === g.id ? ' drop' : '')} aria-expanded={!g.collapsed} title={label + (g.collapsed ? ' (clic para expandir)' : ' (clic para colapsar)')}
        onClick={() => on.toggleGroup(g.id)} onContextMenu={e => { e.preventDefault(); setMenu({ kind: 'group', project: g.id, ...at(e) }); }}
        onDragOver={e => { if (dragged && (dragged.tab.project === g.id || dragged.tab.type === 'chat')) { e.preventDefault(); setDrop({ pill: g.id }); } }} onDragLeave={() => setDrop(d => d && 'pill' in d && d.pill === g.id ? null : d)}
        onDrop={e => { e.preventDefault(); const d = dragged; endDrag(); if (!d) return; if (d.tab.project === g.id) on.reorder(d.tab.uid, null, true); else if (d.tab.type === 'chat') on.moveChat(d.tab.uid, g.id); }}><span>{label}</span></button>
      {!g.collapsed && <>
        {pinned.map(t => tabEl(t, g, color))}
        {loose.map(t => tabEl(t, g, color))}
        {g.subs.map(s => { const mine = free.filter(t => t.sub === s.id); return <React.Fragment key={s.id}>{subPill(g, s, color)}{!s.collapsed && mine.map(t => tabEl(t, g, color))}</React.Fragment>; })}
      </>}
    </div>;
  };

  const tabMenu = menu?.kind === 'tab' ? menu : null, groupMenu = menu?.kind === 'group' ? menu : null, subMenu = menu?.kind === 'sub' ? menu : null;
  const menuTab = tabMenu ? findTab(ws, tabMenu.uid) : undefined;
  const menuGroup = groupMenu ? ws.groups.find(g => g.id === groupMenu.project) : undefined;
  const nameTitle = naming?.mode === 'newSub' ? 'Nombre del subgrupo' : naming?.mode === 'renameTab' ? 'Nuevo nombre de la pestaña' : naming?.mode === 'renameGroup' ? 'Nuevo nombre del grupo' : 'Nuevo nombre del subgrupo';
  return <div className="wt-bar" role="presentation">
    <div className="wt-tabs" role="tablist" aria-label="Pestañas" ref={scroller} onDragEnd={endDrag}>{ws.groups.map(block)}</div>
    <button type="button" ref={menuButton} className={'wt-btn wt-plus' + (menuOpen ? ' on' : '')} aria-label="Abrir" aria-haspopup="dialog" aria-expanded={menuOpen} title="Abrir un chat, gráfico, tablero o documento" onClick={onToggleMenu}><Plus size={16}/></button>
    {onUnsplit && <button type="button" className="wt-unsplit" onClick={onUnsplit} title="Volver a una sola vista">Una sola vista</button>}
    <button type="button" className={'wt-btn wt-expand' + (onUnsplit ? ' after-unsplit' : '')} aria-pressed={expanded} aria-label={expanded ? 'Restaurar' : 'Ampliar'} title={expanded ? 'Restaurar (Esc)' : 'Ampliar'} onClick={onExpand}>{expanded ? <Minimize2 size={15}/> : <Maximize2 size={15}/>}</button>
    {tabMenu && menuTab && <div className="wt-menu" role="menu" style={{ left: tabMenu.x, top: tabMenu.y }} onPointerDown={e => e.stopPropagation()}>
      <button type="button" role="menuitem" onClick={() => startNaming({ mode: 'renameTab', uid: tabMenu.uid, x: tabMenu.x, y: tabMenu.y }, labelOf(menuTab.tab))}>Renombrar</button>
      {menuTab.tab.type !== 'home' && <button type="button" role="menuitem" onClick={() => { setMenu(null); on.pin(tabMenu.uid); }}>{menuTab.tab.pinned ? 'Desfijar' : 'Fijar'}</button>}
      <div className="wt-menu-title">Mover a</div>
      {menuTab.tab.sub || menuTab.tab.pinned ? <button type="button" role="menuitem" className="wt-menu-sub" onClick={() => { setMenu(null); on.moveToSub(tabMenu.uid, null); }}>Sin subgrupo</button> : null}
      {menuTab.group.subs.filter(s => s.id !== menuTab.tab.sub).map(s => <button key={s.id} type="button" role="menuitem" className="wt-menu-sub" onClick={() => { setMenu(null); on.moveToSub(tabMenu.uid, s.id); }}>{s.name}</button>)}
      <button type="button" role="menuitem" className="wt-menu-sub" onClick={() => startNaming({ mode: 'newSub', project: menuTab.group.id, uid: tabMenu.uid, x: tabMenu.x, y: tabMenu.y })}>Nuevo subgrupo…</button>
      {menuTab.tab.type === 'chat' && projects.some(p => p.id !== menuTab.tab.project) && <>
        <div className="wt-menu-title">Otro proyecto</div>
        {projects.filter(p => p.id !== menuTab.tab.project).map(p => <button key={p.id} type="button" role="menuitem" className="wt-menu-sub" onClick={() => { setMenu(null); on.moveChat(tabMenu.uid, p.id); }}>{p.name}</button>)}
      </>}
      <div className="wt-menu-sep"/>
      <button type="button" role="menuitem" onClick={() => { setMenu(null); on.openRight(tabMenu.uid); }}>Abrir a la derecha</button>
      <button type="button" role="menuitem" onClick={() => { setMenu(null); on.close(tabMenu.uid); }}>Cerrar</button>
      <button type="button" role="menuitem" onClick={() => { setMenu(null); on.closeOthers(tabMenu.uid); }}>Cerrar las demás</button>
    </div>}
    {groupMenu && menuGroup && <div className="wt-menu" role="menu" style={{ left: groupMenu.x, top: groupMenu.y }} onPointerDown={e => e.stopPropagation()}>
      <button type="button" role="menuitem" onClick={() => startNaming({ mode: 'renameGroup', project: groupMenu.project, x: groupMenu.x, y: groupMenu.y }, nameOf(groupMenu.project))}>Renombrar</button>
      <div className="wt-menu-title">Color</div>
      <div className="wt-swatches" role="group" aria-label="Color del grupo">{PALETTE.map(c => <button key={c} type="button" className={'wt-swatch' + (colorOf(ws, groupMenu.project) === c ? ' on' : '')} style={{ background: c }} aria-label={'Color ' + c} aria-pressed={colorOf(ws, groupMenu.project) === c} onClick={() => { setMenu(null); on.color(groupMenu.project, c); }}/>)}</div>
      <button type="button" role="menuitem" onClick={() => startNaming({ mode: 'newSub', project: groupMenu.project, x: groupMenu.x, y: groupMenu.y })}>Nuevo subgrupo…</button>
      <button type="button" role="menuitem" onClick={() => { setMenu(null); on.toggleGroup(groupMenu.project); }}>{menuGroup.collapsed ? 'Expandir' : 'Colapsar'}</button>
      <button type="button" role="menuitem" onClick={() => { setMenu(null); on.closeGroup(groupMenu.project); }}>Cerrar grupo</button>
    </div>}
    {subMenu && <div className="wt-menu" role="menu" style={{ left: subMenu.x, top: subMenu.y }} onPointerDown={e => e.stopPropagation()}>
      <button type="button" role="menuitem" onClick={() => startNaming({ mode: 'renameSub', project: subMenu.project, sub: subMenu.sub, x: subMenu.x, y: subMenu.y }, ws.groups.find(g => g.id === subMenu.project)?.subs.find(s => s.id === subMenu.sub)?.name)}>Renombrar subgrupo</button>
      <button type="button" role="menuitem" onClick={() => { setMenu(null); on.ungroupSub(subMenu.project, subMenu.sub); }}>Desagrupar</button>
      <button type="button" role="menuitem" onClick={() => { setMenu(null); on.closeSub(subMenu.project, subMenu.sub); }}>Cerrar subgrupo</button>
    </div>}
    {naming && <form className="wt-menu wt-naming" style={{ left: naming.x, top: naming.y }} onSubmit={e => { e.preventDefault(); confirmNaming(); }} onPointerDown={e => e.stopPropagation()}>
      <label>{nameTitle}<input autoFocus value={name} maxLength={60} aria-label={nameTitle} onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setNaming(null); } }}/></label>
      <div><button type="button" onClick={() => setNaming(null)}>Cancelar</button><button type="submit" className="pri" disabled={!name.trim()}>{naming.mode === 'newSub' ? 'Crear' : 'Guardar'}</button></div>
    </form>}
  </div>;
}
