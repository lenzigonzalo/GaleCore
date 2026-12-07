// Panel de trabajo del Lab (WS-0107): una sola disposición por usuario, estructura tipo Chrome, sin React.
// El agrupador es el proyecto (un grupo por proyecto abierto); dentro puede haber subgrupos con nombre. Una pestaña
// pertenece a un proyecto, puede estar suelta o en un subgrupo, y puede estar fijada.

export type TabType = 'home' | 'chat' | 'chart' | 'file' | 'board' | 'files' | 'agents' | 'strat' | 'watch' | 'decision' | 'cuentas' | 'cartera';
/** `uid` es estable (la clave de React): un chat nuevo cambia de `id` al crearse pero no se remonta. */
export interface WorkTab { type: TabType; id: string; uid: string; project: string; sub?: string; pinned?: boolean; /** Nombre local de la pestaña (no renombra el recurso). */ alias?: string }
export interface SubGroup { id: string; name: string; collapsed?: boolean }
export interface ProjectGroup { id: string; collapsed: boolean; subs: SubGroup[]; tabs: WorkTab[]; /** uid de la pestaña que se ve al volver a este proyecto. */ active: string }
/** Vista dividida: dos pestañas lado a lado (uids). Una de las dos es siempre la enfocada. */
export interface Split { left: string; right: string; ratio: number }
export interface Prefs { alias?: string }
export interface Workspace { groups: ProjectGroup[]; /** uid de la pestaña enfocada. */ focus: string; split: Split | null; prefs: Record<string, Prefs> }

export const NEW_CHAT = 'nuevo';
export const DEFAULT_PROJECT = 'personal';
export const MIN_RATIO = 0.15;
const TYPES: TabType[] = ['home', 'chat', 'chart', 'file', 'board', 'files', 'agents', 'strat', 'watch', 'decision', 'cuentas', 'cartera'];
/** Recursos únicos por proyecto: no llevan referencia propia. */
const SINGLE: Partial<Record<TabType, string>> = { home: 'home', files: 'files', agents: 'agents', cuentas: 'cuentas', cartera: 'cartera' };
/**
 * La Mesa (WS-0118): un grupo fijo que no es un proyecto del Lab. Su portada es la Mesa (cartera de todas las cuentas) y
 * sus pestañas, las decisiones y el detalle por cuenta. Cruza proyectos: no se archiva ni se cierra con ellos.
 */
export const MESA = 'mesa';

let counter = 0;
const stamp = () => Date.now().toString(36) + (counter++).toString(36);
export const newUid = () => 'p' + stamp();
export const newSubId = () => 's' + stamp();
export const isNewChat = (t: { type: string; id: string }) => t.type === 'chat' && t.id.startsWith(NEW_CHAT);
export const sameTab = (a: { type: string; id: string; project?: string }, b: { type: string; id: string; project?: string }) => a.type === b.type && a.id === b.id && a.project === b.project;
export function makeTab(type: TabType, id = '', project = DEFAULT_PROJECT): WorkTab {
  const fixed = SINGLE[type];
  return { type, id: fixed ?? (type === 'chat' && !id ? NEW_CHAT + stamp() : type === 'chart' ? id.toUpperCase() : id), uid: newUid(), project };
}

const norm = (s: string) => s.trim().toLowerCase();
const clean = (s: string) => s.trim().replace(/\s+/g, ' ');
const makeGroup = (project: string): ProjectGroup => { const home = makeTab('home', '', project); return { id: project, collapsed: false, subs: [], tabs: [home], active: home.uid }; };
export const emptyWorkspace = (project = DEFAULT_PROJECT): Workspace => { const g = makeGroup(project); return { groups: [g], focus: g.active, split: null, prefs: {} }; };

