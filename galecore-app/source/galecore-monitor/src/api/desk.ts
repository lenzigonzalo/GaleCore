import apiClient from './client';
import type { ChatOrigin } from './hilo';
import type { SearchTrace } from './explore';
import type { Leg, StructureView, TradeEvent } from './trade';

/** Contratos de `App/Trade/Desk`, `Layers`, `Photos` y `App/Ars`. Todo llega calculado; un null es «no se sabe». */
export interface CapitalMove { id: string; at: string; usd: number; from: string; to: string; reason: string; until: string | null }
export interface Mandate { version: number; savedAt: string | null; startedAt: string | null; name: string; capitalUsd: number; riskPerTradeUsd: number | null; openRiskUsd: number | null; reserveUsd: number; reserveReason: string | null; moves: CapitalMove[]; example: boolean }
export interface CapitalPosition { positionId: string; structure: string; strikes: string; expiration: string; dte: number | null; entryCredit: number; closeDebit: number | null; pnlUsd: number | null; riskAtOpenUsd: number; remainingLossUsd: number | null; valuedAt: string | null; problem: string | null }
export interface BrokerBalances { netLiquidation: number | null; cash: number | null; availableFunds: number | null; initialMargin: number | null; maintenanceMargin: number | null; excessLiquidity: number | null }
export interface Capital {
  mandate: Mandate; account: string; at: string; base: { cashUsd: number | null; optionsUsd: number | null; delta: number | null; openRiskUsd: number | null }; equityUsd: number | null; contributedUsd: number;
  realizedUsd: number | null; openPnlUsd: number | null; riskPct: number | null; freeUsd: number | null; positions: CapitalPosition[]; broker: BrokerBalances | null; problems: string[]; possibleRiskUsd?: number | null; /** Los renglones que suman `freeUsd`. */ freeParts?: { name: string; usd: number }[];
}
export type DecisionKind = 'esperar' | 'descartar' | 'borrador' | 'revisar';
export interface DecisionPlan { goal: string; invalidation: string; exitOn: string; responsible: string }
export interface Alternative { structure: string; expiration: string; quantity: number; legs: { side: string; type: string; strike: number; bid: number | null; ask: number | null; delta: number | null }[]; credit: number | null; maxLossUsd: number | null; costsUsd: number | null; chosen: boolean }
export interface Decision { id: string; thesisId: string; version: number; at: string; dataAt: string | null; session: string | null; account: string; kind: DecisionKind; direction: string; reason: string; reviewIf: string | null; reviewOn: string | null; plan: DecisionPlan | null; alternatives: Alternative[]; spot: number | null; /** De qué chat del Lab salió. */ origin?: ChatOrigin | null }
export interface Continuity { state: 'conciliar' | 'expuesto' | 'borrador' | 'esperando' | 'cambio' | 'cerrada' | 'libre'; title: string | null; detail: string | null; changes: string[]; last: Decision | null; thesisId: string | null }
export interface AllocationItem { name: string; usd: number; invested: boolean }
export interface Allocation { totalUsd: number; items: AllocationItem[]; assignedUsd: number; investedUsd: number; unassignedUsd: number; excessUsd: number; problem: string | null }
export interface DeskInfo { capital: Capital; continuity: Continuity; allocation: Allocation | null; brokenRecords: number; /** Las ideas en curso, una por dirección. */ theses?: Decision[] }
export interface DecisionBody { requestId: string; kind: DecisionKind; direction: string; reason: string; reviewIf?: string; reviewOn?: string; plan?: DecisionPlan; alternatives?: Alternative[]; dataAt?: string | null; newThesis?: boolean; origin?: ChatOrigin | null; /** Qué se buscó y qué quedó afuera. */ search?: SearchTrace | null }

export interface ImpactSide { name: string; quantity: number; cashUsd: number | null; optionsUsd: number | null; sharesUsd: number; billsUsd: number; equityUsd: number | null; delta: number | null; riskUsd: number | null; costsUsd: number; problem: string | null }
export interface Impact {
  keep: ImpactSide; structure: ImpactSide; control: ImpactSide; addedRiskUsd: number; addedRiskPct: number | null; addedDelta: number | null; deltaResidual: number | null; breakevens: number[];
  size: { lossPerContractUsd: number; byRisk: number; binding: string | null; operable: number; operableWhy: string | null; limits: { name: string; maxUsd: number; usedUsd: number; residualUsd: number; contracts: number; origin: string }[]; unverified: string[] };
  scenarios: { label: string; movePct: number; ivPoints: number; keep: number | null; structure: number | null; control: number | null }[]; exitDays: number | null; scenarioProblem: string | null; spot: number; asOf: string | null;
}
export interface MethodParameter { id: string; name: string; value: number; min: number; max: number; unit: string; origin: string; detail: string }
export interface MethodSignal { date: string; close: number; level: number; passes: boolean }
export interface MethodInfo {
  method: { id: string; version: number; savedAt: string | null; name: string; warning: string; question: string; parameters: MethodParameter[]; control: string; evidence: string[] };
  verdict: 'esperar' | 'investigar' | 'considerar'; why: string; now: MethodSignal | null; lastPass: MethodSignal | null; lastFail: MethodSignal | null; calendarDay: boolean;
  candidate: { view: StructureView | null; problem: string | null; targetClose: number | null; stopClose: number | null } | null;
}
export interface DecisionHistory { decisions: Decision[]; outcomes: { decisionId: string; session: string; kind: string; spot: number; after1Pct: number | null; after5Pct: number | null; after20Pct: number | null }[]; summary: { kind: string; sessions: number; cases: number; medianPct: number | null; up: number }[] }

