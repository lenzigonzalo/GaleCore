import type { Operation } from '../../api/operations';
import type { ChartEvent } from '../../api/chartEvents';
import { isHighImpact } from '../../api/chartEvents';
import type { ShadowPosition } from '../../types/shadow';
import { etOffsetMinutes } from '../../utils/formatters';
import type { Vigil } from '../../api/vigilando';

/**
 * Marcas sobre el precio (WS-0107): lo que el trader hizo («Mis operaciones»), lo que hizo SHADOW y los eventos que
 * mueven el símbolo. Acá sólo hay lo puro: armar las marcas, pegarlas a una vela y encontrar la que se tocó.
 */
export type MarkKind = 'operation' | 'shadow' | 'earnings' | 'macro' | 'watch';

export interface ChartMark {
  id: string;
  kind: MarkKind;
  /** Instante real de la marca (segundos Unix); se pega a una vela con `snapMarks`. */
  at: number;
  position: 'aboveBar' | 'belowBar';
  shape: 'arrowUp' | 'arrowDown' | 'circle';
  color: string;
  /** Letra junto a la marca («E», «M»). */
  text?: string;
  /** Primer renglón del detalle: «Compra 181,20 · 28/11 11:00». */
  title: string;
  note?: string;
  /** Sólo «Mis operaciones»: de dónde vino. */
  operationId?: string; chat?: string; project?: string;
  /** Sólo «Vigilando»: id de la ficha (regla o `agent:<key>`). */
  vigilId?: string;
}

export const OPERATION_COLOR = '#f5f5f4';
export const SHADOW_COLOR = '#22d3ee';
export const EVENT_COLOR = '#facc15';
export const WATCH_MET_COLOR = '#34d399';
export const WATCH_FAILED_COLOR = '#f87171';
export const WATCH_NEAREST_COLOR = '#f59e0b';

