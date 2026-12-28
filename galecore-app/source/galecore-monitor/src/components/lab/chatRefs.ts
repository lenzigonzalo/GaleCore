import { useEffect } from 'react';
import { create } from 'zustand';
import type { RefKind } from '../common/RefChip';

/**
 * Referencias del chat (WS-0107/0118, 08/12): lo que el trader eligió como contexto de una conversación. Una referencia
 * es un objeto de GaleCore (cuenta, posición, gráfico, tablero, estrategia, agente…) con lo que se veía en pantalla y las
 * consultas que lo amplían. Viajan estructuradas al Lab, que se las da al motor como un bloque y las guarda en el
 * mensaje (el trader ve qué recibió). No limitan la pregunta.
 *
 * Dos listas, separadas a propósito:
 * - `attached`: las de cada conversación (por la clave de su borrador). Sólo cambian por acción del trader: cambiar de
 *   pestaña o de selección no toca el contexto de un chat en curso.
 * - `offered`: lo que cada vista está mostrando ahora (por fuente). Es la lista del «+» de la caja del chat.
 * - `recent`: lo que una vista dejó de mostrar (otra pantalla, otra pestaña), con la hora en que se vio. Inicio y el
 *   chat no están a la vista a la vez: así la cartera se puede sumar al volver al chat (WS-0129).
 * Para sumar un objeto nuevo alcanza con construir su `ChatRef` y ofrecerlo (`useOfferRefs`).
 */
export interface ChatRef {
  /** Estable por objeto: `<tipo>:<clave>` (p. ej. `posicion:ibkr:SPY`). Dos con el mismo id son el mismo objeto. */
  id: string;
  /** Tipo legible (cuenta, posición, gráfico, tablero…). */
  kind: string;
  /** Lo que se ve en la etiqueta. */
  label: string;
  /** Lo que se veía en pantalla, en una línea: lo recibe el modelo tal cual. */
  summary?: string;
  /** Consultas de GaleCore que amplían el objeto (lo que el modelo puede buscar con herramientas). */
  tools?: string[];
  /** Hora en que se tomó lo visible (para que el modelo no lo trate como dato fresco). */
  at?: string;
}

const KEY = 'galecore:chat-refs';
const read = (): Record<string, ChatRef[]> => { try { const v = JSON.parse(sessionStorage.getItem(KEY) || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
const save = (v: Record<string, ChatRef[]>) => { try { sessionStorage.setItem(KEY, JSON.stringify(v)); } catch { /* preferencia de la pestaña del navegador */ } };

interface State {
  attached: Record<string, ChatRef[]>;
  offered: Record<string, ChatRef[]>;
  recent: ChatRef[];
  attach: (chat: string, ref: ChatRef) => void;
  detach: (chat: string, id: string) => void;
  /** Un chat nuevo recibe su id al primer mensaje: sus referencias pasan a la clave definitiva. */
  rekey: (from: string, to: string) => void;
  offer: (source: string, refs: ChatRef[]) => void;
  reset: () => void;
}

export const useChatRefs = create<State>((set, get) => ({
  attached: read(), offered: {}, recent: [],
  attach: (chat, ref) => { const list = (get().attached[chat] ?? []).filter(r => r.id !== ref.id); const attached = { ...get().attached, [chat]: [...list, ref] }; set({ attached }); save(attached); },
  detach: (chat, id) => { const attached = { ...get().attached, [chat]: (get().attached[chat] ?? []).filter(r => r.id !== id) }; set({ attached }); save(attached); },
  rekey: (from, to) => {
    if (from === to || !get().attached[from]?.length) return;
    const { [from]: moved, ...rest } = get().attached;
    const attached = { ...rest, [to]: moved };
    set({ attached }); save(attached);
  },
  offer: (source, refs) => set(s => {
    const gone = (s.offered[source] ?? []).filter(r => !refs.some(x => x.id === r.id));
    if (!gone.length) return { offered: { ...s.offered, [source]: refs }, recent: s.recent };
    const all = [...gone, ...s.recent.filter(r => !gone.some(g => g.id === r.id))];
    // Datos de tablero y posiciones llevan su propio tope: un tablero grande o muchas posiciones no tapan lo demás.
    const group = (r: ChatRef) => r.kind === 'dato' || r.kind === 'posición' ? r.kind : '';
    const recent = ['', 'posición', 'dato'].flatMap(g => all.filter(r => group(r) === g).slice(0, RECENT));
    return { offered: { ...s.offered, [source]: refs }, recent };
  }),
  reset: () => { set({ attached: {}, offered: {}, recent: [] }); save({}); },
}));

/** El tipo legible de la referencia, al ícono del chip (guía §6.1). */
const KIND: Record<string, RefKind> = { 'posición': 'posicion', 'gráfico': 'grafico', documento: 'archivo', 'decisión': 'estrategia' };
export const refKind = (kind: string): RefKind => KIND[kind] ?? (kind as RefKind);

const NONE: ChatRef[] = [];
const RECENT = 8;
export const useAttachedRefs = (chat: string) => useChatRefs(s => s.attached[chat] ?? NONE);

/** Lo que se puede agregar desde la caja: todo lo ofrecido, sin repetir, menos lo que ya tiene la conversación. */
export function offeredFor(offered: Record<string, ChatRef[]>, attached: ChatRef[]): ChatRef[] {
  const seen = new Set(attached.map(r => r.id));
  return Object.values(offered).flat().filter(r => !seen.has(r.id) && (seen.add(r.id), true));
}

/** Lo visto hace un rato que no está en pantalla ni en la conversación. */
export function recentFor(recent: ChatRef[], offered: ChatRef[], attached: ChatRef[]): ChatRef[] {
  const seen = new Set([...offered, ...attached].map(r => r.id));
  return recent.filter(r => !seen.has(r.id));
}

/** Una vista ofrece lo que muestra mientras está visible; al ocultarse o desmontarse, deja de ofrecerlo. */
export function useOfferRefs(source: string, refs: ChatRef[], visible = true) {
  const sig = visible ? JSON.stringify(refs) : '';
  // Un cambio de contenido (la hora, un número nuevo) reemplaza lo ofrecido sin pasar por vacío; sólo al ocultarse o
  // desmontarse deja de ofrecerse (y pasa a «visto antes»).
  useEffect(() => { useChatRefs.getState().offer(source, visible ? refs : NONE); }, [source, sig]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => useChatRefs.getState().offer(source, NONE), [source]);
}

/** Hora corta de lo visible (es-AR). */
export const visto = (d = new Date()) => d.toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
