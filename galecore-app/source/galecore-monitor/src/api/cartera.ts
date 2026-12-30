import apiClient from './client';

/**
 * Detalle de la cartera de todos los brokers (WS-0130): lo arma la API (`Account/Overview?broker=` y
 * `Data/Portfolio/Exposure`); el monitor sólo lo muestra y filtra por cuenta.
 */
export type CarteraScope = 'all' | 'tastytrade' | 'ibkr' | 'iol';

export interface CuentaCartera {
  id: string; name: string; status: string; message?: string | null; valueUsd?: number | null;
  /** Disponible para operar en USD; null si el broker no lo informa (IBKR). */
  availableUsd?: number | null;
  isClose: boolean; reportDate?: string | null;
  /** Cierre contra el broker: ok | diff | none. */
  check?: 'ok' | 'diff' | 'none' | null; brokerTotalUsd?: number | null; checkDiffUsd?: number | null;
}
export interface Tenencia {
  broker: string; market: string; kind: string; symbol: string; description?: string | null; quantity?: number | null;
  currency: string; marketValueUsd?: number | null; pnlUsd?: number | null; weightPct?: number | null;
}
/** Exterior («us»: EE. UU. y CEDEAR) o local («ar»): su valor en USD y la parte que está en pesos, ya en USD. */
export interface AmbitoCartera { id: 'us' | 'ar'; name: string; valueUsd: number; pct?: number | null; pesosUsd: number }
export interface EfectivoCartera { broker: string; currency: string; amount?: number | null; amountUsd?: number | null }
export interface CarteraDetalle {
  asOf: string; scope: CarteraScope; netLiq: number; cash: number; availableUsd?: number | null;
  markets: AmbitoCartera[];
  fxRate?: number | null; fxName?: string | null;
  brokers: CuentaCartera[]; holdings: Tenencia[]; cashLines: EfectivoCartera[];
  /** Spreads de opciones de Tastytrade (van en su filtro, con su detalle). */
  positions: unknown[];
  /** El MEP con que se pasaron los pesos está fuera de lugar, con sus motivos. */
  totalIsDoubtful?: boolean; fxNotes?: string[];
}

export async function fetchCarteraDetalle(scope: CarteraScope): Promise<CarteraDetalle> {
  const { data } = await apiClient.get<CarteraDetalle>('/App/GaleCore/Account/Overview', { params: { broker: scope }, timeout: 45_000 });
  return { ...data, brokers: data?.brokers ?? [], holdings: data?.holdings ?? [], cashLines: data?.cashLines ?? [], positions: data?.positions ?? [], markets: data?.markets ?? [] };
}

export interface FilaExposicion { broker: string; symbol: string; type?: string; method: 'value' | 'delta'; exposureUsd: number; delta?: number }
export interface Exposicion {
  portfolioUsd?: number | null; cashUsd: number; cashPct?: number | null;
  underlyings: { underlying: string; exposureUsd: number; pctOfPortfolio?: number | null; rows: FilaExposicion[] }[];
  outsideDelta: { kind: string; valueUsd: number; pctOfPortfolio?: number | null; symbols: string[] }[];
  missing: { broker: string; symbol: string; reason: string }[];
}

/** Exposición de toda la cartera o, con una cuenta, sólo de esa (en % de su valor). */
export async function fetchExposicion(scope: CarteraScope = 'all'): Promise<Exposicion> {
  const { data } = await apiClient.get<Exposicion>('/Data/Portfolio/Exposure', { params: scope === 'all' ? undefined : { broker: scope }, timeout: 45_000 });
  return { ...data, cashUsd: data?.cashUsd ?? 0, underlyings: data?.underlyings ?? [], outsideDelta: data?.outsideDelta ?? [], missing: data?.missing ?? [] };
}

// ── operaciones y rendimiento (WS-0130 tramo B): `Data/Portfolio/Activity` ─────────────────────────────────────────

export type PeriodoId = 'day' | 'week' | 'month' | 'year';
export interface PuntoValor { date: string; valueUsd: number; flowUsd: number }
export interface Rendimiento {
  id: PeriodoId; label: string; from?: string; to?: string; startUsd?: number; endUsd?: number;
  depositsUsd: number; withdrawalsUsd: number; gainUsd?: number; twrPct?: number; note?: string;
}
/** Rendimiento sin depósitos ni retiros (`returns[]`): lo calcula la API. Un dato que no se sabe no viene. */
export interface RendimientoNeto {
  id: PeriodoId; from?: string; to?: string; status: 'ok' | 'doubtful' | 'unavailable'; reasons: string[];
  validFrom?: string; validTo?: string; gainUsd?: number; twrPct?: number; mwrPct?: number; benchmark?: { symbol: string; twrPct?: number; reason?: string };
}
export interface Operacion {
  broker: string; id: string; orderId?: string; kind: string; at?: string; date: string; symbol?: string; underlying?: string;
  description?: string; side?: 'buy' | 'sell'; quantity?: number; price?: number; amount: number; currency: string; amountUsd?: number; fees?: number;
}
export interface GrupoOperacion { broker: string; id: string; kind: string; at?: string; date: string; underlying?: string; amountUsd?: number; items: Operacion[] }
export interface ActividadCuenta {
  id: string; name: string; status: string; message?: string; series: PuntoValor[]; periods: Rendimiento[];
  check?: { from: string; to: string; brokerTwrPct: number; twrPct: number; ok: boolean }; warnings: string[];
}
export interface Actividad {
  asOf: string; scope: CarteraScope; from: string; to: string; brokers: ActividadCuenta[];
  series: PuntoValor[]; periods: Rendimiento[]; operations: GrupoOperacion[]; warnings: string[]; returns?: RendimientoNeto[];
}

/** Operaciones reales, depósitos/retiros y rendimiento Hoy/Semana/Mes/Año de toda la cartera o de una cuenta. */
export async function fetchActividad(scope: CarteraScope = 'all'): Promise<Actividad> {
  const { data } = await apiClient.get<Actividad>('/Data/Portfolio/Activity', { params: scope === 'all' ? undefined : { broker: scope }, timeout: 90_000 });
  return { ...data, brokers: data?.brokers ?? [], series: data?.series ?? [], periods: data?.periods ?? [], operations: data?.operations ?? [], warnings: data?.warnings ?? [] };
}
