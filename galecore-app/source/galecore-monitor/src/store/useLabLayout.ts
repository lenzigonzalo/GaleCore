import { create } from 'zustand';

// Lista de proyectos del Chat oculta o visible: la escribe el riel (botón, clic en «Chat», Ctrl+B) y la lee Lab.tsx. Preferencia de vista de este navegador.
const KEY = 'galecore:lab:list-hidden';
const read = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
interface State { listHidden: boolean; toggleList: () => void }
export const useLabLayout = create<State>((set, get) => ({
  listHidden: read(),
  toggleList: () => {
    const listHidden = !get().listHidden;
    try { localStorage.setItem(KEY, listHidden ? '1' : '0'); } catch { /* disponible hasta recargar */ }
    set({ listHidden });
  },
}));
