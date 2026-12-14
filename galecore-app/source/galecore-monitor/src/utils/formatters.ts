import { PositionResponse, GroupedPosition } from '../types/api';

export function fmtPrice(n: number | null | undefined, decimals = 2): string {
  if (n == null) return '—';
  return n.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function fmtCurrency(n: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(n);
}

export function fmtPct(n: number, decimals = 2): string {
  const sign = n >= 0 ? '+' : '';
  return `${sign}${n.toFixed(decimals)}%`;
}

/** Fecha de expiración corta: "2026-07-17" → "17 Jul '26". */
export function fmtExpiry(dateStr: string | null | undefined): string {
  if (!dateStr) return '—';
  const d = new Date(dateStr + 'T00:00:00');
  if (isNaN(d.getTime())) return dateStr;
  const day = d.getDate();
  const month = d.toLocaleString('en-US', { month: 'short' });
  const yy = String(d.getFullYear()).slice(2);
  return `${day} ${month} '${yy}`;
}

/** OI compacto: 12340 → "12.3k", 1500000 → "1.5M". */
export function fmtOI(n: number | null | undefined): string {
  if (n == null) return '—';
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (Math.abs(n) >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return `${n}`;
}

/**
 * GEX en la escala que le corresponde a su magnitud. Recibe SIEMPRE billones, que es la unidad en
 * la que lo devuelve la API (`metric: "billions_usd"`).
 *
 * BAJA A MILLONES por debajo de 1B, y esa mitad no es simetría estética: sin ella, todo símbolo
 * chico rendereaba `$0B`. Visto en SKM el 2026-08-18 — el GEX global, las dos filas de la Options
 * Chain y el Net GEX del Expiry Engine decían los cuatro `$0B`, mientras el mismo barrido reportaba
 * Call Wall 45, Put Wall 30 y un skew de 0.86 que solo puede salir de un callGEX real. El número no
 * era cero: era menos de medio billón redondeado a cero decimales. Y en la Options Chain eso anula
 * la razón de ser de la lista, que es comparar vencimientos entre sí.
 *
 * Lo que no llega ni al millón sale como `≈$0`, con el signo adentro del "casi": a esa magnitud el
 * signo no informa nada y `-<$1M` se lee peor que el problema que resuelve. Sigue sin decir `$0`,
 * que es lo que importa — el cero exacto es el único que se muestra como cero.
 */
export function fmtGex(billions: number): string {
  if (billions === 0) return '$0';
  if (Math.abs(billions) >= 1000) return `$${(billions / 1000).toFixed(1)}T`;
  if (Math.abs(billions) >= 1) return `$${billions.toFixed(0)}B`;

  const millions = billions * 1000;
  if (Math.abs(millions) < 1) return '≈$0';
  return `$${millions.toFixed(0)}M`;
}

/**
 * Zona del mercado. TODO lo que el tablero muestra como hora va en ET.
 *
 * Hasta 2026-08-10 `fmtTime` no pasaba `timeZone`, así que renderizaba en el huso del navegador
 * mientras la StatusBar le pegaba la etiqueta "ET" encima: desde Buenos Aires mostraba 10:45 y
 * decía ET cuando en ET eran las 09:45. Y como los timestamps de las cards salen del mismo helper,
 * quedaban coherentes entre sí pero desfasados una hora respecto de lo que el encabezado declaraba.
 */
export const MARKET_TZ = 'America/New_York';

export function fmtTime(date: Date): string {
  return date.toLocaleTimeString('en-US', {
    timeZone: MARKET_TZ,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

/** Fecha de hoy EN ET como [año, mes 1-12, día]. Usar el día local o el UTC da el día equivocado
 *  cerca de la medianoche: desde Buenos Aires (UTC-3), a las 22:00 el día UTC ya avanzó pero en ET
 *  todavía es el día anterior. */
export function etDateParts(at: Date = new Date()): [number, number, number] {
  const p: Record<string, string> = {};
  for (const x of new Intl.DateTimeFormat('en-US', {
    timeZone: MARKET_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(at)) p[x.type] = x.value;
  return [+p.year, +p.month, +p.day];
}

/**
 * Minutos que la hora de pared de ET adelanta sobre UTC en ese instante: -240 en EDT, -300 en EST.
 *
 * Sale de Intl a propósito, que aplica las reglas reales de DST (2º domingo de marzo, 1er domingo
 * de noviembre). La regla por mes que había antes — "marzo a noviembre = -4" — se equivoca la
 * primera semana de marzo y casi todo noviembre: ~5 semanas al año con una hora de error.
 */
export function etOffsetMinutes(at: Date): number {
  const p: Record<string, string> = {};
  for (const x of new Intl.DateTimeFormat('en-US', {
    timeZone: MARKET_TZ, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(at)) p[x.type] = x.value;

  const wallAsUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  // Se truncan los ms del instante: wallAsUtc no los tiene y sin truncar el cociente no da entero.
  return (wallAsUtc - Math.floor(at.getTime() / 1000) * 1000) / 60_000;
}

export function isStale(date: Date | null, thresholdMs = 60000): boolean {
  if (!date) return true;
  return Date.now() - date.getTime() > thresholdMs;
}

export function calcChange(price: number, open: number): { abs: number; pct: number } {
  if (!open) return { abs: 0, pct: 0 };
  const abs = price - open;
  const pct = (abs / open) * 100;
  return { abs, pct };
}

export function calcDte(expiration: string): number {
  const exp = new Date(expiration + 'T00:00:00');
  const now = new Date();
  const diff = exp.getTime() - now.getTime();
  return Math.max(0, Math.ceil(diff / (1000 * 60 * 60 * 24)));
}

/**
 * Tinte translúcido válido para CUALQUIER color CSS, incluidas las `var(--x)`.
 * Concatenar alpha-hex a una var (`var(--green)1e`) produce un color inválido que el
 * navegador ignora (queda transparente); `color-mix` sí resuelve la var y aplica la opacidad.
 * @param color  color base (var(--x), #hex, rgb(), …)
 * @param pct    opacidad 0–100
 */
export function tint(color: string, pct: number): string {
  return `color-mix(in srgb, ${color} ${pct}%, transparent)`;
}

export function fmtPnl(n: number): string {
  const sign = n >= 0 ? '+' : '';
  return `${sign}${new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n)}`;
}

export function groupPositions(positions: PositionResponse[]): GroupedPosition[] {
  const map = new Map<string, PositionResponse[]>();
  for (const p of positions) {
    const key = p.underlyingSymbol || p.symbol;
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(p);
  }

  return Array.from(map.entries()).map(([sym, legs]) => {
    const unrealizedPnl = legs.reduce((sum, leg) => {
      const mult = leg.multiplier ?? 1;
      // Short: profit when price falls; Long: profit when price rises
      const sign = leg.quantityDirection === 'Short' ? -1 : 1;
      return sum + sign * (leg.closePrice - leg.averageOpenPrice) * leg.quantity * mult;
    }, 0);

    const realizedToday = legs.reduce((sum, leg) => {
      const sign = leg.realizedTodayEffect === 'Debit' ? -1 : 1;
      return sum + (leg.realizedToday ?? 0) * sign;
    }, 0);

    const hasOptions = legs.some(l => l.instrumentType !== 'Equity');
    const hasEquity  = legs.some(l => l.instrumentType === 'Equity');
    const typeLabel  = hasOptions && hasEquity ? 'Eq+Opt' : hasOptions ? 'Opt' : 'Eq';

    return { underlyingSymbol: sym, legs, legCount: legs.length, unrealizedPnl, realizedToday, typeLabel };
  });
}

// ── Tableros como receta (WS-0107, D-0018): formato de los valores de una pieza ──
const MINUS = '−';

/** Número en es-AR a mano (miles con punto, coma decimal), igual en cualquier entorno; sin signo. */
function esNum(abs: number, decimals: number): string {
  const [int, dec] = abs.toFixed(decimals).split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return dec ? `${grouped},${dec}` : grouped;
}
const signOf = (n: number, plus: boolean) => n < 0 ? MINUS : plus && n > 0 ? '+' : '';

/**
 * Valor de una pieza de tablero según la receta: `format` (price, int, pct, date, compact, change; level cuando la unidad la trae
 * la fila) y `unit` (usd, musd, busd, pct, pts, %, pb). Sin `format`, la unidad decide: pct → porcentaje, plata → compacto,
 * % y pb → nivel con su sufijo, el resto → número de 2 decimales.
 */
export function fmtBoardValue(value: unknown, unit?: string | null, format?: string | null): string {
  if (value === null || value === undefined || value === '') return '—';
  if (format === 'date') {
    const d = typeof value === 'number' ? new Date(value > 1e10 ? value : value * 1000) : new Date(String(value).length <= 10 ? String(value) + 'T00:00:00' : String(value));
    if (Number.isNaN(d.getTime())) return String(value);
    return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
  }
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) {
    const d = new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(value) ? value : value + 'Z');   // sin zona viene en UTC
    if (!Number.isNaN(d.getTime())) {
      const p = (x: number) => String(x).padStart(2, '0');
      return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`;
    }
  }
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(n)) return typeof value === 'string' ? value : '—';
  const money = unit === 'usd' || unit === 'musd' || unit === 'busd';
  const abs = Math.abs(n);
  // §9: «change» = cambio con signo en la unidad del campo (% en precios, pb en tasas, puntos en volatilidad), como Macro.
  if (format === 'change' && !money && unit !== 'pct') {
    const body = unit === 'pb' ? esNum(Math.round(abs), 0) : esNum(abs, 2);
    return `${n > 0 ? '+' : n < 0 ? MINUS : ''}${body}${unit === '%' ? ' %' : unit === 'pb' ? ' pb' : ''}`;
  }
  // «level» (unidad que trae la fila) y las unidades «%» y «pb»: el nivel con los decimales que pide su magnitud.
  if (format === 'level' || (!format && (unit === '%' || unit === 'pb'))) {
    if (unit === 'rel') return '';   // un cociente se lee por su cambio, no por su nivel
    const text = unit === 'pb' ? esNum(Math.round(abs), 0) : abs >= 1000 ? esNum(abs, 1).replace(/,0$/, '') : abs >= 10 || unit === '%' ? esNum(abs, 2) : abs >= 1 ? esNum(abs, 4) : esNum(abs, 6);
    return `${n < 0 ? MINUS : ''}${text}${unit === '%' ? ' %' : unit === 'pb' ? ' pb' : ''}`;
  }
  const kind = format === 'change' ? (unit === 'pct' ? 'pct' : 'compact') : format || (unit === 'pct' ? 'pct' : money ? 'compact' : 'price');
  if (kind === 'int') return signOf(n, false) + esNum(Math.round(abs), 0);
  if (kind === 'pct') return `${signOf(n, true)}${esNum(abs, 2)} %`;
  if (kind === 'compact') {
    if (unit === 'usd' || unit === 'musd' || unit === 'busd') {
      const millions = unit === 'musd' ? abs : unit === 'busd' ? abs * 1000 : abs / 1e6;
      const body = millions >= 1000 ? `${esNum(millions / 1000, 1)} mil M` : `${esNum(millions, 0)} M`;
      return `${signOf(n, true)}${body}`;
    }
    const body = abs >= 1e6 ? `${esNum(abs / 1e6, 1)} M` : abs >= 1000 ? `${esNum(abs / 1000, 1)} mil` : esNum(abs, abs < 100 && !Number.isInteger(abs) ? 1 : 0);
    return signOf(n, false) + body;
  }
  return signOf(n, false) + esNum(abs, 2);   // price, pts
}

/** Una pieza pinta verde/rojo sólo los valores de plata y de porcentaje. */
export function boardTone(value: unknown, unit?: string | null, format?: string | null): 'up' | 'down' | undefined {
  const signed = unit === 'usd' || unit === 'musd' || unit === 'busd' || unit === 'pct' || format === 'pct' || format === 'change';
  const n = typeof value === 'number' ? value : NaN;
  return signed && Number.isFinite(n) && n !== 0 ? (n > 0 ? 'up' : 'down') : undefined;
}

// ── Formatos de la guía §7.2 (es-AR, WS-0126). Las vistas migran a éstos por tandas. ──────────────────────────────
// Usan `esNum` y `signOf` de arriba: es-AR igual en cualquier entorno y el menos tipográfico (U+2212).
const esAR = (n: number, decimals: number) => esNum(Math.abs(n), decimals);

/** Monto con moneda explícita: `128.460,25 USD`, `−668,00 USD`; `signed` agrega «+» a los positivos. Faltante: «—». */
export function fmtAmount(n: number | null | undefined, currency = 'USD', opts: { decimals?: number; signed?: boolean } = {}): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return `${signOf(n, !!opts.signed)}${esAR(n, opts.decimals ?? 2)} ${currency}`;
}

/** Variación porcentual con signo: `+0,68 %`, `−2,41 %`, `0,00 %`. */
export function fmtChangePct(n: number | null | undefined, decimals = 2): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return `${signOf(n, true)}${esAR(n, decimals)} %`;
}

/** Puntos porcentuales con signo: `−0,8 pp`. */
export function fmtPp(n: number | null | undefined, decimals = 1): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return `${signOf(n, true)}${esAR(n, decimals)} pp`;
}

/** Cotización sin moneda (el instrumento ya la dice): `723,58`; `signed` para una variación: `+2,35`. Faltante: «—». */
export function fmtQuote(n: number | null | undefined, decimals = 2, signed = false): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return `${signOf(n, signed)}${esAR(n, decimals)}`;
}

/** Peso sobre un total, sin signo salvo el negativo: `38,4 %`, `−0,5 %`; `<0,1 %` cuando redondear escondería algo chico. */
export function fmtShare(n: number | null | undefined, decimals = 1): string {
  if (n == null || !Number.isFinite(n)) return '—';
  if (n !== 0 && Math.abs(n) < 10 ** -decimals) return `${n < 0 ? '−' : ''}<${esAR(10 ** -decimals, decimals)} %`;
  return `${signOf(n, false)}${esAR(n, decimals)} %`;
}
