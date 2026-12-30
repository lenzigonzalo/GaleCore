import type { PricePoint } from '../../api/trade';

/** Lecturas técnicas de las velas diarias que manda la API. Son para mirar el gráfico: ninguna decide ni habilita nada. */
type Series = (number | null)[];
export function rsi(bars: PricePoint[], n = 14): Series {
  let up = 0, down = 0;
  return bars.map((b, i) => {
    if (i === 0) return null;
    const move = b.c - bars[i - 1].c, gain = Math.max(0, move), loss = Math.max(0, -move);
    if (i <= n) { up += gain / n; down += loss / n; return i === n ? 100 - 100 / (1 + up / (down || 1e-9)) : null; }
    up = (up * (n - 1) + gain) / n; down = (down * (n - 1) + loss) / n;
    return 100 - 100 / (1 + up / (down || 1e-9));
  });
}
export function atr(bars: PricePoint[], n = 14): Series {
  let value: number | null = null;
  return bars.map((b, i) => {
    if (i === 0) return null;
    const c = bars[i - 1].c, range = Math.max(b.h - b.l, Math.abs(b.h - c), Math.abs(b.l - c));
    value = value == null ? range : (value * (n - 1) + range) / n;
    return i < n ? null : value;
  });
}
function ema(values: number[], n: number): number[] {
  const k = 2 / (n + 1), out: number[] = [];
  values.forEach((v, i) => out.push(i === 0 ? v : v * k + out[i - 1] * (1 - k)));
  return out;
}
/** MACD menos su señal (12, 26, 9). */
export function macd(bars: PricePoint[]): Series {
  const closes = bars.map(b => b.c), fast = ema(closes, 12), slow = ema(closes, 26), line = fast.map((v, i) => v - slow[i]), signal = ema(line, 9);
  return line.map((v, i) => i < 35 ? null : v - signal[i]);
}
