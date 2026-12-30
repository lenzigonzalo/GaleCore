import type { TradeState } from '../../api/trade';
import type { StatusTone } from '../common/Status';
import { clock, day } from '../trade/format';

/** Sin una operación de SPY en este rato, el precio ya no es en vivo. El mismo corte de la grilla de cotizaciones. */
export const LIVE_MS = 30_000;
export interface PriceNow { value: number | null; tone: StatusTone; text: string }

/** El precio que se muestra y qué tan nuevo es. En vivo es sólo si está llegando; con el mercado cerrado manda el último cierre. */
export function priceNow(state: TradeState | null, failed: boolean, tick: { price?: number; at?: Date } | null, now: number): PriceNow {
  if (!state) return { value: null, tone: failed ? 'error' : 'off', text: failed ? 'Sin conexión' : 'Leyendo' };
  if (state.marketPhase !== 'abierto') return { value: state.spot, tone: 'off', text: `Cierre del ${day(state.prices[state.prices.length - 1]?.t ?? state.session)}` };
  const at = tick?.price && tick.at ? tick.at.getTime() : 0, health = (name: string) => state.health.find(h => h.name === name), daily = health('Precio diario de SPY');
  if (at && now - at <= LIVE_MS) return { value: tick!.price!, tone: 'ok', text: `En vivo · ${clock(new Date(at).toISOString())} ARG` };
  // Sin operaciones llegando manda lo último que se sabe: la última operación o la última lectura de la API, y la hora es la de ese dato.
  const read = Date.parse(health('Resto del mercado')?.asOf ?? '') || Date.parse(state.generatedAt), own = at > read, tone = failed ? 'error' : 'warning', when = `${clock(new Date(own ? at : read).toISOString())} ARG`;
  // Todavía sin la vela de hoy: lo que hay es el cierre anterior, aunque el mercado esté abierto.
  if (!own && daily && daily.state !== 'ok') return { value: state.spot, tone, text: `${failed ? 'Sin conexión · cierre' : 'Cierre'} del ${day(daily.asOf ?? state.session)}` };
  return { value: own ? tick!.price! : state.spot, tone, text: failed ? `Sin conexión · precio de las ${when}` : `Demorado · ${when}` };
}
