// Pestañas de la pantalla de trabajo (WS-0107): por usuario y proyecto, grupos de pestañas, sin React.
// Un proyecto abre en su Portada; el resto se abre con un clic en lo que el proyecto tiene. El grupo «General» siempre existe.

export type TabType = 'home' | 'chat' | 'chart' | 'file' | 'board' | 'files' | 'agents' | 'strat';
/** `uid` es estable (la clave de React): un chat nuevo cambia de `id` al crearse pero no se remonta. */
export interface WorkTab { type: TabType; id: string; uid: string }
export interface TabGroup { id: string; name: string; tabs: WorkTab[]; /** uid de la pestaña que se ve en este grupo. */ active: string }
export interface Workspace { groups: TabGroup[]; activeGroup: string }

export const NEW_CHAT = 'nuevo';
export const DEFAULT_GROUP = 'General';
const TYPES: TabType[] = ['home', 'chat', 'chart', 'file', 'board', 'files', 'agents', 'strat'];
/** Recursos únicos por grupo: no llevan referencia propia. */
const SINGLE: Partial<Record<TabType, string>> = { home: 'home', files: 'files', agents: 'agents' };

let counter = 0;
const stamp = () => Date.now().toString(36) + (counter++).toString(36);
export const newUid = () => 'p' + stamp();
export const newGroupId = () => 'g' + stamp();
export const isNewChat = (t: { type: string; id: string }) => t.type === 'chat' && t.id.startsWith(NEW_CHAT);
export const sameTab = (a: { type: string; id: string }, b: { type: string; id: string }) => a.type === b.type && a.id === b.id;
export function makeTab(type: TabType, id = ''): WorkTab {
  const fixed = SINGLE[type];
  return { type, id: fixed ?? (type === 'chat' && !id ? NEW_CHAT + stamp() : type === 'chart' ? id.toUpperCase() : id), uid: newUid() };
}

const makeGroup = (name: string, id = newGroupId()): TabGroup => { const home = makeTab('home'); return { id, name, tabs: [home], active: home.uid }; };
export const emptyWorkspace = (): Workspace => { const g = makeGroup(DEFAULT_GROUP, 'general'); return { groups: [g], activeGroup: g.id }; };

export const groupOf = (ws: Workspace, id = ws.activeGroup): TabGroup => ws.groups.find(g => g.id === id) || ws.groups[0];
export const activeTab = (ws: Workspace): WorkTab => { const g = groupOf(ws); return g.tabs.find(t => t.uid === g.active) || g.tabs[0]; };
export const allTabs = (ws: Workspace): WorkTab[] => ws.groups.flatMap(g => g.tabs);
const mapGroup = (ws: Workspace, id: string, f: (g: TabGroup) => TabGroup): Workspace => ({ ...ws, groups: ws.groups.map(g => g.id === id ? f(g) : g) });
const norm = (s: string) => s.trim().toLowerCase();

/** Abre la pestaña en el grupo activo, o enfoca la que ya tiene el mismo recurso. */
export function openTab(ws: Workspace, tab: WorkTab): Workspace {
  const g = groupOf(ws);
  const found = isNewChat(tab) ? undefined : g.tabs.find(t => sameTab(t, tab));
  if (found) return mapGroup(ws, g.id, x => ({ ...x, active: found.uid }));
  return mapGroup(ws, g.id, x => ({ ...x, tabs: [...x.tabs, tab], active: tab.uid }));
}
export const focusTab = (ws: Workspace, uid: string): Workspace => {
  const g = ws.groups.find(x => x.tabs.some(t => t.uid === uid));
  return g ? mapGroup({ ...ws, activeGroup: g.id }, g.id, x => ({ ...x, active: uid })) : ws;
};

/** Saca la pestaña de su grupo: si era la activa enfoca la vecina (la de la derecha, o la de la izquierda si era la última); sin pestañas queda la Portada. */
function without(g: TabGroup, uid: string): TabGroup {
  const index = g.tabs.findIndex(t => t.uid === uid);
  if (index < 0) return g;
  const tabs = g.tabs.filter(t => t.uid !== uid);
  if (!tabs.length) return makeGroupTabs(g);
  const active = g.active === uid ? tabs[Math.min(index, tabs.length - 1)].uid : g.active;
  return { ...g, tabs, active };
}
const makeGroupTabs = (g: TabGroup): TabGroup => { const home = makeTab('home'); return { ...g, tabs: [home], active: home.uid }; };
export function closeTab(ws: Workspace, uid: string): Workspace {
  const g = ws.groups.find(x => x.tabs.some(t => t.uid === uid));
  return g ? mapGroup(ws, g.id, x => without(x, uid)) : ws;
}

/** Mueve la pestaña a otro grupo. Si el destino ya tiene ese recurso, no se duplica: se enfoca allá la existente. */
export function moveTab(ws: Workspace, uid: string, toGroup: string): Workspace {
  const from = ws.groups.find(x => x.tabs.some(t => t.uid === uid));
  const to = ws.groups.find(x => x.id === toGroup);
  if (!from || !to || from.id === to.id) return ws;
  const tab = from.tabs.find(t => t.uid === uid)!;
  const twin = isNewChat(tab) ? undefined : to.tabs.find(t => sameTab(t, tab));
  const groups = ws.groups.map(g => g.id === from.id ? without(g, uid) : g.id === to.id ? (twin ? { ...g, active: twin.uid } : { ...g, tabs: [...g.tabs, tab], active: tab.uid }) : g);
  return { groups, activeGroup: twin ? to.id : ws.activeGroup };
}

