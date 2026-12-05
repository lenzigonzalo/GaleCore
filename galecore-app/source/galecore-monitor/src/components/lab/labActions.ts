import { Workspace, closeGroup, closeOthers, closeSub, closeTab, createSub, focusTab, groupOf, leaveSplit, makeTab, moveGroup, moveSub, openSplit, openTab, renameSub, reorder, setCollapsed, setPrefs, setSubCollapsed, setTabAlias, setTabSub, swapSplit, togglePin, ungroupSub } from './labTabs';

type Set = (f: (w: Workspace) => Workspace) => void;
/** Todo lo que la barra de pestañas puede hacer sobre la disposición. Lo que toca al Lab (renombrar o mover un chat) lo reemplaza quien la usa. */
export interface BarActions {
  focus: (uid: string) => void; close: (uid: string) => void; closeOthers: (uid: string) => void; pin: (uid: string) => void;
  renameTab: (uid: string, name: string) => void; moveToSub: (uid: string, sub: string | null) => void; newSub: (project: string, name: string, uid?: string) => void;
  moveChat: (uid: string, project: string, before?: string) => void; openRight: (uid: string) => void; reorder: (uid: string, target: string | null, after: boolean) => void;
  toggleGroup: (project: string) => void; renameGroup: (project: string, name: string) => void; color: (project: string, color: string) => void; closeGroup: (project: string) => void;
  toggleSub: (project: string, sub: string) => void; renameSub: (project: string, sub: string, name: string) => void; ungroupSub: (project: string, sub: string) => void; closeSub: (project: string, sub: string) => void;
  dragging: (uid: string | null) => void;
  /** Casita del grupo: enfoca la Portada del proyecto (la crea si falta). */ openHome: (project: string) => void;
  moveGroup: (project: string, target: string, after: boolean) => void; moveSub: (project: string, sub: string, target: string, after: boolean) => void;
  /** «Quitar de la vista»: sale de la división sin cerrarse. */ leaveSplit: (uid: string) => void;
  /** «Mover a la izquierda/derecha»: las dos vistas cambian de lado. */ swapSplit: (uid: string) => void;
}
export const workspaceActions = (set: Set): BarActions => ({
  focus: uid => set(w => focusTab(w, uid)), close: uid => set(w => closeTab(w, uid)), closeOthers: uid => set(w => closeOthers(w, uid)), pin: uid => set(w => togglePin(w, uid)),
  renameTab: (uid, name) => set(w => setTabAlias(w, uid, name)), moveToSub: (uid, sub) => set(w => setTabSub(w, uid, sub)), newSub: (project, name, uid) => set(w => createSub(w, project, name, uid)),
  moveChat: () => {}, openRight: uid => set(w => openSplit(w, uid)), reorder: (uid, target, after) => set(w => reorder(w, uid, target, after)),
  toggleGroup: project => set(w => setCollapsed(w, project, !groupOf(w, project)?.collapsed)),
  renameGroup: (project, name) => set(w => setPrefs(w, project, { alias: name })), color: () => {}, closeGroup: project => set(w => closeGroup(w, project)),
  toggleSub: (project, sub) => set(w => setSubCollapsed(w, project, sub, !groupOf(w, project)?.subs.find(s => s.id === sub)?.collapsed)),
  renameSub: (project, sub, name) => set(w => renameSub(w, project, sub, name)), ungroupSub: (project, sub) => set(w => ungroupSub(w, project, sub)), closeSub: (project, sub) => set(w => closeSub(w, project, sub)),
  dragging: () => {}, openHome: project => set(w => openTab(w, makeTab('home', '', project))),
  moveGroup: (project, target, after) => set(w => moveGroup(w, project, target, after)), moveSub: (project, sub, target, after) => set(w => moveSub(w, project, sub, target, after)), leaveSplit: uid => set(w => leaveSplit(w, uid)), swapSplit: uid => set(w => swapSplit(w, uid)),
});

/** Campo de texto (input, textarea, contenteditable): ahí Ctrl+Mayús+flechas conserva el «seleccionar palabra» nativo. */
export const isTextField = (el: EventTarget | null): boolean => {
  const e = el as HTMLElement | null;
  return !!e && (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' || e.isContentEditable || !!e.closest?.('[contenteditable="true"], [contenteditable=""]'));
};
