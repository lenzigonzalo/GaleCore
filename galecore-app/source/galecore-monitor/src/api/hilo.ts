import type { ChatRef } from '../components/lab/chatRefs';

/**
 * El hilo entre secciones: de una cosa (una rueda, una decisión, un símbolo, la cartera) a la pantalla que la tiene, y del
 * chat de vuelta al mismo punto. Cada identificador nombra el objeto; ninguna pantalla guarda una copia del otro lado.
 */

/** El proyecto del Lab de cada tema. Si esa persona no lo tiene, el Lab abre el suyo por defecto. */
export const PROJECT = { spy: 'volatilidad_spy', pesos: 'argentina' } as const;
/** Lo que se opera en Trade. Hoy, sólo SPY. */
export const TRADE_SYMBOL = 'SPY';

/** Desde qué conversación se volvió a la mesa: viaja con la decisión y permite regresar al mismo chat. */
export interface ChatOrigin { project: string; chat: string | null; title: string | null }

export type Target = { to: 'trade'; date?: string } | { to: 'mercado'; symbol: string } | { to: 'cartera' };

export const candleRef = (day: string) => `rueda:${TRADE_SYMBOL}:${day}`;
export const decisionRef = (id: string, session: string | null) => `decision:${id}:${session ?? ''}`;

/** A dónde lleva una referencia del chat; null si no tiene una pantalla propia. */
export function targetOf(id: string): Target | null {
  const [kind, a, b] = id.split(':'), date = /^\d{4}-\d\d-\d\d$/.test(b ?? '') ? b : undefined;
  if (kind === 'rueda' && a === TRADE_SYMBOL && date) return { to: 'trade', date };
  if (kind === 'decision') return { to: 'trade', date };
  if (kind === 'grafico' && a) return a === TRADE_SYMBOL && !b ? { to: 'trade' } : { to: 'mercado', symbol: a };
  if (kind === 'posicion' && /^[A-Z.]{1,6}$/.test(b ?? '')) return { to: 'mercado', symbol: b };
  if (kind === 'cartera') return { to: 'cartera' };
  return null;
}
export interface AskChat { (project: string | null, text: string, refs?: ChatRef[]): void }