// ── Lectura ───────────────────────────────────────────────────────────────────────────────────────────────────
export const allTabs = (ws: Workspace): WorkTab[] => ws.groups.flatMap(g => g.tabs);
export const findTab = (ws: Workspace, uid: string): { group: ProjectGroup; tab: WorkTab } | undefined => {
  for (const group of ws.groups) { const tab = group.tabs.find(t => t.uid === uid); if (tab) return { group, tab }; }
  return undefined;
};
export const groupOf = (ws: Workspace, project: string): ProjectGroup | undefined => ws.groups.find(g => g.id === project);
/** Sin grupos abiertos (el trader cerró todos): una portada del proyecto por defecto que no está en la barra. */
const NO_TAB: WorkTab = { type: 'home', id: 'home', uid: '', project: DEFAULT_PROJECT };
export const isEmpty = (ws: Workspace) => ws.groups.length === 0;
export const activeTab = (ws: Workspace): WorkTab => findTab(ws, ws.focus)?.tab || ws.groups[0]?.tabs[0] || NO_TAB;
export const activeProject = (ws: Workspace): string => activeTab(ws).project;
/** Las pestañas que se ven ahora: una, o las dos de la vista dividida. */
export const visibleUids = (ws: Workspace): string[] => ws.split ? [ws.split.left, ws.split.right] : [ws.focus];
/** Orden en la barra: fijadas, sueltas y luego cada subgrupo con sus pestañas. La Portada no es una pestaña de la barra (es la casita del grupo). */
export function ordered(g: ProjectGroup): WorkTab[] {
  const ids = new Set(g.subs.map(s => s.id));
  const free = g.tabs.filter(t => !t.pinned && t.type !== 'home');
  return [...g.tabs.filter(t => t.pinned && t.type !== 'home'), ...free.filter(t => !t.sub || !ids.has(t.sub)), ...g.subs.flatMap(s => free.filter(t => t.sub === s.id))];
}
/** Lo que la barra muestra: lo colapsado (proyecto o subgrupo) no aparece. */
export const shownTabs = (g: ProjectGroup): WorkTab[] => g.collapsed ? [] : ordered(g).filter(t => !t.sub || !g.subs.find(s => s.id === t.sub)?.collapsed);
export const tabsOfSub = (g: ProjectGroup, sub: string) => g.tabs.filter(t => t.sub === sub && !t.pinned);
export const findSubByName = (g: ProjectGroup, name: string): SubGroup | undefined => g.subs.find(s => norm(s.name) === norm(name));

const mapGroup = (ws: Workspace, id: string, f: (g: ProjectGroup) => ProjectGroup): Workspace => ({ ...ws, groups: ws.groups.map(g => g.id === id ? f(g) : g) });
const bothCharts = (ws: Workspace, a: string, b: string) => findTab(ws, a)?.tab.type === 'chart' && findTab(ws, b)?.tab.type === 'chart';

// ── Proyectos abiertos ────────────────────────────────────────────────────────────────────────────────────────
export const ensureProject = (ws: Workspace, project: string): Workspace => groupOf(ws, project) ? ws
  : { ...ws, groups: project === MESA ? [makeGroup(project), ...ws.groups] : [...ws.groups, makeGroup(project)] };

/** Pone el foco en la pestaña. Con la vista dividida, una pestaña de afuera reemplaza a la del lado enfocado. */
export function focusTab(ws: Workspace, uid: string): Workspace {
  const hit = findTab(ws, uid);
  if (!hit) return ws;
  const g = hit.group;
  let next = mapGroup(ws, g.id, x => ({ ...x, collapsed: false, active: uid, subs: x.subs.map(s => s.id === hit.tab.sub ? { ...s, collapsed: undefined } : s) }));
  if (!ws.split) return { ...next, focus: uid };
  const { left, right } = ws.split;
  if (uid === left || uid === right) return { ...next, focus: uid };
  const side = ws.focus === right ? 'right' : 'left', other = side === 'right' ? left : right;
  if (bothCharts(ws, uid, other)) return { ...next, split: null, focus: uid };   // un solo gráfico de Mercado a la vez
  return { ...next, split: { ...ws.split, [side]: uid }, focus: uid };
}
/** Elegir un proyecto lo suma a la barra (si no estaba) y lo enfoca. */
export function focusProject(ws: Workspace, project: string): Workspace {
  const next = ensureProject(ws, project), g = groupOf(next, project)!;
  return focusTab(next, g.tabs.some(t => t.uid === g.active) ? g.active : g.tabs[0].uid);
}
/**
 * Abre la pestaña en su proyecto, o enfoca la que ya tiene el mismo recurso.
 * Con la vista dividida y `from` (la vista desde la que se abre algo), la pestaña va al otro lado y el foco queda en `from`.
 * Sin vista dividida y `from` un chat, se divide: el chat a la izquierda (enfocado) y lo abierto a la derecha.
 */
