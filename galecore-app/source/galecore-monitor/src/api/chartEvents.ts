import { useEffect, useState } from 'react';
import api from './client';
import { etDateParts } from '../utils/formatters';
import { fetchAgenda } from './agenda';

/**
 * Eventos del gráfico de un símbolo (WS-0107): sus resultados (balances) y el macro de alto impacto. Lo macro sale
 * de la agenda común (`api/agenda`) y los balances, de Tastytrade; no hay campo de impacto en esos datos, así que el alto
 * impacto sale de una lista corta de nombres.
 */
export interface ChartEvent {
  id: string;
  kind: 'earnings' | 'macro';
  name: string;
  /** AAAA-MM-DD. */
  date: string;
  timeOfDay?: 'BMO' | 'AMC' | null;
  /** Si algún día el dato trae impacto, manda sobre la lista de nombres. */
  impact?: string;
}

const HIGH = [/consumer price/i, /\bcpi\b/i, /fomc/i, /federal open market/i, /rate decision|decisi[oó]n de (tasa|la fed)/i,
  /employment situation/i, /non-?farm|payrolls?/i, /\bempleo\b/i];

/** Alto impacto: el campo de impacto si viene; si no, CPI, FOMC / decisión de tasa y empleo (nonfarm payrolls). */
export function isHighImpact(name: string, impact?: string | null): boolean {
  if (impact) return /^(high|alto|3)$/i.test(impact.trim());
  return HIGH.some(r => r.test(name));
}

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Los eventos del símbolo entre `back` días atrás y `ahead` días adelante; lo que una fuente no responde se omite. */
export async function fetchChartEvents(symbol: string, signal?: AbortSignal, back = 365, ahead = 60): Promise<ChartEvent[]> {
  const sym = symbol.trim().toUpperCase();
  const [y, m, d] = etDateParts();
  const today = new Date(y, m - 1, d), from = new Date(today), to = new Date(today);
  from.setDate(from.getDate() - back); to.setDate(to.getDate() + ahead);
  const [agenda, upcoming, history] = await Promise.allSettled([
    fetchAgenda(iso(from), iso(to), iso(today), signal),
    api.get('/Data/Tastytrade/Market-metrics/VolatilityData', { params: { symbols: sym }, signal }),
    api.get('/Data/Tastytrade/Market-metrics/EarningsHistory', { params: { symbol: sym }, signal }),
  ]);
  const out = new Map<string, ChartEvent>();
  const inRange = (date: string) => date >= iso(from) && date <= iso(to);
  // En el gráfico va sólo lo de alto impacto; el resto está en el calendario.
  if (agenda.status === 'fulfilled') for (const e of agenda.value.events) if (isHighImpact(e.name)) out.set(e.id, { id: e.id, kind: 'macro', name: e.name, date: e.date });
  if (history.status === 'fulfilled') for (const item of history.value.data?.items ?? []) {
    const date = item?.occurredDate;
    if (date && inRange(date)) out.set(`earn:${sym}:${date}`, { id: `earn:${sym}:${date}`, kind: 'earnings', name: `${sym} · balance`, date });
  }
  if (upcoming.status === 'fulfilled') for (const item of upcoming.value.data?.items ?? []) {
    const e = item?.earnings, date = e?.expectedReportDate;
    if (item?.symbol?.toUpperCase() === sym && date && inRange(date)) {
      out.set(`earn:${sym}:${date}`, { id: `earn:${sym}:${date}`, kind: 'earnings', name: `${sym} · balance`, date, timeOfDay: e.timeOfDay === 'BMO' || e.timeOfDay === 'AMC' ? e.timeOfDay : null });
    }
  }
  return Array.from(out.values()).sort((a, b) => a.date.localeCompare(b.date));
}

/** Los eventos que importan hoy en adelante (el panel «Próximos eventos»): balances del símbolo y macro de alto impacto. */
export function upcomingEvents(events: ChartEvent[], today: string): ChartEvent[] {
  return events.filter(e => e.date >= today && (e.kind === 'earnings' || isHighImpact(e.name, e.impact)));
}

const CACHE_MS = 10 * 60_000;
const cache = new Map<string, { at: number; events: ChartEvent[] }>();

/** Eventos del símbolo (una vez cada 10 minutos por símbolo); `enabled` evita pedirlos si nadie los mira. */
export function useChartEvents(symbol: string | null | undefined, enabled = true): ChartEvent[] {
  const [events, setEvents] = useState<ChartEvent[]>([]);
  useEffect(() => {
    if (!symbol || !enabled) return;
    const key = symbol.toUpperCase(), hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) { setEvents(hit.events); return; }
    const controller = new AbortController();
    fetchChartEvents(key, controller.signal).then(list => { cache.set(key, { at: Date.now(), events: list }); if (!controller.signal.aborted) setEvents(list); })
      .catch(() => { if (!controller.signal.aborted) setEvents([]); });
    return () => controller.abort();
  }, [symbol, enabled]);
  return events;
}

/** Para los tests. */
export function resetChartEventsCache() { cache.clear(); }