export const fmtAr = (n: number): string => n.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const NY_PARTS = new Intl.DateTimeFormat('es-AR', { timeZone: 'America/New_York', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Segundos Unix de una hora de pared de Nueva York (respeta el horario de verano). */
export function nyToUnix(y: number, m: number, d: number, hh = 12, mm = 0): number {
  const asIfUtc = Date.UTC(y, m - 1, d, hh, mm);
  return Math.floor((asIfUtc - etOffsetMinutes(new Date(asIfUtc)) * 60_000) / 1000);
}

/** Una fecha ISO («2026-11-28») o fecha y hora como instante; la fecha sola cae a mediodía de Nueva York. null si no es una fecha. */
export function atToUnix(at: string): number | null {
  if (DAY.test(at)) { const [y, m, d] = at.split('-').map(Number); return nyToUnix(y, m, d, 12, 0); }
  const t = Date.parse(at);
  return Number.isNaN(t) ? null : Math.floor(t / 1000);
}

/** «28/11 11:00» (hora de Nueva York); la fecha sola, «28/11». */
export function fmtMarkTime(at: string): string {
  const t = atToUnix(at);
  if (t == null) return at;
  const parts = NY_PARTS.formatToParts(new Date(t * 1000));
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? '';
  const day = `${get('day')}/${get('month')}`;
  return DAY.test(at) ? day : `${day} ${get('hour')}:${get('minute')}`;
}

export function operationMarks(ops: Operation[]): ChartMark[] {
  const out: ChartMark[] = [];
  for (const o of ops) {
    const at = atToUnix(o.at);
    if (at == null) continue;
    const buy = o.side === 'buy';
    out.push({ id: `op:${o.id}`, kind: 'operation', at, position: buy ? 'belowBar' : 'aboveBar', shape: buy ? 'arrowUp' : 'arrowDown',
      color: OPERATION_COLOR, title: `${buy ? 'Compra' : 'Venta'} ${fmtAr(o.price)} · ${fmtMarkTime(o.at)}`, note: o.note,
      operationId: o.id, chat: o.chat, project: o.project });
  }
  return out;
}

/** Instancia (id) → nombre de la estrategia, para decir de cuál es cada marca. */
export function shadowMarks(positions: ShadowPosition[], symbol: string, instanceNames: Record<string, string> = {}): ChartMark[] {
  const out: ChartMark[] = [];
  const sym = symbol.trim().toUpperCase();
  for (const p of positions) {
    if ((p.symbol || '').toUpperCase() !== sym) continue;
    const name = instanceNames[p.instanceId] || p.instanceId.slice(0, 8);
    const enter = Date.parse(p.entryAt), entryPrice = p.entryPrice ?? p.entryCredit;
    if (!Number.isNaN(enter)) out.push({ id: `sh:${p.positionId}:in`, kind: 'shadow', at: Math.floor(enter / 1000), position: 'belowBar', shape: 'arrowUp',
      color: SHADOW_COLOR, title: `Entrada ${fmtAr(entryPrice)} · ${name}`, note: p.exitAt ? undefined : 'Abierta' });
    const leave = p.exitAt ? Date.parse(p.exitAt) : NaN, exitPrice = p.exitPrice ?? p.exitDebit;
    if (!Number.isNaN(leave) && exitPrice != null) out.push({ id: `sh:${p.positionId}:out`, kind: 'shadow', at: Math.floor(leave / 1000), position: 'aboveBar', shape: 'arrowDown',
      color: SHADOW_COLOR, title: `Salida ${fmtAr(exitPrice)} · ${name}`, note: p.exitReason ?? undefined });
  }
  return out;
}

const TIME_OF_DAY: Record<string, string> = { BMO: 'antes de la apertura', AMC: 'después del cierre' };

/** Instante de un evento de fecha: los balances con horario conocido, antes de la apertura o después del cierre; el resto, mediodía. */
export function eventUnix(e: ChartEvent): number | null {
  const base = atToUnix(e.date);
  if (base == null || !e.timeOfDay) return base;
  const [y, m, d] = e.date.split('-').map(Number);
  return e.timeOfDay === 'BMO' ? nyToUnix(y, m, d, 9, 0) : e.timeOfDay === 'AMC' ? nyToUnix(y, m, d, 16, 30) : base;
}

export function eventMarks(events: ChartEvent[]): ChartMark[] {
  const out: ChartMark[] = [];
  for (const e of events) {
    if (e.kind === 'macro' && !isHighImpact(e.name, e.impact)) continue;
    const at = eventUnix(e);
    if (at == null) continue;
    const when = [fmtMarkTime(e.date), e.timeOfDay ? TIME_OF_DAY[e.timeOfDay] : undefined].filter(Boolean).join(' · ');
    out.push({ id: `ev:${e.id}`, kind: e.kind === 'earnings' ? 'earnings' : 'macro', at, position: 'aboveBar', shape: 'circle', color: EVENT_COLOR, text: e.kind === 'earnings' ? 'E' : 'M',
      title: e.name, note: when });
  }
  return out;
}

/**
 * La vela donde cae un instante: la última con tiempo <= `at`. Antes de la primera vela, o más allá de la última
 * (+ una vela), no hay dónde dibujarla: null. `times` va ordenado de menor a mayor.
 */
export function snapToCandle(times: number[], at: number, bucketSeconds: number): number | null {
  if (!times.length || at < times[0]) return null;
  if (at >= times[times.length - 1] + bucketSeconds) return null;
  let lo = 0, hi = times.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (times[mid] <= at) lo = mid; else hi = mid - 1; }
  return times[lo];
}

export interface PlacedMark { time: number; mark: ChartMark }

export function snapMarks(marks: ChartMark[], times: number[], bucketSeconds: number): PlacedMark[] {
  const out: PlacedMark[] = [];
  for (const mark of marks) { const time = snapToCandle(times, mark.at, bucketSeconds); if (time != null) out.push({ time, mark }); }
  return out.sort((a, b) => a.time - b.time);
}

/** Las marcas de la vela más cercana (en tiempo) al clic, si está a no más de `tolerance` segundos. */
export function nearestMarks(placed: PlacedMark[], clickTime: number, tolerance: number): ChartMark[] {
  let best: number | null = null;
  for (const p of placed) if (best == null || Math.abs(p.time - clickTime) < Math.abs(best - clickTime)) best = p.time;
  if (best == null || Math.abs(best - clickTime) > tolerance) return [];
  return placed.filter(p => p.time === best).map(p => p.mark);
}

/**
 * Marcas de «Vigilando» (WS-0107 tramo 3): se cumplió (verde), falló (rojo) y lo más cerca (ámbar, una por regla, sólo si no se cumplió).
 * Las pasadas que miraron y no se cumplieron no se dibujan. Agentes: sus corridas con error.
 */
export function watchMarks(vigils: Vigil[]): ChartMark[] {
  const out: ChartMark[] = [];
  for (const v of vigils) {
    if (v.agent) {
      for (const r of v.runs) {
        if (r.status !== 'error') continue;
        const when = r.finished_at ?? r.requested_at ?? r.created_at, at = atToUnix(when);
        if (at == null) continue;
        out.push({ id: `wa:${v.id}:${r.id}`, kind: 'watch', at, position: 'aboveBar', shape: 'circle', color: WATCH_FAILED_COLOR, text: '!',
          title: `Falló · ${v.name}`, note: [fmtMarkTime(when), r.summary || r.reason_code].filter(Boolean).join(' · '), vigilId: v.id });
      }
      continue;
    }
    const w = v.rule;
    if (!w) continue;
    if (w.met_at) {
      const at = atToUnix(w.met_at.at);
      if (at != null) out.push({ id: `wm:${w.id}`, kind: 'watch', at, position: 'belowBar', shape: 'arrowUp', color: WATCH_MET_COLOR,
        title: `Se cumplió · ${v.name}`, note: [w.met_at.value != null ? fmtAr(w.met_at.value) : null, fmtMarkTime(w.met_at.at)].filter(Boolean).join(' · '), vigilId: v.id });
    } else if (w.nearest) {
      const at = atToUnix(w.nearest.at);
      if (at != null) out.push({ id: `wn:${w.id}`, kind: 'watch', at, position: 'aboveBar', shape: 'circle', color: WATCH_NEAREST_COLOR,
        title: `Lo más cerca · ${v.name}`, note: [fmtAr(w.nearest.value), fmtMarkTime(w.nearest.at)].join(' · '), vigilId: v.id });
    }
    const failedAt = w.failures?.last_at ?? (w.last?.outcome === 'failed' ? w.last.at : null);
    const failedAtUnix = failedAt ? atToUnix(failedAt) : null;
    if (failedAt && failedAtUnix != null) out.push({ id: `wf:${w.id}`, kind: 'watch', at: failedAtUnix, position: 'aboveBar', shape: 'circle', color: WATCH_FAILED_COLOR, text: '!',
      title: `Falló · ${v.name}`, note: [fmtMarkTime(failedAt), w.failures?.last_reason ?? w.last?.reason].filter(Boolean).join(' · '), vigilId: v.id });
  }
  return out;
}
