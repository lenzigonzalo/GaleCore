import { useGexStore } from './useGexStore';

/**
 * Volver a Mercado desde los Vínculos (WS-0144): al salir hacia un proyecto se recuerda el símbolo de Mercado y, si se
 * vuelve directo desde el Lab, se repone. Hace falta porque el Lab restaura sus pestañas y un gráfico de otro símbolo
 * cambia el símbolo global al montarse. Pasar por otra pantalla o elegir un símbolo a propósito lo descarta.
 */
let pending: string | null = null;

export function rememberMarketSymbol() { pending = useGexStore.getState().selectedSymbol ?? null; }
export function forgetMarketSymbol() { pending = null; }
/** Al entrar a una pantalla: en Mercado repone el símbolo recordado; en el Lab lo conserva; en otra lo descarta. */
export function marketReturnOn(next: string) {
  if (next === 'lab') return;
  const symbol = pending;
  pending = null;
  if (next !== 'gex' || !symbol) return;
  const store = useGexStore.getState();
  if (store.selectedSymbol !== symbol) store.setSelectedSymbol(symbol);
}
