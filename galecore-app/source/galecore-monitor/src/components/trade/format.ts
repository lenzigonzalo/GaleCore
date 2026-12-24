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
/** Hora de Argentina de un instante ISO. */
export const clock = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleTimeString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', hour: '2-digit', minute: '2-digit', hour12: false }) : '—';

export const STRUCTURES: { value: string; label: string; delta: number }[] = [
  { value: 'iron_condor', label: 'Iron condor', delta: 0.2 }, { value: 'put_credit_spread', label: 'Put spread vendido', delta: 0.2 },
  { value: 'call_credit_spread', label: 'Call spread vendido', delta: 0.2 }, { value: 'call_debit_spread', label: 'Call spread comprado', delta: 0.45 },
  { value: 'put_debit_spread', label: 'Put spread comprado', delta: 0.45 },
];
export const structureName = (v: string) => v === 'custom' ? 'A medida' : STRUCTURES.find(s => s.value === v)?.label ?? v;
export const legText = (l: { side: string; type: string; strike: number }) => `${l.side === 'SELL' ? MINUS : '+'}${num(l.strike, Number.isInteger(l.strike) ? 0 : 1)} ${l.type[0] === 'P' ? 'put' : 'call'}`;
export const EXIT: Record<string, string> = { TAKE_PROFIT: 'Llegó al objetivo', STOP_LOSS: 'Llegó a la pérdida límite', TIME_EXIT: 'Poco plazo restante', MANUAL: 'Cierre manual', EXPIRATION: 'Venció' };