export function openTab(ws: Workspace, tab: WorkTab, opts?: { from?: string }): Workspace {
  const next = ensureProject(ws, tab.project), g = groupOf(next, tab.project)!;
  const found = isNewChat(tab) ? undefined : g.tabs.find(t => sameTab(t, tab));
  const withTab = found ? next : mapGroup(next, g.id, x => ({ ...x, tabs: [...x.tabs, tab] }));
  const uid = found ? found.uid : tab.uid, from = opts?.from, sp = ws.split;
  if (!sp && from && uid !== from && findTab(withTab, from)?.tab.type === 'chat' && !bothCharts(withTab, uid, from)) {   // desde un chat sin división: se divide, el chat a la izquierda y lo abierto a la derecha
    const base = mapGroup(withTab, tab.project, x => ({ ...x, collapsed: false, active: uid, subs: x.subs.map(s => s.id === findTab(withTab, uid)?.tab.sub ? { ...s, collapsed: undefined } : s) }));
    return { ...base, split: { left: from, right: uid, ratio: 0.5 }, focus: from };
  }
  if (!sp || !from || (from !== sp.left && from !== sp.right) || !findTab(withTab, from)) return focusTab(withTab, uid);
  if (uid === from) return { ...withTab, focus: from };
  const side = from === sp.left ? 'right' : 'left';
  const sub = findTab(withTab, uid)?.tab.sub;
  const base = mapGroup(withTab, tab.project, x => ({ ...x, collapsed: false, active: uid, subs: x.subs.map(s => s.id === sub ? { ...s, collapsed: undefined } : s) }));
  if (uid === sp[side]) return { ...base, focus: from };
  if (bothCharts(base, uid, from)) return { ...base, split: null, focus: uid };   // un solo gráfico de Mercado a la vez
  return { ...base, split: { ...sp, [side]: uid }, focus: from };
}

/** Abre la pestaña al lado de `from` (vista dividida: `from` a la izquierda, lo abierto a la derecha y enfocado). */
export function openBeside(ws: Workspace, tab: WorkTab, from: string): Workspace {
  const next = openTab(ws, tab), uid = next.focus;
  if (!findTab(next, from) || uid === from || bothCharts(next, uid, from)) return next;
  return { ...next, split: { left: from, right: uid, ratio: ws.split?.ratio ?? 0.55 }, focus: uid };
}
/** Inicio (WS-0118): la portada del grupo fijo, no la última pestaña que se vio adentro (Cartera o una decisión). */
export function focusInicio(ws: Workspace): Workspace {
  const next = ensureProject(ws, MESA), home = groupOf(next, MESA)!.tabs.find(t => t.type === 'home');
  return home ? focusTab(next, home.uid) : focusProject(next, MESA);
}
/** La pestaña de trabajo que no es la Mesa más reciente: lo que muestra «Chat» al volver desde la Mesa. */
export function focusWork(ws: Workspace, fallback = DEFAULT_PROJECT): Workspace {
  if (activeProject(ws) !== MESA) return ws;
  const other = ws.groups.find(g => g.id !== MESA);
  return focusProject(ws, other?.id || fallback);
}