export const findGroupByName = (ws: Workspace, name: string): TabGroup | undefined => ws.groups.find(g => norm(g.name) === norm(name));
/** Grupo nuevo con nombre: vacío no se crea; repetido va al existente. */
export function createGroup(ws: Workspace, name: string): Workspace {
  const clean = name.trim().replace(/\s+/g, ' ');
  if (!clean) return ws;
  const same = findGroupByName(ws, clean);
  if (same) return { ...ws, activeGroup: same.id };
  const g = makeGroup(clean);
  return { groups: [...ws.groups, g], activeGroup: g.id };
}
export function renameGroup(ws: Workspace, id: string, name: string): Workspace {
  const clean = name.trim().replace(/\s+/g, ' ');
  if (!clean || ws.groups.some(g => g.id !== id && norm(g.name) === norm(clean))) return ws;
  return mapGroup(ws, id, g => ({ ...g, name: clean }));
}
/** Cierra el grupo y sus pestañas (el recurso sigue existiendo). Si era el único, queda un General con la Portada. */
export function closeGroup(ws: Workspace, id: string): Workspace {
  const index = ws.groups.findIndex(g => g.id === id);
  if (index < 0) return ws;
  const groups = ws.groups.filter(g => g.id !== id);
  if (!groups.length) return emptyWorkspace();
  return { groups, activeGroup: ws.activeGroup === id ? groups[Math.min(index, groups.length - 1)].id : ws.activeGroup };
}
export const setActiveGroup = (ws: Workspace, id: string): Workspace => ws.groups.some(g => g.id === id) ? { ...ws, activeGroup: id } : ws;

/** Cambia la referencia de una pestaña sin cambiar su uid (chat nuevo que recibe id; gráfico que cambia de símbolo). */
export const retarget = (ws: Workspace, uid: string, id: string): Workspace => ({ ...ws, groups: ws.groups.map(g => ({ ...g, tabs: g.tabs.map(t => t.uid === uid ? { ...t, id: t.type === 'chart' ? id.toUpperCase() : id } : t) })) });
/** Cierra las pestañas que cumplan la condición, en todos los grupos (por ejemplo, las de un chat que se borró). */
export const dropMatching = (ws: Workspace, test: (t: WorkTab) => boolean): Workspace => allTabs(ws).filter(test).reduce((w, t) => closeTab(w, t.uid), ws);

// ── Persistencia: una disposición por usuario y proyecto, en este navegador ──────────────────────────────────────
const key = (userId: string, projectId: string) => `galecore:lab:work:${userId}:${projectId}`;
const lastKey = (userId: string) => `galecore:lab:last-project:${userId}`;

/** Lee la disposición guardada y descarta lo inválido (tipos desconocidos, repetidos, chats sin enviar) sin romper. */
export function loadWorkspace(userId: string, projectId: string): Workspace {
  try {
    const raw = JSON.parse(localStorage.getItem(key(userId, projectId)) || 'null');
    if (!raw || !Array.isArray(raw.groups)) return emptyWorkspace();
    const uids = new Set<string>(), gids = new Set<string>(), names = new Set<string>();
    const groups: TabGroup[] = [];
    for (const g of raw.groups) {
      if (!g || typeof g.id !== 'string' || !g.id || typeof g.name !== 'string' || !g.name.trim() || !Array.isArray(g.tabs) || gids.has(g.id) || names.has(norm(g.name))) continue;
      const tabs: WorkTab[] = [];
      for (const t of g.tabs) {
        if (!t || !TYPES.includes(t.type) || typeof t.id !== 'string' || typeof t.uid !== 'string' || !t.uid || uids.has(t.uid) || isNewChat(t)) continue;
        if (SINGLE[t.type as TabType] === undefined && !t.id) continue;
        if (tabs.some(x => sameTab(x, t))) continue;
        uids.add(t.uid); tabs.push({ type: t.type, id: SINGLE[t.type as TabType] ?? t.id, uid: t.uid });
      }
      gids.add(g.id); names.add(norm(g.name));
      const group = { id: g.id, name: g.name.trim(), tabs, active: '' };
      groups.push(tabs.length ? { ...group, active: tabs.some(t => t.uid === g.active) ? g.active : tabs[0].uid } : makeGroupTabs(group));
    }
    if (!groups.length) return emptyWorkspace();
    return { groups, activeGroup: groups.some(g => g.id === raw.activeGroup) ? raw.activeGroup : groups[0].id };
  } catch { return emptyWorkspace(); }
}
export function saveWorkspace(userId: string, projectId: string, ws: Workspace) {
  try { localStorage.setItem(key(userId, projectId), JSON.stringify(ws)); } catch { /* sólo comodidad */ }
}
export function loadLastProject(userId: string): string | null { try { return localStorage.getItem(lastKey(userId)) || null; } catch { return null; } }
export function saveLastProject(userId: string, projectId: string) { try { localStorage.setItem(lastKey(userId), projectId); } catch { /* sólo comodidad */ } }

/** Un color estable por proyecto para la barra (no hay uno guardado en el proyecto). */
const PALETTE = ['#19d3c5', '#a78bfa', '#f5a524', '#3ecf8e', '#ed6666', '#8ebcff', '#eda1bb'];
export function projectColor(id: string): string {
  let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}
