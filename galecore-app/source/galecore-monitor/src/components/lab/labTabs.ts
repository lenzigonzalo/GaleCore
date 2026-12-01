// Pestañas de la pantalla de trabajo (WS-0107, §A4): el conjunto de pestañas de cada proyecto, sin React.
// Un proyecto abre siempre en su Portada; el resto se abre con un clic en lo que el proyecto tiene.

export type TabType = 'home' | 'chat' | 'chart' | 'agent' | 'file' | 'files' | 'strat';
/** `uid` es estable (la clave de React): un chat nuevo cambia de `id` al crearse pero no se remonta. */
export interface WorkTab { type: TabType; id: string; uid: string; title?: string }
export interface Layout {
  tabs: WorkTab[];
  /** Pestaña que se ve a la izquierda (uid). */
  active: string;
  /** Pestaña que se ve a la derecha (uid), si el panel está dividido. */
  split: string | null;
  /** Cerradas en esta sesión, para Ctrl+Shift+T (no se guardan). */
  closed: WorkTab[];
}

export const NEW_CHAT = 'nuevo';
let counter = 0;
export const newUid = () => 'p' + Date.now().toString(36) + (counter++).toString(36);
export const isNewChat = (t: WorkTab) => t.type === 'chat' && t.id.startsWith(NEW_CHAT);
export const sameTab = (a: { type: string; id: string }, b: { type: string; id: string }) => a.type === b.type && a.id === b.id;
export const makeTab = (type: TabType, id = '', title?: string): WorkTab => ({ type, id: type === 'chat' && !id ? NEW_CHAT + newUid() : id, uid: type === 'home' ? 'home' : newUid(), ...(title ? { title } : {}) });

export const emptyLayout = (): Layout => ({ tabs: [makeTab('home')], active: 'home', split: null, closed: [] });

const key = (userId: string, projectId: string) => `galecore:lab:tabs:${userId}:${projectId}`;
const TYPES: TabType[] = ['home', 'chat', 'chart', 'agent', 'file', 'files', 'strat'];

export function loadLayout(userId: string, projectId: string): Layout {
  try {
    const raw = JSON.parse(localStorage.getItem(key(userId, projectId)) || 'null');
    if (!raw || !Array.isArray(raw.tabs)) return emptyLayout();
    const seen = new Set<string>();
    const tabs: WorkTab[] = raw.tabs.filter((t: WorkTab) => t && TYPES.includes(t.type) && typeof t.id === 'string' && typeof t.uid === 'string' && !seen.has(t.uid) && seen.add(t.uid))
      .map((t: WorkTab) => ({ type: t.type, id: t.id, uid: t.uid, ...(typeof t.title === 'string' && t.title ? { title: t.title } : {}) }));
    if (!tabs.some(t => t.type === 'home')) tabs.unshift(makeTab('home'));
    const has = (uid: unknown) => typeof uid === 'string' && tabs.some(t => t.uid === uid);
    return { tabs, active: has(raw.active) ? raw.active : 'home', split: has(raw.split) ? raw.split : null, closed: [] };
  } catch { return emptyLayout(); }
}
export function saveLayout(userId: string, projectId: string, layout: Layout) {
  try { localStorage.setItem(key(userId, projectId), JSON.stringify({ tabs: layout.tabs, active: layout.active, split: layout.split })); } catch { /* sólo comodidad */ }
}

/** Abre la pestaña (o enfoca la que ya existe) en el panel pedido. */
export function openTab(layout: Layout, tab: WorkTab, pane: 0 | 1 = 0): Layout {
  const found = layout.tabs.find(t => sameTab(t, tab) && !isNewChat(t));
  const target = found || tab;
  const tabs = found ? layout.tabs : [...layout.tabs, tab];
  return pane === 1 ? { ...layout, tabs, split: target.uid } : { ...layout, tabs, active: target.uid };
}

export function closeTab(layout: Layout, uid: string): Layout {
  const index = layout.tabs.findIndex(t => t.uid === uid);
  if (index < 0 || layout.tabs[index].type === 'home') return layout;
  const tabs = layout.tabs.filter(t => t.uid !== uid);
  const active = layout.active === uid ? (tabs[Math.min(index, tabs.length - 1)] || tabs[0]).uid : layout.active;
  return { tabs, active, split: layout.split === uid ? null : layout.split, closed: [...layout.closed, layout.tabs[index]] };
}

/** Ctrl+Shift+T: la última cerrada que todavía tenga sentido (`valid`). */
export function reopenTab(layout: Layout, valid: (t: WorkTab) => boolean): Layout {
  const closed = [...layout.closed];
  while (closed.length) {
    const tab = closed.pop()!;
    if (valid(tab)) return { ...openTab({ ...layout, closed }, tab) };
  }
  return { ...layout, closed };
}

export const renameTab = (layout: Layout, uid: string, title: string): Layout => ({ ...layout, tabs: layout.tabs.map(t => t.uid === uid ? { ...t, title: title || undefined } : t) });
export const retarget = (layout: Layout, uid: string, id: string): Layout => ({ ...layout, tabs: layout.tabs.map(t => t.uid === uid ? { ...t, id } : t) });
export const dropMatching = (layout: Layout, test: (t: WorkTab) => boolean): Layout => layout.tabs.filter(test).reduce((l, t) => closeTab(l, t.uid), layout);

/** `#lab/<proyecto>` o `#lab/<proyecto>/<tipo>/<id>`: la URL refleja el proyecto y la pestaña (la Portada no lleva sufijo). */
export function hashOf(projectId: string, tab: WorkTab): string {
  const base = '#lab/' + encodeURIComponent(projectId);
  return tab.type === 'home' || isNewChat(tab) ? base : base + '/' + tab.type + '/' + encodeURIComponent(tab.id);
}
export function parseHash(hash: string): { project: string; type?: TabType; id?: string } | null {
  const m = /^#lab\/([^/]+)(?:\/([a-z]+)\/(.+))?$/.exec(hash);
  if (!m) return null;
  const type = m[2] as TabType | undefined;
  try { return { project: decodeURIComponent(m[1]), ...(type && TYPES.includes(type) ? { type, id: decodeURIComponent(m[3]) } : {}) }; } catch { return null; }
}

/** Un color estable por proyecto para la barra (no hay uno guardado en el proyecto). */
const PALETTE = ['#19d3c5', '#a78bfa', '#f5a524', '#3ecf8e', '#ed6666', '#8ebcff', '#eda1bb'];
export function projectColor(id: string): string {
  let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}