/** Saca la pestaña: si era la enfocada pasa a la vecina (derecha, o izquierda si era la última); sin pestañas queda la Portada (que no se cierra). */
export function closeTab(ws: Workspace, uid: string): Workspace {
  const hit = findTab(ws, uid);
  if (!hit || hit.tab.type === 'home') return ws;
  const g = hit.group, list = ordered(g), index = list.findIndex(t => t.uid === uid);
  const rest = list.filter(t => t.uid !== uid);
  const home = g.tabs.find(t => t.type === 'home'), filler = rest.length || home ? null : makeTab('home', '', g.id);
  const neighbor = rest.length ? rest[Math.min(index, rest.length - 1)].uid : (home || filler!).uid;
  let next = mapGroup(ws, g.id, x => ({ ...x, tabs: [...x.tabs.filter(t => t.uid !== uid), ...(filler ? [filler] : [])], active: x.active === uid ? neighbor : x.active }));
  if (ws.split && (uid === ws.split.left || uid === ws.split.right)) return { ...next, split: null, focus: uid === ws.split.left ? ws.split.right : ws.split.left };
  return { ...next, focus: ws.focus === uid ? neighbor : ws.focus };
}
/** Cierra las demás pestañas del proyecto (las fijadas se quedan). */
export function closeOthers(ws: Workspace, uid: string): Workspace {
  const hit = findTab(ws, uid);
  if (!hit) return ws;
  return hit.group.tabs.filter(t => t.uid !== uid && !t.pinned && t.type !== 'home').reduce((w, t) => closeTab(w, t.uid), focusTab(ws, uid));
}
/** Cierra el grupo del proyecto y sus pestañas (nada se borra). Si no queda ninguno, la barra queda vacía. */
export function closeGroup(ws: Workspace, project: string): Workspace {
  const index = ws.groups.findIndex(g => g.id === project);
  if (index < 0) return ws;
  const gone = new Set(ws.groups[index].tabs.map(t => t.uid));
  const groups = ws.groups.filter(g => g.id !== project);
  const work = groups.filter(g => g.id !== MESA);   // al cerrar un proyecto se pasa a otro proyecto, no a Inicio
  const split = ws.split && !gone.has(ws.split.left) && !gone.has(ws.split.right) ? ws.split : null;
  if (!groups.length) return { groups: [], focus: '', split: null, prefs: ws.prefs };
  if (!gone.has(ws.focus)) return { ...ws, groups, split };
  const pool = work.length ? work : groups, near = pool[Math.min(Math.max(0, pool.indexOf(groups[Math.min(index, groups.length - 1)])), pool.length - 1)];
  return { ...ws, groups, split, focus: near.tabs.some(t => t.uid === near.active) ? near.active : near.tabs[0].uid };
}
/** Colapsa o expande el proyecto; si la pestaña enfocada quedaba escondida, se enfoca la de un grupo vecino. */
export function setCollapsed(ws: Workspace, project: string, collapsed: boolean): Workspace {
  const g = groupOf(ws, project);
  if (!g || !!g.collapsed === collapsed) return ws;
  let next = mapGroup(ws, project, x => ({ ...x, collapsed }));
  if (!collapsed || !g.tabs.some(t => t.uid === ws.focus)) return next;
  // Inicio (grupo MESA) no está en la barra: colapsar un proyecto nunca lleva ahí.
  const others = ws.groups.filter(x => x.id !== project && x.id !== MESA && !x.collapsed);
  if (!others.length) return next;                               // único grupo abierto: se colapsa y la vista queda como está
  const index = ws.groups.findIndex(x => x.id === project);
  const near = others.find(x => ws.groups.indexOf(x) > index) || others[others.length - 1];
  const gone = new Set(g.tabs.map(t => t.uid));
  const split = next.split && !gone.has(next.split.left) && !gone.has(next.split.right) ? next.split : null;
  return { ...next, split, focus: near.tabs.some(t => t.uid === near.active) ? near.active : near.tabs[0].uid };
}
export function setPrefs(ws: Workspace, project: string, patch: Prefs): Workspace {
  const merged = { ...ws.prefs[project], ...patch };
  if (!merged.alias?.trim()) delete merged.alias;
  const prefs = { ...ws.prefs }; if (Object.keys(merged).length) prefs[project] = merged; else delete prefs[project];
  return { ...ws, prefs };
}
/** Cierra los grupos de proyectos que ya no existen (archivados, otro Lab); si no queda ninguno, abre `fallback`. */
export function dropProjects(ws: Workspace, exists: (project: string) => boolean, fallback = DEFAULT_PROJECT): Workspace {
  const gone = ws.groups.filter(g => g.id !== MESA && !exists(g.id)).map(g => g.id);
  if (!gone.length) return ws;
  if (gone.length === ws.groups.length) return { ...emptyWorkspace(fallback), prefs: ws.prefs };
  return gone.reduce((w, id) => closeGroup(w, id), ws);
}

