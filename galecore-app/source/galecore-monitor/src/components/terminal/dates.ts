/** Días corridos contados en Nueva York: la misma cuenta que hace la API para los plazos. */
const DAY = 86_400_000;
export const nyDay = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
export const addDays = (date: string, days: number) => new Date(Date.parse(date.slice(0, 10)) + days * DAY).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to.slice(0, 10)) - Date.parse(from.slice(0, 10))) / DAY);
export const daysTo = (date: string) => daysBetween(nyDay(), date);
const weekend = (date: string) => [0, 6].includes(new Date(date + 'T00:00:00Z').getUTCDay());

/**
 * El día de salida más cercano al que se señala, entre mañana y `max`. `sessions` son las ruedas que informa la API;
 * si todavía no llegaron, alcanza con saltear los fines de semana.
 */
export function nearestExit(days: number, max: number, sessions: number[], today = nyDay()): number {
  const all = sessions.filter(d => d >= 1 && d <= max);
  const from = all.length ? all : Array.from({ length: Math.max(0, max) }, (_, i) => i + 1).filter(d => !weekend(addDays(today, d)));
  if (!from.length) return Math.max(1, max);
  return from.reduce((best, d) => Math.abs(d - days) < Math.abs(best - days) ? d : best, from[0]);
}