export interface TradeLayer { id: string; name: string; unit: string; points: { t: string; v: number }[]; last: number | null; lastDate: string | null; change5: number | null; percentile: number | null; question: string; source: string; lag: string; problem: string | null }
export interface Layers { at: string; layers: TradeLayer[]; pastEvents: TradeEvent[]; missing: string[]; sessions: number[] }
export interface Photo { id: string; session: string; marketOpen: boolean; from: string | null; to: string | null; contracts: number; expirations: number; bytes: number; quotedPct: number; oiDate: string | null; problem: string | null }

const SLOW = { timeout: 120_000 };
const get = <T>(path: string, params?: object) => apiClient.get<T>('/App/' + path, { params, ...SLOW }).then(r => r.data);
const post = <T>(path: string, body: object) => apiClient.post<T>('/App/' + path, body, SLOW).then(r => r.data);
const put = <T>(path: string, body: object) => apiClient.put<T>('/App/' + path, body, SLOW).then(r => r.data);

/** Identifica un pedido: repetirlo no lo anota dos veces. */
export const requestId = () => window.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
export const deskApi = {
  get: () => get<DeskInfo>('Trade/Desk'),
  mandate: (b: { version: number; capitalUsd: number; riskPerTradeUsd: number | null; openRiskUsd: number | null; reserveUsd: number; reserveReason: string | null }) => put<DeskInfo>('Trade/Desk/Mandate', b),
  move: (b: { id: string; usd: number; from: string; to: string; reason: string; until?: string }) => post<DeskInfo>('Trade/Desk/Mandate/Move', b),
  allocate: (totalUsd: number, items: AllocationItem[]) => put<Allocation>('Trade/Desk/Allocation', { totalUsd, items }),
  impact: (b: { structure: string; expiration: string; legs: Leg[]; quantity: number; exitDays?: number }) => post<Impact>('Trade/Desk/Impact', b),
  decide: (b: DecisionBody) => post<DeskInfo>('Trade/Desk/Decision', b),
  history: (until?: string) => get<DecisionHistory>('Trade/Desk/History', { until }),
  method: () => get<MethodInfo>('Trade/Desk/Method'),
  saveMethod: (version: number, values: Record<string, number>) => put<MethodInfo>('Trade/Desk/Method', { version, values }),
  layers: () => get<Layers>('Trade/Layers'),
  photos: () => get<{ photos: Photo[]; gaps: string[] }>('Trade/Photos'),
};

export interface PesosItem { name: string; ars: number; date?: string | null }
export interface PesosInput { availableArs: number; asOf: string; source: string; commitments: PesosItem[]; reserveArs: number; reserveReason?: string | null; pending: PesosItem[]; nextIncomeOn?: string | null; needBy?: string | null; goal: 'pesos' | 'dolares'; recurringArs?: number | null; extraordinaryArs?: number | null }
export interface PesosResult {
  availableArs: number; committedArs: number; reserveArs: number; surplusArs: number; shortfallArs: number; reserveTouchedOn: string | null; shortOn: string | null; pendingArs: number; laterArs: number;
  days: { date: string; name: string; ars: number; balanceArs: number }[]; notes: string[];
  alternatives: { name: string; freeOn: string | null; days: number | null; ratePct: number | null; rateKind: string; resultArs: number | null; currency: string; risk: string; source: string; asOf: string | null; limit: string | null }[];
}
export interface PesosShare { destination: string; ars: number }
export interface PesosDecision { id: string; at: string; input: PesosInput; result: PesosResult; shares: PesosShare[]; reason: string; reviewOn: string | null; actual: PesosShare[] | null; reviewedAt: string | null; reviewNote: string | null }
export const pesosApi = {
  calculate: (b: PesosInput) => post<PesosResult>('Ars/Calculate', b),
  plans: () => get<PesosDecision[]>('Ars/Plans'),
  save: (b: { requestId: string; input: PesosInput; shares: PesosShare[]; reason: string; reviewOn?: string }) => post<PesosDecision[]>('Ars/Plans', b),
  review: (id: string, actual: PesosShare[], note: string) => post<PesosDecision[]>(`Ars/Plans/${id}/Review`, { actual, note }),
};
