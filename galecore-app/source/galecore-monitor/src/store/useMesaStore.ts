import { create } from 'zustand';
import { Cartera, fetchCartera } from '../api/hoy';
import type { Row } from '../components/hoy/CarteraUnificada';

/**
 * Estado compartido de la Mesa, la Cartera y la Decisión (WS-0118): el ámbito, la fila elegida, qué muestra el panel
 * derecho y el chat de la mesa. Sobrevive a cambiar de pestaña o de vista; es de la persona logueada
 * (`resetUserScopedStores` lo limpia). La cartera se lee una vez y la comparten las vistas (la consolidada tarda).
 */
export type Ambito = 'global' | 'exterior' | 'argentina';
export type Side = 'mesa' | 'detalle' | 'chat';
/** Ámbitos operativos de la configuración inicial (spec A2): IOL es Argentina, el resto Exterior. */
export const LOCAL_BROKERS = ['iol'];
export const AMBITOS: { id: Ambito; label: string }[] = [{ id: 'global', label: 'Global' }, { id: 'exterior', label: 'Exterior' }, { id: 'argentina', label: 'Argentina' }];
export const scopeOf = (a: Ambito, ids: string[]): string[] | null => a === 'global' ? null : ids.filter(id => (a === 'argentina') === LOCAL_BROKERS.includes(id));

const PREF = 'galecore:mesa:prefs';
interface Prefs { ambito: Ambito; sideOpen: boolean; ratio: Record<string, number> }
const readPrefs = (): Prefs => {
  try { const p = JSON.parse(localStorage.getItem(PREF) || '{}'); return { ambito: AMBITOS.some(a => a.id === p.ambito) ? p.ambito : 'global', sideOpen: p.sideOpen !== false, ratio: p.ratio && typeof p.ratio === 'object' ? p.ratio : {} }; }
  catch { return { ambito: 'global', sideOpen: true, ratio: {} }; }
};
const savePrefs = (p: Prefs) => { try { localStorage.setItem(PREF, JSON.stringify(p)); } catch { /* preferencia de vista */ } };

interface State extends Prefs {
  cartera: Cartera | null; carteraError: boolean; loading: boolean;
  sel: Row | null;
  /** Cuenta elegida (filtra la tabla y su resumen va al Detalle); excluyente con `sel`. */
  cuenta: string | null;
  /** Panel derecho por vista ('mesa', 'cartera', 'decision:<id>'): qué pestaña muestra. */
  side: Record<string, Side>;
  /** Chat de la mesa: un solo hilo aunque se vea al costado o en su pestaña. null = todavía no se escribió. */
  chatId: string | null;
  /** Referencias que el trader sacó del mensaje (se vuelven a mostrar cuando cambia la selección). */
  hiddenRefs: string[];
  loadCartera: (force?: boolean) => Promise<void>;
  setAmbito: (a: Ambito) => void;
  select: (row: Row | null) => void;
  selectCuenta: (id: string | null) => void;
  setSide: (view: string, side: Side) => void;
  /** Cierra el panel de una vista que lo abre a pedido (Inicio): sin pestaña elegida, no hay panel. */
  closeSide: (view: string) => void;
  setSideOpen: (open: boolean) => void;
  setRatio: (view: string, ratio: number) => void;
  setChatId: (id: string | null) => void;
  hideRef: (id: string) => void;
  reset: () => void;
}

let inflight: Promise<void> | null = null;
export const useMesaStore = create<State>((set, get) => ({
  ...readPrefs(),
  cartera: null, carteraError: false, loading: false, sel: null, cuenta: null, side: {}, chatId: null, hiddenRefs: [],
  loadCartera: (force = false) => {
    if (inflight) return inflight;
    if (get().cartera && !force) return Promise.resolve();
    set({ loading: true });
    inflight = fetchCartera()
      .then(cartera => set({ cartera, carteraError: false }))
      .catch(() => set({ carteraError: true }))
      .finally(() => { inflight = null; set({ loading: false }); });
    return inflight;
  },
  setAmbito: ambito => {
    const { cartera, sel } = get();
    const scope = scopeOf(ambito, (cartera?.brokers ?? []).map(b => b.id));
    const cuenta = get().cuenta;
    set({ ambito, sel: sel && scope && !scope.includes(sel.broker) ? null : sel, cuenta: cuenta && scope && !scope.includes(cuenta) ? null : cuenta });
    savePrefs({ ambito, sideOpen: get().sideOpen, ratio: get().ratio });
  },
  select: sel => set({ sel, hiddenRefs: [] }),
  selectCuenta: cuenta => set({ cuenta, hiddenRefs: [] }),
  setSide: (view, side) => set(s => ({ side: { ...s.side, [view]: side }, sideOpen: true })),
  closeSide: view => set(s => { const side = { ...s.side }; delete side[view]; return { side }; }),
  setSideOpen: sideOpen => { set({ sideOpen }); savePrefs({ ambito: get().ambito, sideOpen, ratio: get().ratio }); },
  setRatio: (view, r) => { const ratio = { ...get().ratio, [view]: Math.min(0.8, Math.max(0.4, r)) }; set({ ratio }); savePrefs({ ambito: get().ambito, sideOpen: get().sideOpen, ratio }); },
  setChatId: chatId => set({ chatId }),
  hideRef: id => set(s => ({ hiddenRefs: [...s.hiddenRefs, id] })),
  reset: () => { inflight = null; set({ cartera: null, carteraError: false, loading: false, sel: null, cuenta: null, side: {}, chatId: null, hiddenRefs: [] }); },
}));
