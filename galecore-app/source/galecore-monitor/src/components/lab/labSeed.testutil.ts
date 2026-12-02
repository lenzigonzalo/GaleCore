import { emptyWorkspace, makeTab, openTab, savePanel } from './labTabs';

/** Deja guardada una disposición con un chat abierto (o uno nuevo, sin id) como pestaña activa, para los tests de la pantalla del Lab. */
export function seedChat(projectId: string, chatId = '', userId = 'anon') {
  savePanel(userId, openTab(emptyWorkspace(projectId), makeTab('chat', chatId, projectId)));
}