// ── Subgrupos, fijadas, orden ─────────────────────────────────────────────────────────────────────────────────
const patchTab = (ws: Workspace, uid: string, f: (t: WorkTab) => WorkTab): Workspace => ({ ...ws, groups: ws.groups.map(g => ({ ...g, tabs: g.tabs.map(t => t.uid === uid ? f(t) : t) })) });
export function setTabSub(ws: Workspace, uid: string, sub: string | null): Workspace {
  const hit = findTab(ws, uid);
  if (!hit || (sub && !hit.group.subs.some(s => s.id === sub))) return ws;
  const next = patchTab(ws, uid, t => ({ ...t, sub: sub || undefined, pinned: undefined }));
  return sub ? mapGroup(next, hit.group.id, g => ({ ...g, subs: g.subs.map(s => s.id === sub ? { ...s, collapsed: undefined } : s) })) : next;
}
/** Subgrupo nuevo en el proyecto (nombre vacío no crea; repetido usa el existente); con `uid` mete esa pestaña. */
export function createSub(ws: Workspace, project: string, name: string, uid?: string): Workspace {
  const g = groupOf(ws, project), label = clean(name);
  if (!g || !label) return ws;
  const same = findSubByName(g, label);
  const sub = same || { id: newSubId(), name: label };
  const next = same ? ws : mapGroup(ws, project, x => ({ ...x, subs: [...x.subs, sub] }));
  return uid ? setTabSub(next, uid, sub.id) : next;
}
export function renameSub(ws: Workspace, project: string, sub: string, name: string): Workspace {
  const g = groupOf(ws, project), label = clean(name);
  if (!g || !label || g.subs.some(s => s.id !== sub && norm(s.name) === norm(label))) return ws;
  return mapGroup(ws, project, x => ({ ...x, subs: x.subs.map(s => s.id === sub ? { ...s, name: label } : s) }));
}
/** Desagrupar: el subgrupo desaparece y sus pestañas quedan sueltas en el proyecto. */
export const ungroupSub = (ws: Workspace, project: string, sub: string): Workspace =>
  mapGroup(ws, project, g => ({ ...g, subs: g.subs.filter(s => s.id !== sub), tabs: g.tabs.map(t => t.sub === sub ? { ...t, sub: undefined } : t) }));
/** Cerrar el subgrupo cierra también sus pestañas. */
export function closeSub(ws: Workspace, project: string, sub: string): Workspace {
  const g = groupOf(ws, project);
  if (!g) return ws;
  const out = g.tabs.filter(t => t.sub === sub).reduce((w, t) => closeTab(w, t.uid), ws);
  return ungroupSub(out, project, sub);
}
export function setSubCollapsed(ws: Workspace, project: string, sub: string, collapsed: boolean): Workspace {
  const g = groupOf(ws, project);
  if (!g) return ws;
  let next = mapGroup(ws, project, x => ({ ...x, subs: x.subs.map(s => s.id === sub ? { ...s, collapsed: collapsed || undefined } : s) }));
  const focused = g.tabs.find(t => t.uid === ws.focus);
  if (collapsed && focused?.sub === sub && !ws.split) {
    const other = ordered(g).find(t => t.sub !== sub) || g.tabs.find(t => t.type === 'home');
    if (other) return { ...next, focus: other.uid, groups: next.groups.map(x => x.id === project ? { ...x, active: other.uid } : x) };
  }
  return next;
}
export const togglePin = (ws: Workspace, uid: string): Workspace => patchTab(ws, uid, t => ({ ...t, pinned: t.pinned ? undefined : true, sub: t.pinned ? t.sub : undefined }));
export const setTabAlias = (ws: Workspace, uid: string, alias: string): Workspace => patchTab(ws, uid, t => ({ ...t, alias: clean(alias) || undefined }));

