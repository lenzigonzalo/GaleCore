import apiClient from './client';
import type { SpaceItem } from './space';
import type { Vigil } from './vigilando';

/**
 * Pantalla «Hoy» (WS-0107): lo que pide decisión, la cartera y lo que se vigila. Lee el contrato genérico de la ficha
 * de cualquier pieza `agent/*`: el front no nombra ningún agente. Sin cálculos de negocio: sólo suma lo que da la API.
 */
export interface Alternativa { titulo: string; cambia?: string; hay_que_creer?: string; invalida?: string; revisar_si?: string | null }
/** Antes/después de un plan sobre la foto; lo calcula el harness por código (el front sólo lo muestra). */
export interface Impacto { plan: string; caja_usd: number | null; caja_pct: number | null; spy_pct: number | null; spy_menos10_usd: number | null; viable: boolean; nota?: string | null }
/** Lo que la mesa prefiere: `opcion` 0 = no tocar, 1..n = la alternativa. Se adopta con un clic. */
export interface Propuesta { opcion: number; por_que: string; resigna: string; elegiria_otra_si: string }
export interface Ficha {
  id: string; estado: string; disparo?: string | { texto?: string };
  sabe?: string[]; no_mide?: string[]; alternativas?: Alternativa[];
  decision?: string; propuesta?: Propuesta | null; impactos?: Impacto[]; motivo_no_tocar?: string; falta?: string; vigilar?: string;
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
    if (!Array.isArray(content.fichas)) continue;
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

/** La elección que corresponde a la propuesta de la mesa (`no_tocar` o el número de la alternativa), o null. */
export function eleccionPropuesta(ficha: Ficha): string | null {
  const o = ficha.propuesta?.opcion;
  if (o == null) return null;
  if (o === 0) return 'no_tocar';
  return ficha.alternativas?.[o - 1] ? String(o) : null;
}

/** Borrador del chat para «Preguntar en el chat». */
export function borradorDeFicha(p: FichaPendiente): string {
  const f = p.ficha;
  const alts = (f.alternativas ?? []).map((a, i) => `${i + 1}) ${a.titulo}`).join(' ');
  const elegida = eleccionPropuesta(f);
  const prop = elegida && f.propuesta ? [`Propuesta de la mesa: ${tituloDeEleccion(f, elegida)} — ${f.propuesta.por_que}`] : [];
  return [`Sobre la ficha de ${p.agent}: ${f.decision ?? ''}`, `Sabe: ${(f.sabe ?? []).join(' · ')}`, `No mide: ${(f.no_mide ?? []).join(' · ')}`, `Alternativas: ${alts}`, ...prop].join('\n');
}

// ── Cartera consolidada ──

/** `reportDate`: el día del dato de cierre (IBKR Flex); `asOf` es la hora de la consulta. */
export interface CarteraBroker { id: string; name: string; status: string; totalUsd?: number | null; asOf?: string | null; reportDate?: string | null; isClose?: boolean; message?: string | null }
export interface CarteraPosicion { broker: string; symbol: string; description?: string; type: string; quantity: number; marketValueUsd?: number | null; pnlUsd?: number | null; currency?: string }
export interface CarteraEfectivo { broker?: string; currency?: string; amount?: number | null; amountUsd?: number | null }
export interface CarteraFx { name?: string; rate?: number; asOf?: string; source?: string }
export interface Cartera { totalUsd: number | null; cashUsd: number | null; cashPct: number | null; sinDatos: string[]
  brokers?: CarteraBroker[]; positions?: CarteraPosicion[]; cash?: CarteraEfectivo[]; fx?: CarteraFx | null }
interface ConsolidatedResponse { totalUsd?: number | null; brokers?: CarteraBroker[]; cash?: CarteraEfectivo[]; positions?: CarteraPosicion[]; fx?: CarteraFx | null }

/** Total y efectivo tal como los suma la API (nada más); los brokers que no dieron datos van aparte. */
export function carteraDe(r: ConsolidatedResponse): Cartera {
  const total = typeof r.totalUsd === 'number' ? r.totalUsd : null;
  const amounts = (r.cash ?? []).map(c => c.amountUsd).filter((n): n is number => typeof n === 'number');
  const cash = amounts.length ? amounts.reduce((a, b) => a + b, 0) : null;
  return { totalUsd: total, cashUsd: cash, cashPct: cash != null && total ? (cash / total) * 100 : null,
    sinDatos: (r.brokers ?? []).filter(b => b.status !== 'ok').map(b => b.name),
    brokers: r.brokers ?? [], positions: r.positions ?? [], cash: r.cash ?? [], fx: r.fx ?? null };
}

export async function fetchCartera(): Promise<Cartera> {
  const { data } = await apiClient.get<ConsolidatedResponse>('/Data/Portfolio/Consolidated', { timeout: 30_000 });
  return carteraDe(data ?? {});
}

/** Exposición directa a un subyacente (acciones/ETF/CEDEAR por valor, opciones por delta), tal como la da la API. */
export interface Exposicion { underlying: string; totalUsd: number; portfolioUsd: number; pctOfPortfolio: number;
  rows: { broker: string; symbol: string; type: string; method: string; exposureUsd: number }[]; missing: string[]; notes: string[] }
export async function fetchExposicion(underlying = 'SPY'): Promise<Exposicion> {
  const { data } = await apiClient.get<Exposicion>('/Data/Portfolio/Exposure', { params: { underlying }, timeout: 30_000 });
  return data;
}

// ── Qué cambió ──

/** Lo que cambió en la cartera entre las dos últimas fotos de cierre (operaciones aproximadas), como lo da la API. */
export interface CambioCartera { broker: string; symbol: string; kind: string; difference?: number; amountUsd?: number | null }
export interface Cambios { from?: string | null; to?: string | null; changes: CambioCartera[]; note?: string | null }
export async function fetchCambios(): Promise<Cambios> {
  const { data } = await apiClient.get<Cambios>('/Data/Portfolio/Changes', { timeout: 30_000 });
  return { ...data, changes: data?.changes ?? [] };
}

// ── Vigilando ──

export interface ResumenVigilando { reglas: number; agentes: number; ultimo: { at: string; ok: boolean } | null }

export function resumenVigilando(items: Vigil[]): ResumenVigilando {
  const last = items.filter(v => v.lastAt && !Number.isNaN(Date.parse(v.lastAt))).sort((a, b) => Date.parse(b.lastAt!) - Date.parse(a.lastAt!))[0];
  return { reglas: items.filter(v => v.kind === 'rule').length, agentes: items.filter(v => v.kind === 'agent').length,
    ultimo: last ? { at: last.lastAt!, ok: last.health !== 'failed' } : null };
}

// ── Evolución del patrimonio ──

/** Total en USD por día (y por cuenta) desde que GaleCore guarda las fotos de la cartera (WS-0120), como lo da la API. */
export interface HistoriaPunto { date: string; totalUsd?: number | null; complete: boolean; brokers: { broker: string; status: string; totalUsd?: number | null }[] }
export interface Historia { from?: string | null; points: HistoriaPunto[]; note: string }
export async function fetchHistoria(days?: number): Promise<Historia> {
  const { data } = await apiClient.get<Historia>('/Data/Portfolio/History', { params: days ? { days } : {}, timeout: 30_000 });
  return { ...data, points: data?.points ?? [], note: data?.note ?? '' };
}
