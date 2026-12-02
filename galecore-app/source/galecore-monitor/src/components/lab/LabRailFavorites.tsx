import React, { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Home, MessageSquare, Plus } from 'lucide-react';
import type { WorkspaceProject, WorkspaceState } from '../../api/lab';
import { cssRect } from '../../utils/appZoom';

type Chat = WorkspaceState['chats'][number];
/** Dos iniciales del nombre («SPY GEX» → SG, «Personal» → PE). */
const initials = (label: string) => { const words = label.trim().split(/\s+/).filter(Boolean); return (words.length > 1 ? words[0][0] + words[1][0] : label.trim().slice(0, 2)).toUpperCase(); };
/** Favoritos en el riel con la lista de proyectos oculta: un cuadrado por proyecto y, al pasar o enfocar, su menú flotante. */
export function LabRailFavorites({ host, projects, chats, activeId, name, color, onProject, onHome, onChat, onNewChat }: {
  host: HTMLElement | null; projects: WorkspaceProject[]; chats: Chat[]; activeId: string; name: (p: WorkspaceProject) => string; color: (id: string) => string;
  onProject: (p: WorkspaceProject) => void; onHome: (p: WorkspaceProject) => void; onChat: (p: WorkspaceProject, c: Chat) => void; onNewChat: (p: WorkspaceProject) => void;
}) {
  const [open, setOpen] = useState<{ id: string; top: number } | null>(null);
  const leave = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  if (!host || !projects.length) return null;
  const show = (id: string, el: HTMLElement) => { clearTimeout(leave.current); setOpen({ id, top: cssRect(el).top }); };
  const hide = () => { clearTimeout(leave.current); leave.current = setTimeout(() => setOpen(null), 120); };
  const shown = projects.find(p => p.id === open?.id);
  const recent = (c: Chat) => Math.max(c.turnStartedAt || 0, Date.parse(c.createdAt || '') || 0);
  const run = (action: () => void) => { action(); setOpen(null); };
  return createPortal(<>{projects.map(p => <div key={p.id} className="rail-fav" onMouseEnter={e => show(p.id, e.currentTarget)} onMouseLeave={hide} onFocus={e => show(p.id, e.currentTarget)}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node) && !(e.relatedTarget as HTMLElement | null)?.closest('.rail-fav-menu')) hide(); }}
    onKeyDown={e => { if (e.key === 'Escape') setOpen(null); }}>
    <button type="button" className="rail-fav-chip" aria-label={name(p)} aria-current={activeId === p.id ? 'true' : undefined} style={{ background: color(p.id) }} onClick={() => run(() => onProject(p))}>{initials(name(p))}</button>
  </div>)}
  {shown && open && <div className="rail-fav-menu" role="menu" aria-label={'Proyecto ' + name(shown)} style={{ left: 60, top: open.top }} onMouseEnter={() => clearTimeout(leave.current)} onMouseLeave={hide} onKeyDown={e => { if (e.key === 'Escape') setOpen(null); }}>
    <strong>{name(shown)}</strong>
    <button type="button" role="menuitem" onClick={() => run(() => onHome(shown))}><Home size={15}/>Portada</button>
    {chats.filter(c => c.project === shown.id).sort((a, b) => recent(b) - recent(a)).slice(0, 5).map(c => <button type="button" role="menuitem" key={c.id} onClick={() => run(() => onChat(shown, c))}><MessageSquare size={15}/><span>{c.title}</span></button>)}
    <hr/>
    <button type="button" role="menuitem" onClick={() => run(() => onNewChat(shown))}><Plus size={15}/>Nuevo chat</button>
  </div>}</>, host);
}