/** Mueve la pestaña junto a otra del mismo proyecto (antes o después; sin destino, al final y suelta). Toma su subgrupo y su fijado. */
export function reorder(ws: Workspace, uid: string, target: string | null, after = false): Workspace {
  const hit = findTab(ws, uid);
  if (!hit || target === uid) return ws;
  const dest = target ? hit.group.tabs.find(t => t.uid === target) : undefined;
  if (target && !dest) return ws;
  const moved: WorkTab = dest ? { ...hit.tab, sub: dest.sub, pinned: dest.pinned } : { ...hit.tab, sub: undefined, pinned: undefined };
  const tabs = hit.group.tabs.filter(t => t.uid !== uid);
  const at = dest ? tabs.findIndex(t => t.uid === target) + (after ? 1 : 0) : tabs.length;
  tabs.splice(at, 0, moved);
  return mapGroup(ws, hit.group.id, g => ({ ...g, tabs }));
}
/** Un lugar a la izquierda o a la derecha en el orden que se ve (Ctrl+Mayús+flechas). */
export function nudge(ws: Workspace, uid: string, dir: -1 | 1): Workspace {
  const hit = findTab(ws, uid);
  if (!hit) return ws;
  const list = shownTabs(hit.group), i = list.findIndex(t => t.uid === uid), neighbor = i < 0 ? undefined : list[i + dir];
  return neighbor ? reorder(ws, uid, neighbor.uid, dir > 0) : ws;
}
/** Reordena los grupos: el proyecto queda antes o después de otro. */
export function moveGroup(ws: Workspace, project: string, target: string, after = false): Workspace {
  const from = ws.groups.find(g => g.id === project);
  if (!from || project === target || !ws.groups.some(g => g.id === target)) return ws;
  const groups = ws.groups.filter(g => g.id !== project);
  groups.splice(groups.findIndex(g => g.id === target) + (after ? 1 : 0), 0, from);
  return { ...ws, groups };
}
/** Reordena los subgrupos de un proyecto. */
export function moveSub(ws: Workspace, project: string, sub: string, target: string, after = false): Workspace {
  const g = groupOf(ws, project), from = g?.subs.find(s => s.id === sub);
  if (!g || !from || sub === target || !g.subs.some(s => s.id === target)) return ws;
  const subs = g.subs.filter(s => s.id !== sub);
  subs.splice(subs.findIndex(s => s.id === target) + (after ? 1 : 0), 0, from);
  return mapGroup(ws, project, x => ({ ...x, subs }));
}
/** Un chat que cambió de proyecto (el Lab ya lo movió): su pestaña pasa al grupo del destino, suelta, antes de `before` si se indica. */
export function moveToProject(ws: Workspace, uid: string, project: string, before?: string): Workspace {
  const hit = findTab(ws, uid);
  if (!hit || hit.group.id === project) return ws;
  const moved: WorkTab = { ...hit.tab, project, sub: undefined, pinned: undefined };
  const without = closeTab(ws, uid);                             // saca la pestaña del origen (y deja Portada si quedaba vacío)
  const base = ensureProject(without, project);
  const tabs = groupOf(base, project)!.tabs.slice();
  const at = before ? tabs.findIndex(t => t.uid === before) : -1;
  tabs.splice(at < 0 ? tabs.length : at, 0, moved);
  const placed = mapGroup(base, project, g => ({ ...g, tabs }));
  return ws.focus === uid ? focusTab(placed, uid) : placed;      // la vista dividida se conserva si la pestaña no era parte de ella
}

