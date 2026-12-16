import apiClient from './client';
import type { SpaceItem } from './space';
import type { Vigil } from './vigilando';

/**
 * Pantalla «Hoy» (WS-0107): lo que pide decisión, la cartera y lo que se vigila. Lee el contrato genérico de la ficha
 * de cualquier pieza `agent/*`: el front no nombra ningún agente. Sin cálculos de negocio: sólo suma lo que da la API.
 */
export interface Alternativa { titulo: string; cambia?: string; hay_que_creer?: string; invalida?: string }
export interface Ficha {
  id: string; estado: string; disparo?: string | { texto?: string };
  sabe?: string[]; no_mide?: string[]; alternativas?: Alternativa[];
  decision?: string; motivo_no_tocar?: string; falta?: string; vigilar?: string;
  actualizada?: string; error?: string; decidida?: unknown;
}
export interface FichaPendiente { agent: string; project: string | null; ficha: Ficha }

const parse = (s: string): Record<string, any> => { try { return JSON.parse(s) ?? {}; } catch { return {}; } };
const stamp = (f: Ficha) => { const t = Date.parse(f.actualizada ?? ''); return Number.isFinite(t) ? t : 0; };

/** Las fichas en `requiere_decision` de todas las piezas `agent`, las más nuevas primero. */
export function fichasPendientes(pieces: SpaceItem[]): FichaPendiente[] {
  const out: FichaPendiente[] = [];
  for (const piece of pieces) {
    if (piece.kind !== 'agent') continue;
    const content = parse(piece.content);
    if (content.status === 'cancelled' || !Array.isArray(content.fichas)) continue;   // BF-0036: un agente borrado no pide decisiones
    for (const ficha of content.fichas as Ficha[]) {
      if (ficha && ficha.estado === 'requiere_decision') out.push({ agent: String(content.name || piece.key), project: content.project ?? null, ficha });
    }
  }
  return out.sort((a, b) => stamp(b.ficha) - stamp(a.ficha));
}

/** Hay algo para decidir en el futuro: alguna pieza `agent` publica fichas o corre en la nube. */
export function hayAgentes(pieces: SpaceItem[]): boolean {
  return pieces.some(piece => {
    if (piece.kind !== 'agent') return false;
    const content = parse(piece.content);
    return Array.isArray(content.fichas) || content.runs_on === 'cloud';
  });
}

/** Lo que se le dice a la ficha: el título de la alternativa elegida o el del botón. */
export function tituloDeEleccion(ficha: Ficha, choice: string): string {
  if (choice === 'no_tocar') return 'No tocar';
  if (choice === 'no_por_ahora') return 'No por ahora';
  return ficha.alternativas?.[Number(choice) - 1]?.titulo ?? `Opción ${choice}`;
}

/** Borrador del chat para «Preguntar en el chat». */
export function borradorDeFicha(p: FichaPendiente): string {
  const f = p.ficha;
  const alts = (f.alternativas ?? []).map((a, i) => `${i + 1}) ${a.titulo}`).join(' ');
  return [`Sobre la ficha de ${p.agent}: ${f.decision ?? ''}`, `Sabe: ${(f.sabe ?? []).join(' · ')}`, `No mide: ${(f.no_mide ?? []).join(' · ')}`, `Alternativas: ${alts}`].join('\n');
}

// ── Cartera consolidada ──

export interface CarteraBroker { id: string; name: string; status: string }
export interface Cartera { totalUsd: number | null; cashUsd: number | null; cashPct: number | null; sinDatos: string[] }
interface ConsolidatedResponse { totalUsd?: number | null; brokers?: CarteraBroker[]; cash?: { amountUsd?: number | null }[] }

/** Total y efectivo tal como los suma la API (nada más); los brokers que no dieron datos van aparte. */
export function carteraDe(r: ConsolidatedResponse): Cartera {
  const total = typeof r.totalUsd === 'number' ? r.totalUsd : null;
  const amounts = (r.cash ?? []).map(c => c.amountUsd).filter((n): n is number => typeof n === 'number');
  const cash = amounts.length ? amounts.reduce((a, b) => a + b, 0) : null;
  return { totalUsd: total, cashUsd: cash, cashPct: cash != null && total ? (cash / total) * 100 : null,
    sinDatos: (r.brokers ?? []).filter(b => b.status !== 'ok').map(b => b.name) };
}

export async function fetchCartera(): Promise<Cartera> {
  const { data } = await apiClient.get<ConsolidatedResponse>('/Data/Portfolio/Consolidated', { timeout: 30_000 });
  return carteraDe(data ?? {});
}

// ── Vigilando ──

export interface ResumenVigilando { reglas: number; agentes: number; inactivas: number; ultimo: { at: string; ok: boolean } | null }

/** Sólo cuenta lo que mira ahora (`active`); lo pausado, cumplido o vencido va aparte (owner 08/12: el número tiene que
 *  coincidir con la lista que se abre). */
export function resumenVigilando(items: Vigil[]): ResumenVigilando {
  const activas = items.filter(v => v.status === 'active');
  const last = activas.filter(v => v.lastAt && !Number.isNaN(Date.parse(v.lastAt))).sort((a, b) => Date.parse(b.lastAt!) - Date.parse(a.lastAt!))[0];
  return { reglas: activas.filter(v => v.kind === 'rule').length, agentes: activas.filter(v => v.kind === 'agent').length,
    inactivas: items.length - activas.length, ultimo: last ? { at: last.lastAt!, ok: last.health !== 'failed' } : null };
}

/** Estado de una vigilancia en palabras, con su tono (guía §6.1). */
export function estadoVigilancia(v: Vigil): { tone: 'ok' | 'error' | 'off'; text: string } {
  if (v.status === 'active') return v.health === 'failed' ? { tone: 'error', text: 'Falló la última pasada' } : { tone: 'ok', text: 'Activa' };
  return { tone: 'off', text: ({ paused: 'En pausa', pending: 'Sin activar', met: 'Se cumplió', expired: 'Vencida', cancelled: 'Cancelada' } as Record<string, string>)[v.status] || 'En pausa' };
}

// ── Evolución de la cartera (fotos diarias, WS-0120) ──

export interface PuntoCartera { date: string; totalUsd: number; complete: boolean; comparable: boolean; breakNote?: string }
interface HistoryResponse { points?: { date?: string; totalUsd?: number | null; complete?: boolean; comparable?: boolean; breakNote?: string }[] }

/** El total por día tal como lo guarda la API; los días sin total no se dibujan. */
export function puntosDe(r: HistoryResponse): PuntoCartera[] {
  return (r.points ?? []).filter(p => typeof p.date === 'string' && typeof p.totalUsd === 'number')
    .map(p => ({ date: p.date!, totalUsd: p.totalUsd!, complete: p.complete !== false, comparable: p.comparable !== false, breakNote: p.breakNote }));
}

export async function fetchEvolucion(days = 30): Promise<PuntoCartera[]> {
  const { data } = await apiClient.get<HistoryResponse>('/Data/Portfolio/History', { params: { days }, timeout: 30_000 });
  return puntosDe(data ?? {});
}
