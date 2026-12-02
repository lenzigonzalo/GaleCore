import { emptyWorkspace, makeTab, openTab, saveLastProject, saveWorkspace } from './labTabs';

/** Deja guardada una disposición con un chat abierto (o uno nuevo, sin id) como pestaña activa, para los tests de la pantalla del Lab. */
export function seedChat(projectId: string, chatId = '', userId = 'anon') {
  saveWorkspace(userId, projectId, openTab(emptyWorkspace(), makeTab('chat', chatId)));
  saveLastProject(userId, projectId);
}