// ── Vista dividida ────────────────────────────────────────────────────────────────────────────────────────────
/** «Abrir a la derecha»: la pestaña enfocada queda a la izquierda y ésta a la derecha. Dos gráficos no caben: el segundo reemplaza. */
export function openSplit(ws: Workspace, uid: string): Workspace {
  if (!findTab(ws, uid)) return ws;
  if (ws.split && (uid === ws.split.left || uid === ws.split.right)) return { ...ws, focus: uid };
  if (uid === ws.focus) {                                  // la enfocada va a la derecha y a su izquierda queda la vecina del proyecto
    const g = findTab(ws, uid)!.group, mate = ordered(g).find(t => t.uid !== uid) || g.tabs.find(t => t.uid !== uid && t.type === 'home');
    return mate ? { ...ws, split: bothCharts(ws, mate.uid, uid) ? null : { left: mate.uid, right: uid, ratio: ws.split?.ratio ?? 0.5 } } : ws;
  }
  if (bothCharts(ws, ws.focus, uid)) return focusTab({ ...ws, split: null }, uid);
  return focusTab({ ...ws, split: { left: ws.focus, right: uid, ratio: ws.split?.ratio ?? 0.5 } }, uid);
}
/** «Quitar de la vista»: la pestaña sale de la división (no se cierra) y la otra queda como vista única enfocada. */
export function leaveSplit(ws: Workspace, uid: string): Workspace {
  if (!ws.split || (uid !== ws.split.left && uid !== ws.split.right)) return ws;
  return focusTab({ ...ws, split: null }, uid === ws.split.left ? ws.split.right : ws.split.left);
}
/** «Mover a la izquierda/derecha»: las dos vistas cambian de lado (sin cambiar el ancho de cada lado) y la movida queda enfocada. */
export function swapSplit(ws: Workspace, uid: string): Workspace {
  if (!ws.split || (uid !== ws.split.left && uid !== ws.split.right)) return ws;
  const swapped = { ...ws, split: { ...ws.split, left: ws.split.right, right: ws.split.left }, focus: uid };
  const g = findTab(ws, uid)?.group;   // el grupo recuerda la movida: al volver al proyecto se abre esa (revisión de Codex, 04/12)
  return g ? mapGroup(swapped, g.id, x => ({ ...x, active: uid })) : swapped;
}
export const closeSplit = (ws: Workspace): Workspace => ws.split ? { ...ws, split: null } : ws;
export const setRatio = (ws: Workspace, ratio: number): Workspace => ws.split ? { ...ws, split: { ...ws.split, ratio: Math.min(1 - MIN_RATIO, Math.max(MIN_RATIO, ratio)) } } : ws;

/** Cambia la referencia de una pestaña sin cambiar su uid (chat nuevo que recibe id; gráfico que cambia de símbolo). */
export const retarget = (ws: Workspace, uid: string, id: string): Workspace => patchTab(ws, uid, t => ({ ...t, id: t.type === 'chart' ? id.toUpperCase() : id }));
/** Cierra las pestañas que cumplan la condición, en todos los proyectos (por ejemplo, las de un chat que se borró). */
export const dropMatching = (ws: Workspace, test: (t: WorkTab) => boolean): Workspace => allTabs(ws).filter(test).reduce((w, t) => closeTab(w, t.uid), ws);

// ── Persistencia: una disposición por usuario, en este navegador ──────────────────────────────────────────────
const key = (userId: string) => `galecore:lab:panel:${userId}`;
const legacyLast = (userId: string) => `galecore:lab:last-project:${userId}`;

