import api from './client';

/**
 * La agenda económica de GaleCore: una sola lista para el calendario lateral, los gráficos e Inicio, con las mismas
 * fuentes y los mismos nombres que Trade (`TradeMarket.EventsAsync`). El BLS publica por adelantado inflación, precios
 * mayoristas y empleo; FRED sólo informa lo que ya salió, y por eso no alcanza para mirar adelante.
 */
export interface AgendaEvent {
  id: string; name: string;
  /** AAAA-MM-DD, el día de Nueva York. */
  date: string;
  /** HH:mm de Nueva York; null si la fuente no la da. */
  time: string | null; source: string; ref: string; retrievedAt: string;
}
export interface Agenda { events: AgendaEvent[]; errors: string[] }

const BLS: Record<string, { id: number; name: string }> = { cpi: { id: 10, name: 'Inflación (CPI)' }, empsit: { id: 50, name: 'Empleo' }, ppi: { id: 46, name: 'Precios mayoristas (PPI)' } };
const FRED: Record<number, string> = { 10: BLS.cpi.name, 50: BLS.empsit.name, 46: BLS.ppi.name, 53: 'PIB' };
const FRED_DAYS = 180;
const shift = (day: string, n: number) => new Date(Date.parse(day + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);

/** Los eventos entre dos días (inclusive). `today` separa lo ya publicado (FRED) de lo que viene (BLS). */
export async function fetchAgenda(from: string, to: string, today: string, signal?: AbortSignal): Promise<Agenda> {
  const ahead = from > today ? from : today, start = shift(to, -FRED_DAYS) > from ? shift(to, -FRED_DAYS) : from;
  const limit = shift(ahead, FRED_DAYS) < to ? shift(ahead, FRED_DAYS) : to;
  const years = Array.from({ length: Number(to.slice(0, 4)) - Number(from.slice(0, 4)) + 1 }, (_, i) => Number(from.slice(0, 4)) + i).join(',');
  const [fred, bls, fed] = await Promise.allSettled([
    api.get('/Data/Fred/ReleaseDates', { params: { from: start, to, releaseIds: Object.keys(FRED).join(',') }, signal }),
    to >= today ? api.get('/Data/Bls/ReleaseDates', { params: { from: ahead, to: limit }, signal }) : Promise.resolve(null),
    api.get('/Data/Fed/FomcMeetings', { params: { years }, signal }),
  ]);
  const events = new Map<string, AgendaEvent>(), errors: string[] = [];
  const add = (key: string, e: Omit<AgendaEvent, 'id'>) => { if (e.date >= from && e.date <= to) events.set(`${key}:${e.date}`, { id: `${key}:${e.date}`, ...e }); };
  const official = bls.status === 'fulfilled' && Array.isArray(bls.value?.data?.data);
  if (fred.status === 'fulfilled') {
    for (const r of fred.value?.data?.data ?? []) {
      // Desde mañana manda el BLS para lo suyo (lo de hoy puede haber salido ya de su lista): una fecha vieja de FRED no puede duplicar el evento.
      if (!r?.date || !FRED[r.releaseId] || (official && r.date > today && r.releaseId !== 53)) continue;
      add(String(r.releaseId), { name: FRED[r.releaseId], date: r.date, time: r.releaseId === 53 ? null : '08:30', source: 'FRED', ref: 'https://fred.stlouisfed.org/releases/calendar', retrievedAt: fred.value.data.retrievedAt });
    }
  } else errors.push('FRED: no se pudo actualizar el calendario.');
  if (bls.status === 'fulfilled') for (const r of bls.value?.data?.data ?? []) {
    const kind = BLS[r?.release]; if (!kind || !r.date) continue;
    add(String(kind.id), { name: kind.name, date: r.date, time: r.time ?? null, source: 'BLS', ref: 'https://www.bls.gov/schedule/', retrievedAt: bls.value!.data.retrievedAt });
  } else errors.push('BLS: faltan las próximas fechas de inflación y empleo.');
  if (fed.status === 'fulfilled') for (const r of fed.value?.data?.data ?? []) {
    if (r?.end) add('fomc', { name: 'Decisión de la Fed', date: r.end, time: '14:00', source: 'Reserva Federal', ref: fed.value.data.upstreamUrl, retrievedAt: fed.value.data.retrievedAt });
  } else errors.push('Fed: no se pudo actualizar el calendario.');
  return { events: Array.from(events.values()).sort((a, b) => (a.date + (a.time ?? '')).localeCompare(b.date + (b.time ?? ''))), errors };
}
