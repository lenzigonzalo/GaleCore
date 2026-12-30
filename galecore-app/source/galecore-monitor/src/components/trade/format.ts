const MINUS = '−';
/** Número es-AR con signo menos tipográfico; «—» si falta. */
export function num(v: number | null | undefined, digits = 2, sign = false): string {
  if (v == null || !Number.isFinite(v)) return '—';
  const text = Math.abs(v).toLocaleString('es-AR', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const zero = Number(Math.abs(v).toFixed(digits)) === 0;
  return (v < 0 && !zero ? MINUS : sign && !zero ? '+' : '') + text;
}
export const pct = (v: number | null | undefined, digits = 2, sign = true) => v == null ? '—' : `${num(v, digits, sign)} %`;
export const usd = (v: number | null | undefined, digits = 0, sign = false) => v == null ? '—' : `${num(v, digits, sign)} USD`;
export const compact = (v: number | null | undefined) => v == null ? '—' : v >= 1e6 ? `${num(v / 1e6, 1)} M` : v >= 1e4 ? `${num(v / 1e3, 0)} mil` : num(v, 0);
export const tone = (v: number | null | undefined) => v == null || v === 0 ? '' : v > 0 ? ' pos' : ' neg';

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
/** «2027-01-29» → «29 ene»; una etiqueta que no es fecha («37 d», «−12») queda igual. */
export function day(label: string | null | undefined, year = false): string {
  if (!label) return '—';
  const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(label);
  if (!m) return label.startsWith('-') ? MINUS + label.slice(1) : label;
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}${year ? ` ${m[1]}` : ''}`;
}
/** Qué fecha de salida manda, con las dos a la vista. */
export function exitText(p: { chosen: string | null; ruleDate: string; byTrader: boolean; kind?: string; ruleText?: string }): string {
  const rule = p.ruleText ?? '21 días antes de vencer';
  if (!p.chosen) return `Salida el ${day(p.ruleDate)}, ${rule}.`;
  if (p.chosen === p.ruleDate) return p.kind === 'fecha' ? `Salida el ${day(p.chosen)}, tu fecha.` : `Salida el ${day(p.chosen)}: coincide con tu regla, ${rule}.`;
  return p.byTrader ? `Salida el ${day(p.chosen)}, tu fecha. Al abrir era el ${day(p.ruleDate)}${p.kind === 'fecha' ? '' : `, ${rule}`}.` : `Salida el ${day(p.ruleDate)}, ${rule}. Tu fecha, ${day(p.chosen)}, es posterior y no rige.`;
}
/** Tantos días antes del vencimiento. */
export const ruleDate = (expiration: string, days: number) => new Date(Date.parse(expiration.slice(0, 10)) - days * 86_400_000).toISOString().slice(0, 10);
/** Hora de Argentina de un instante ISO. */
export const clock = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleTimeString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', hour: '2-digit', minute: '2-digit', hour12: false }) : '—';

/** Hora de un precio; si no es de hoy, también el día: «12:30» sola se lee como de hoy. */
export const stamp = (iso: string | null | undefined) => {
  if (!iso) return '—'; const date = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }), on = date(new Date(iso));
  return on === date(new Date()) ? `${clock(iso)} ARG` : `${day(on)}, ${clock(iso)} ARG`;
};

export const STRUCTURES: { value: string; label: string; delta: number }[] = [
  { value: 'iron_condor', label: 'Iron condor', delta: 0.2 }, { value: 'put_credit_spread', label: 'Put spread vendido', delta: 0.2 },
  { value: 'call_credit_spread', label: 'Call spread vendido', delta: 0.2 }, { value: 'call_debit_spread', label: 'Call spread comprado', delta: 0.45 },
  { value: 'put_debit_spread', label: 'Put spread comprado', delta: 0.45 },
];
export const structureName = (v: string) => v === 'custom' ? 'A medida' : STRUCTURES.find(s => s.value === v)?.label ?? v;
export const legText = (l: { side: string; type: string; strike: number }) => `${l.side === 'SELL' ? MINUS : '+'}${num(l.strike, Number.isInteger(l.strike) ? 0 : 1)} ${l.type[0] === 'P' ? 'put' : 'call'}`;
export const EXIT: Record<string, string> = { TAKE_PROFIT: 'Llegó al objetivo', STOP_LOSS: 'Llegó a la pérdida límite', TIME_EXIT: 'Poco plazo restante', MANUAL: 'Cierre manual', EXPIRATION: 'Venció' };
/** Desde cuándo no se sabe del destino. */
export const sinceText = (b?: { lastReadyAt?: string | null }) => !b?.lastReadyAt ? 'No se sabe desde cuándo: GaleCore todavía no lo vio conectado.'
  : `Sin noticias desde ${day(b.lastReadyAt) === day(new Date().toISOString()) ? 'las' : `el ${day(b.lastReadyAt)},`} ${clock(b.lastReadyAt)} ARG.`;
