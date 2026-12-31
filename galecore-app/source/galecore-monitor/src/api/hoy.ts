import apiClient from './client';
import type { RendimientoNeto } from './cartera';
import type { SpaceItem } from './space';
import { missedLastSession, uncheckedSince } from '../utils/marketSession';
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
export interface Cartera { totalUsd: number | null; cashUsd: number | null; cashPct: number | null; sinDatos: string[]; /** El MEP está fuera de lugar: por qué, y el total con el último sano. */ mepDudoso?: { motivo: string; totalSano: number | null }; /** Sumados con un cierre atrasado: «IBKR del 22/12». */ viejos?: string[] }
interface ConsolidatedResponse { totalUsd?: number | null; brokers?: CarteraBroker[]; cash?: { amountUsd?: number | null }[]; gaps?: { name: string; kind: string; lastGoodDate?: string | null }[]; totalIsDoubtful?: boolean; totalAtLastGoodFxUsd?: number | null; fx?: { reasons?: string[] } | null }

/** Total y efectivo tal como los suma la API (nada más); los brokers que no dieron datos van aparte. */
export function carteraDe(r: ConsolidatedResponse): Cartera {
  const total = typeof r.totalUsd === 'number' ? r.totalUsd : null;
  const amounts = (r.cash ?? []).map(c => c.amountUsd).filter((n): n is number => typeof n === 'number');
  const cash = amounts.length ? amounts.reduce((a, b) => a + b, 0) : null;
  return { totalUsd: total, cashUsd: cash, cashPct: cash != null && total ? (cash / total) * 100 : null,
    // Falta un dato sólo de un broker que falló o que sumaba y se desconectó: el que nunca se conectó o se dejó afuera no (igual que la API).
    sinDatos: Array.from(new Set([...(r.brokers ?? []).filter(b => ['error', 'invalid', 'partial'].includes(b.status)).map(b => b.name),
      ...(r.gaps ?? []).filter(g => g.kind !== 'stale').map(g => g.name)])),
    ...viejosDe(r.gaps ?? []),
    ...(r.totalIsDoubtful ? { mepDudoso: { motivo: (r.fx?.reasons ?? []).join(' '), totalSano: r.totalAtLastGoodFxUsd ?? null } } : {}) };
}

const dia = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
function viejosDe(gaps: { name: string; kind: string; lastGoodDate?: string | null }[]): { viejos?: string[] } {
  const viejos = gaps.filter(g => g.kind === 'stale').map(g => g.lastGoodDate ? `${g.name} del ${dia(g.lastGoodDate)}` : g.name);
  return viejos.length ? { viejos } : {};
}

export async function fetchCartera(): Promise<Cartera> {
  const { data } = await apiClient.get<ConsolidatedResponse>('/Data/Portfolio/Consolidated', { timeout: 30_000 });
  return carteraDe(data ?? {});
}

// ── Vigilando ──

export interface ResumenVigilando { reglas: number; agentes: number; inactivas: number; ultimo: { at: string; ok: boolean; /** Anterior a la última rueda: no alcanza para darlo por bueno. */ vieja: boolean } | null; /** Activas cuya última pasada falló. */ fallaron: number;
  /** Reglas activas que no revisaron en la última rueda, y la pasada más nueva entre ellas. */ sinRevisar: { n: number; desde: string | null } | null }

/** Una regla se revisa cada 5 minutos con la bolsa abierta: sin ninguna pasada desde que abrió la última rueda, está atrasada. */
const reglaAtrasada = (v: Vigil, now: Date) => v.kind === 'rule' && v.status === 'active' && missedLastSession(v.lastAt, now);

/** Sólo cuenta lo que mira ahora (`active`); lo pausado, cumplido o vencido va aparte (owner 08/12: el número tiene que
 *  coincidir con la lista que se abre). */
export function resumenVigilando(items: Vigil[], now = new Date()): ResumenVigilando {
  const activas = items.filter(v => v.status === 'active');
  const viejas = activas.filter(v => reglaAtrasada(v, now)), desde = viejas.map(v => v.lastAt).filter((a): a is string => !!a).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
  const last = activas.filter(v => v.lastAt && !Number.isNaN(Date.parse(v.lastAt))).sort((a, b) => Date.parse(b.lastAt!) - Date.parse(a.lastAt!))[0];
  return { reglas: activas.filter(v => v.kind === 'rule').length, agentes: activas.filter(v => v.kind === 'agent').length,
    inactivas: items.length - activas.length, ultimo: last ? { at: last.lastAt!, ok: last.health !== 'failed', vieja: missedLastSession(last.lastAt, now) } : null, fallaron: activas.filter(v => v.health === 'failed').length,
    sinRevisar: viejas.length ? { n: viejas.length, desde } : null };
}

/** Estado de una vigilancia en palabras, con su tono (guía §6.1). */
export function estadoVigilancia(v: Vigil, now = new Date()): { tone: 'ok' | 'warning' | 'error' | 'off'; text: string } {
  if (v.status === 'active') {
    if (v.health === 'failed') return { tone: 'error', text: 'Falló la última pasada' };
    if (reglaAtrasada(v, now)) return { tone: v.lastAt ? 'warning' : 'off', text: uncheckedSince(v.lastAt) };
    // Un agente tiene su propio horario: sin una pasada reciente no se afirma que esté mirando ni que falle.
    if (v.kind === 'agent' && missedLastSession(v.lastAt, now)) return { tone: 'off', text: v.lastAt ? 'Encendido' : 'Todavía no corrió' };
    return { tone: 'ok', text: 'Activa' };
  }
  return { tone: 'off', text: ({ paused: 'En pausa', pending: 'Sin activar', met: 'Se cumplió', expired: 'Vencida', cancelled: 'Cancelada' } as Record<string, string>)[v.status] || 'En pausa' };
}

// ── Evolución de la cartera ──

export interface PuntoCartera { date: string; totalUsd: number }
/** El mes sin depósitos ni retiros, tal como lo mide la API. */
export interface MesNeto { from?: string; to?: string; status: string; reasons: string[]; gainUsd?: number; twrPct?: number; spyPct?: number }
export interface EvolucionCartera { puntos: PuntoCartera[]; avisos: string[]; mes?: MesNeto }

/**
 * El valor día por día del mes, de la misma fuente que «Ver detalle» (`Portfolio/Activity`: lo que informa cada broker). Las fotos
 * guardadas (`Portfolio/History`) dependen de que la PC estuviera prendida y mostraban otro total.
 */
export async function fetchEvolucion(): Promise<EvolucionCartera> {
  const { data } = await apiClient.get<{ series?: { date: string; valueUsd: number }[]; warnings?: string[]; brokers?: { warnings?: string[] }[]; returns?: RendimientoNeto[] }>('/Data/Portfolio/Activity', { params: { period: 'month' }, timeout: 90_000 });
  const m = data?.returns?.find(r => r.id === 'month');
  return { ...(m ? { mes: { from: m.from, to: m.to, status: m.status, reasons: m.reasons ?? [], gainUsd: m.gainUsd, twrPct: m.twrPct, spyPct: m.benchmark?.twrPct } } : {}),
    puntos: (data?.series ?? []).filter(p => typeof p.valueUsd === 'number').map(p => ({ date: p.date, totalUsd: p.valueUsd })),
    // El aviso habla de esta serie, no del total de arriba, que se lee aparte y puede tener a ese broker.
    avisos: [...(data?.warnings ?? []).map(w => w.replace('el total no lo incluye', 'el gráfico no lo incluye')), ...(data?.brokers ?? []).flatMap(b => b.warnings ?? [])] };
}
