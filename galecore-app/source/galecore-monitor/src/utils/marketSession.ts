import { TickerState } from '../types/market';
import { fmtTime, MARKET_TZ } from './formatters';

/** Horario regular ET; dentro del horario sólo se confirma apertura con señal reciente del proveedor. */
export function regularSessionLabel(now:Date, ticker:TickerState|undefined, connected:boolean):string {
  const day=now.toLocaleDateString('en-US',{timeZone:MARKET_TZ,weekday:'short'});
  const time=fmtTime(now).split(':').map(Number);
  const minutes=time[0]*60+time[1];
  if (day === 'Sat' || day === 'Sun' || minutes < 570 || minutes >= 960) return 'Rueda regular cerrada';
  const statusTime=ticker?.marketStatusReceivedAt;
  const sourceTime=ticker?.marketStatusSourceAt;
  if (!connected || !statusTime || !sourceTime || !Number.isFinite(sourceTime.getTime()) || sourceTime.getTime() > now.getTime() || now.getTime()-sourceTime.getTime() > 60000 || now.getTime()-statusTime.getTime() > 60000) return 'Apertura sin confirmar';
  return ticker?.extendedTradingHours === false ? 'Rueda regular abierta' : ticker?.extendedTradingHours === true ? 'Fuera de rueda regular' : 'Apertura sin confirmar';
}

export interface SessionCountdown { open: boolean; opensAt: Date; closesAt: Date; remainingMs: number; }

const ET_PARTS = new Intl.DateTimeFormat('en-US', { timeZone: MARKET_TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' });

function etParts(d: Date) {
  const o: Record<string, string> = {};
  for (const p of ET_PARTS.formatToParts(d)) o[p.type] = p.value;
  return { y: +o.year, m: +o.month, d: +o.day, h: +o.hour, mi: +o.minute, s: +o.second, wd: o.weekday };
}

/** Instante UTC de una hora de pared ET (hh:mm) en el día ET dado. */
function etWallToDate(y: number, m: number, d: number, hh: number, mm: number): Date {
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const p = etParts(new Date(guess));
  const asIfUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi);
  return new Date(guess - (asIfUtc - guess));
}

const isWeekday = (wd: string) => wd !== 'Sat' && wd !== 'Sun';

/**
 * Sesión regular 09:30–16:00 ET en días hábiles (sin calendario de feriados ni medias ruedas: no está modelado).
 * Devuelve la próxima apertura y el próximo cierre, y cuánto falta para lo que corresponde.
 */
export function regularSessionCountdown(now: Date): SessionCountdown {
  const p = etParts(now);
  const minutes = p.h * 60 + p.mi;
  const open = isWeekday(p.wd) && minutes >= 570 && minutes < 960;
  let day = new Date(Date.UTC(p.y, p.m - 1, p.d));
  // Día de la sesión de referencia: hoy si está abierto o falta abrir; si no, el próximo día hábil.
  if (!open && !(isWeekday(p.wd) && minutes < 570)) day = new Date(day.getTime() + 86400000);
  while (day.getUTCDay() === 0 || day.getUTCDay() === 6) day = new Date(day.getTime() + 86400000);
  const y = day.getUTCFullYear(), m = day.getUTCMonth() + 1, d = day.getUTCDate();
  const opensAt = etWallToDate(y, m, d, 9, 30);
  const closesAt = etWallToDate(y, m, d, 16, 0);
  return { open, opensAt, closesAt, remainingMs: (open ? closesAt : opensAt).getTime() - now.getTime() };
}

/** «3h 12m», «42m» o «2d 3h»: lo que falta para abrir o cerrar. */
export function fmtRemaining(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 60000));
  const d = Math.floor(total / 1440), h = Math.floor((total % 1440) / 60), m = total % 60;
  if (d > 0) return `${d}d ${h}h`;
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`;
}

// ── Ruedas de la bolsa de Nueva York ──

const DAY = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** El n-ésimo día de la semana de un mes (0 = domingo); n negativo cuenta desde el final. */
function nthWeekday(y: number, m: number, wd: number, n: number): number {
  if (n > 0) { const first = Date.UTC(y, m - 1, 1); return first + ((wd - new Date(first).getUTCDay() + 7) % 7 + (n - 1) * 7) * DAY; }
  const last = Date.UTC(y, m, 0); return last - ((new Date(last).getUTCDay() - wd + 7) % 7) * DAY;
}
function easter(y: number): number {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, g = Math.floor((8 * b + 13) / 25), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), n = h + l - 7 * m + 114;
  return Date.UTC(y, Math.floor(n / 31) - 1, n % 31 + 1);
}
/** Feriados regulares de la NYSE (los mismos de `NyseCalendar` en la API); los cierres extraordinarios no se conocen de antemano. */
export function nyseHolidays(y: number): Set<string> {
  // Sábado se corre al viernes y domingo al lunes; Año Nuevo en sábado no se corre.
  const observed = (m: number, d: number) => { const t = Date.UTC(y, m - 1, d), wd = new Date(t).getUTCDay(); return wd === 6 ? (m === 1 ? NaN : t - DAY) : wd === 0 ? t + DAY : t; };
  return new Set([observed(1, 1), nthWeekday(y, 1, 1, 3), nthWeekday(y, 2, 1, 3), easter(y) - 2 * DAY, nthWeekday(y, 5, 1, -1), observed(6, 19), observed(7, 4), nthWeekday(y, 9, 1, 1), nthWeekday(y, 11, 4, 4), observed(12, 25)]
    .filter(Number.isFinite).map(isoDay));
}
export const isSession = (day: string) => { const wd = new Date(day + 'T00:00:00Z').getUTCDay(); return wd !== 0 && wd !== 6 && !nyseHolidays(Number(day.slice(0, 4))).has(day); };

/** Cuándo abrió la última rueda que ya lleva `grace` minutos: lo que se revisa en rueda y no corrió desde entonces, está atrasado. */
export function lastSessionOpen(now: Date, grace = 30): Date {
  const p = etParts(now), started = p.h * 60 + p.mi >= 570 + grace;
  let t = Date.UTC(p.y, p.m - 1, p.d) - (started ? 0 : DAY);
  while (!isSession(isoDay(t))) t -= DAY;
  const d = new Date(t); return etWallToDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 9, 30);
}
/** Lo que se revisa con la bolsa abierta no corrió en la última rueda. */
export const missedLastSession = (at: string | null | undefined, now = new Date()) => !at || !(Date.parse(at) >= lastSessionOpen(now).getTime());
/** «Sin revisar desde el 14/12»: la fecha argentina de la última pasada. */
export const uncheckedSince = (at: string | null | undefined) => at && !Number.isNaN(Date.parse(at))
  ? `Sin revisar desde el ${new Date(at).toLocaleDateString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', day: '2-digit', month: '2-digit' })}` : 'Todavía no revisó';
