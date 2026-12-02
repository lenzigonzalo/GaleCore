import { notifyChat, playChatSound, readChatPrefs } from './labChatPrefs';

// Sonido y aviso del navegador al terminar o pedir permiso. Dos fuentes (el chat abierto cada 1 s y la lista cada 4 s), sin pisarse.
const seen = new Map<string, { state: string; permission?: string }>();
/** Lo que hace el clic en el aviso: lo fija la pantalla del Lab (abre la pestaña del chat). */
export const chatOpener = { current: (_id: string) => {} };
export const forgetChat = (source: string, id: string) => { seen.delete(source + id); };
export function observeChat(source: string, id: string, title: string, state: string, permission?: string) {
  const before = seen.get(source + id); seen.set(source + id, { state, permission });
  if (!before) return;
  const prefs = readChatPrefs();
  if (before.state === 'running' && state !== 'running' && state !== 'cancelled') { if (prefs.finishSound) playChatSound('done'); notifyChat(title, 'Terminó de responder', () => chatOpener.current(id)); }
  if (permission && permission !== before.permission) { if (prefs.permissionSound) playChatSound('permission'); notifyChat(title, 'Necesita tu permiso', () => chatOpener.current(id)); }
}
