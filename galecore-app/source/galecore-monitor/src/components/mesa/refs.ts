import { Cartera } from '../../api/hoy';
import { Row, brokerState, weight } from '../hoy/CarteraUnificada';
import { ChatRef, visto } from '../lab/chatRefs';

/**
 * Referencias de la cartera para el chat (chatRefs.ts): lo que se ve en Inicio, con los números de la API tal como se
 * muestran y las consultas de GaleCore que lo amplían. Lo que la API no da no se escribe.
 */
const usd = (n: number) => 'USD ' + n.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dia = (iso?: string | null) => !iso ? '' : /^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}`
  : !Number.isNaN(Date.parse(iso)) ? new Date(iso).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' }) : '';

function estado(cartera: Cartera, id: string): string {
  const b = cartera.brokers?.find(x => x.id === id);
  if (!b) return '';
  const [, txt] = brokerState(b);
  return b.status === 'ok' && b.isClose && (b.reportDate || b.asOf) ? `al cierre del ${dia(b.reportDate || b.asOf)}` : txt;
}

/** Todas las cuentas (sin id) o una cuenta. */
export function refCuenta(cartera: Cartera, id: string | null): ChatRef {
  const fx = cartera.fx?.rate ? ` · ARS al ${cartera.fx.name ?? 'MEP'} ${cartera.fx.rate.toLocaleString('es-AR')}` : '';
  if (!id) {
    const cuentas = (cartera.brokers ?? []).filter(b => b.status !== 'excluded')
      .map(b => `${b.name} ${b.totalUsd != null ? usd(b.totalUsd) : 'sin datos'} (${estado(cartera, b.id)})`).join(', ');
    return { id: 'cartera:todas', kind: 'cartera', label: 'Todas las cuentas', at: visto(),
      summary: `patrimonio ${cartera.totalUsd != null ? usd(cartera.totalUsd) : 'sin dato'}: ${cuentas}${fx}`,
      tools: ['galecore get account.portfolio', 'galecore get account.portfolio_history', 'galecore get account.portfolio_changes'] };
  }
  const b = cartera.brokers?.find(x => x.id === id);
  const pos = (cartera.positions ?? []).filter(p => p.broker === id);
  const caja = (cartera.cash ?? []).filter(c => c.broker === id && Math.abs(c.amountUsd ?? 0) >= 1)
    .map(c => c.currency === 'USD' || c.amount == null ? usd(c.amountUsd ?? 0)
      : `${c.currency} ${c.amount.toLocaleString('es-AR', { maximumFractionDigits: 2 })} (${usd(c.amountUsd ?? 0)})`).join(', ');
  return { id: 'cuenta:' + id, kind: 'cuenta', label: b?.name ?? id, at: visto(),
    summary: `valor ${b?.totalUsd != null ? usd(b.totalUsd) : 'sin dato'} (${estado(cartera, id)}) · ${pos.length} posiciones${caja ? ` · efectivo ${caja}` : ''}${b?.message ? ` · ${b.message}` : ''}`,
    tools: ['galecore get account.portfolio', ...(id === 'tastytrade' ? ['galecore get account.overview', 'galecore get account.spreads'] : [])] };
}

/** Una fila de la cartera (posición o efectivo), con su peso sobre lo que se estaba mirando. */
export function refPosicion(row: Row, cartera: Cartera, total: number, cuenta: string | null): ChatRef {
  const broker = cartera.brokers?.find(b => b.id === row.broker)?.name ?? row.broker;
  const sobre = cuenta ? (cartera.brokers?.find(b => b.id === cuenta)?.name ?? cuenta) : 'todas las cuentas';
  const p = (cartera.positions ?? []).find(x => x.broker === row.broker && x.symbol === row.symbol);
  const parts = [
    row.type,
    row.detail && row.detail !== row.asset ? row.detail : '',
    p ? `cantidad ${p.quantity.toLocaleString('es-AR', { maximumFractionDigits: 4 })}` : '',
    `valor ${usd(row.usd)}${row.currency && row.currency !== 'USD' ? ` (en ${row.currency}, convertido a USD)` : ''}`,
    `${weight(row.usd, total)} de ${sobre}`,
    row.pnl != null ? `resultado no realizado ${row.pnl >= 0 ? '+' : '−'}${usd(Math.abs(row.pnl))}` : '',
    estado(cartera, row.broker),
  ].filter(Boolean).join(' · ');
  if (row.symbol == null) return { id: 'efectivo:' + row.key, kind: 'efectivo', label: `${row.asset} · ${broker}`, summary: parts, at: visto(), tools: ['galecore get account.idle_cash'] };
  return { id: 'posicion:' + row.broker + ':' + row.symbol, kind: 'posición', label: `${row.symbol} · ${broker}`, summary: parts, at: visto(),
    // Un CEDEAR o una acción local cotiza en pesos: la cotización de GaleCore por símbolo es la de EE. UU., no la suya.
    tools: [`galecore get account.exposure --param underlying=${row.symbol}`,
      ...(row.currency === 'USD' ? [`galecore get market_data.quote --symbol ${row.symbol}`, `galecore get market_data.candles --symbol ${row.symbol}`] : [])] };
}