/** Lee la disposición guardada y descarta lo inválido (tipos desconocidos, repetidos, chats sin enviar) sin romper. */
export function sanitize(raw: any): Workspace | null {
  if (!raw || !Array.isArray(raw.groups)) return null;
  const uids = new Set<string>(), pids = new Set<string>();
  const groups: ProjectGroup[] = [];
  for (const g of raw.groups) {
    if (!g || typeof g.id !== 'string' || !g.id || pids.has(g.id) || !Array.isArray(g.tabs)) continue;
    const subs: SubGroup[] = [], sids = new Set<string>();
    for (const s of Array.isArray(g.subs) ? g.subs : []) {
      if (!s || typeof s.id !== 'string' || !s.id || sids.has(s.id) || typeof s.name !== 'string' || !s.name.trim() || subs.some(x => norm(x.name) === norm(s.name))) continue;
      sids.add(s.id); subs.push({ id: s.id, name: s.name.trim(), ...(s.collapsed ? { collapsed: true } : {}) });
    }
    const tabs: WorkTab[] = [];
    for (const t of g.tabs) {
      if (!t || !TYPES.includes(t.type) || typeof t.id !== 'string' || typeof t.uid !== 'string' || !t.uid || uids.has(t.uid) || isNewChat(t)) continue;
      if (SINGLE[t.type as TabType] === undefined && !t.id) continue;
      const tab: WorkTab = { type: t.type, id: SINGLE[t.type as TabType] ?? t.id, uid: t.uid, project: g.id };
      if (tabs.some(x => sameTab(x, tab))) continue;
      if (t.pinned) tab.pinned = true; else if (typeof t.sub === 'string' && sids.has(t.sub)) tab.sub = t.sub;
      if (typeof t.alias === 'string' && t.alias.trim()) tab.alias = clean(t.alias);
      uids.add(t.uid); tabs.push(tab);
    }
    pids.add(g.id);
    const group: ProjectGroup = { id: g.id, collapsed: !!g.collapsed, subs, tabs, active: '' };
    if (!tabs.length) { const home = makeTab('home', '', g.id); group.tabs = [home]; group.active = home.uid; }
    else group.active = tabs.some(t => t.uid === g.active) ? g.active : tabs[0].uid;
    groups.push(group);
  }
  if (!groups.length && raw.groups.length) return null;   // todo inválido: disposición nueva; vacía a propósito: se respeta
  const prefs: Record<string, Prefs> = {};
  for (const [id, p] of Object.entries(raw.prefs && typeof raw.prefs === 'object' ? raw.prefs : {}) as [string, any][]) {
    const alias = typeof p?.alias === 'string' ? clean(p.alias) : '';   // un `color` viejo se ignora: el color es el de la lista del Lab
    if (alias) prefs[id] = { alias };
  }
  const all = groups.flatMap(g => g.tabs);
  let split: Split | null = null;
  const s = raw.split;
  if (s && typeof s.left === 'string' && typeof s.right === 'string' && s.left !== s.right && all.some(t => t.uid === s.left) && all.some(t => t.uid === s.right)) {
    const bothChart = all.find(t => t.uid === s.left)!.type === 'chart' && all.find(t => t.uid === s.right)!.type === 'chart';
    if (!bothChart) split = { left: s.left, right: s.right, ratio: typeof s.ratio === 'number' ? Math.min(1 - MIN_RATIO, Math.max(MIN_RATIO, s.ratio)) : 0.5 };
  }
  let focus = all.some(t => t.uid === raw.focus) ? raw.focus as string : groups[0]?.active || '';
  if (split && focus !== split.left && focus !== split.right) focus = split.left;
  return { groups, focus, split, prefs };
}
/** Disposición de la versión anterior (una por proyecto): «General» pasa a pestañas sueltas y los demás grupos a subgrupos. */
function migrate(userId: string): Workspace | null {
  const keys: string[] = [], prefix = `galecore:lab:work:${userId}:`;
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith(prefix)) keys.push(k); }
  const groups: ProjectGroup[] = [];
  for (const k of keys) {
    const project = k.slice(prefix.length);
    const old = JSON.parse(localStorage.getItem(k) || 'null');
    if (!project || !old || !Array.isArray(old.groups)) continue;
    const subs: SubGroup[] = [], tabs: WorkTab[] = [];
    for (const g of old.groups) for (const t of Array.isArray(g?.tabs) ? g.tabs : []) {
      if (!t || t.type === 'home') continue;
      const named = g.name !== 'General' && typeof g.name === 'string';
      let sub = named ? subs.find(s => norm(s.name) === norm(g.name)) : undefined;
      if (named && !sub) { sub = { id: newSubId(), name: g.name }; subs.push(sub); }
      tabs.push({ ...t, project, ...(sub ? { sub: sub.id } : {}) });
    }
    groups.push({ id: project, collapsed: false, subs, tabs: [makeTab('home', '', project), ...tabs], active: '' });
  }
  if (!groups.length) return null;
  const last = localStorage.getItem(legacyLast(userId));
  groups.sort((a, b) => (a.id === last ? -1 : 0) - (b.id === last ? -1 : 0));
  return sanitize({ groups: groups.map(g => ({ ...g, active: g.tabs[0].uid })), focus: groups[0].tabs[0].uid });
}
export function loadPanel(userId: string, project = DEFAULT_PROJECT): Workspace {
  try {
    const raw = localStorage.getItem(key(userId));
    if (raw) return sanitize(JSON.parse(raw)) || emptyWorkspace(project);
    return migrate(userId) || emptyWorkspace(project);
  } catch { return emptyWorkspace(project); }
}
export function savePanel(userId: string, ws: Workspace) {
  try { localStorage.setItem(key(userId), JSON.stringify(ws)); } catch { /* sólo comodidad */ }
}
