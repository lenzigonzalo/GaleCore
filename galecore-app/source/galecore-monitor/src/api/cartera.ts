import apiClient from './client';

/**
 * Detalle de la cartera de todos los brokers (WS-0130): lo arma la API (`Account/Overview?broker=` y
 * `Data/Portfolio/Exposure`); el monitor sólo lo muestra y filtra por cuenta.
 */
export type CarteraScope = 'all' | 'tastytrade' | 'ibkr' | 'iol';

export interface CuentaCartera {
  id: string; name: string; status: string; message?: string | null; valueUsd?: number | null;
  isClose: boolean; reportDate?: string | null;
  /** Cierre contra el broker: ok | diff | none. */
  check?: 'ok' | 'diff' | 'none' | null; brokerTotalUsd?: number | null; checkDiffUsd?: number | null;
}
export interface Tenencia {
  broker: string; market: string; kind: string; symbol: string; description?: string | null; quantity?: number | null;
  currency: string; marketValueUsd?: number | null; pnlUsd?: number | null; weightPct?: number | null;
}
export interface EfectivoCartera { broker: string; currency: string; amount?: number | null; amountUsd?: number | null }
export interface CarteraDetalle {
  asOf: string; scope: CarteraScope; netLiq: number; cash: number;
  fxRate?: number | null; fxName?: string | null;
  brokers: CuentaCartera[]; holdings: Tenencia[]; cashLines: EfectivoCartera[];
  /** Spreads de opciones de Tastytrade (van en su filtro, con su detalle). */
  positions: unknown[];
}

export async function fetchCarteraDetalle(scope: CarteraScope): Promise<CarteraDetalle> {
  const { data } = await apiClient.get<CarteraDetalle>('/App/GaleCore/Account/Overview', { params: { broker: scope }, timeout: 45_000 });
  return { ...data, brokers: data?.brokers ?? [], holdings: data?.holdings ?? [], cashLines: data?.cashLines ?? [], positions: data?.positions ?? [] };
}

export interface FilaExposicion { broker: string; symbol: string; type?: string; method: 'value' | 'delta'; exposureUsd: number; delta?: number }
export interface Exposicion {
  portfolioUsd?: number | null; cashUsd: number; cashPct?: number | null;
  underlyings: { underlying: string; exposureUsd: number; pctOfPortfolio?: number | null; rows: FilaExposicion[] }[];
  outsideDelta: { kind: string; valueUsd: number; pctOfPortfolio?: number | null; symbols: string[] }[];
  missing: { broker: string; symbol: string; reason: string }[];
}

export async function fetchExposicion(): Promise<Exposicion> {
  const { data } = await apiClient.get<Exposicion>('/Data/Portfolio/Exposure', { timeout: 45_000 });
  return { ...data, cashUsd: data?.cashUsd ?? 0, underlyings: data?.underlyings ?? [], outsideDelta: data?.outsideDelta ?? [], missing: data?.missing ?? [] };
}
