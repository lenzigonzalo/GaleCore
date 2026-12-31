import type { MarketReadingData } from './marketReading';
import apiClient from './client';
import type { TradeEvent } from './trade';

/** Contratos de `App/Trade/Radar`, `Search`, `Scenarios`, `Stress` y `Position/Review`. Todo llega calculado, neto y en USD; un null es «no se sabe». */
export type Intent = 'alcista' | 'bajista' | 'rango' | 'movimiento' | 'volatilidad_sube' | 'volatilidad_baja' | 'valor_relativo' | 'cobertura' | '';
/** Una pata con todo lo que hace falta: `type` es PUT, CALL o STOCK. */
export interface FullLeg { side: string; quantity: number; multiplier: number; type: string; strike: number; expiration: string; name?: string }
/** Cómo se piensa salir, en % de lo cobrado o pagado. */
export interface Gestion { targetPct?: number; stopPct?: number; exitDte?: number }
export interface SearchRequest { underlying?: string; intent: Intent; exitOn?: string | null; gestion?: Gestion | null; movePct?: number | null; maxLossUsd?: number | null; minPopPct?: number | null; maxContracts?: number; expirations?: string[] | null; avoidEvents?: boolean; legs?: FullLeg[] | null }
export interface CaseUsd { id: string; netUsd: number }
export interface Rule { grossUsd: number; netUsd: number; rule: string }
type DatedEvent = Omit<TradeEvent, 'days'> & { note?: string | null };
export interface EventSplit { passed: DatedEvent[]; crossed: DatedEvent[]; afterExit: DatedEvent[]; missing: string[] }
export interface Variant { kind: string; text: string; legs: FullLeg[]; cashChangeUsd: number | null; riskChangeUsd: number | null; costChangeUsd: number | null; fits: boolean | null; limit: string | null; missing: string | null }
export interface SearchAlternative {
  netEntryUsd?: number | null; estimatedMarginUsd?: number | null; popPct?: number | null; profitBands?: { lower: number | null; upper: number | null }[];
  id: string; structure: string; stands: string[]; best?: string | null; contracts: number; legs: FullLeg[]; cashUsd: number; maxGainUsd: number | null; breakevens: number[]; roundTripUsd: number; roundTripPctOfTarget: number | null; target: Rule | null; stop: Rule | null;
  risk: { maxLossUsd: number | null; maxLossMissing: string | null; buyingPower: { kind: string; usd: number | null; note: string }; notionalUsd: number; stress: { netUsd: number; wideNetUsd: number; movePct: number; volPoints: number } | null };
  size: { lossPerContractUsd: number | null; byRisk: number; binding: string | null; operable: number; operableWhy: string[]; unverified: string[] };
  dates: { planned: string | null; plannedReason?: string | null }; events: EventSplit; cases: CaseUsd[]; timeExitUnchangedUsd: number | null; variants: Variant[]; quality: string;
}
export interface SearchTrace { id: string; intent: string; exitOn: string | null; dataAt: string | null; quality: string; expirations: string[]; looked: number; discards: Record<string, number>; shown: string[] }
export interface PassRow { kind: string; text: string; resultUsd: number; reviewIf: string | null; reviewOn: string | null }
export interface SearchView {
  id: string; request: SearchRequest; quality: 'completa' | 'parcial' | 'con_reservas' | 'sin_datos'; dataAt: string | null; spot: number | null; summary: string; compareOn: string | null; cases: { id: string; text: string; movePct: number; volPoints: number }[]; looked: number;
  discards: { reason: string; text: string; count: number; example: string | null }[]; alternatives: SearchAlternative[]; proposal: { seen: SearchAlternative | null; missing: string | null; exceeds: string | null; smaller: SearchAlternative | null } | null;
  wait: PassRow | null; pass: PassRow | null; assumptions: string[]; missing: string[]; trace: SearchTrace;
}
export interface Finding { id: string; title: string; changed: string; baseline: { text: string; since: string | null } | null; confirms: { text: string }[]; contradicts: { text: string; origin: string }[]; validWhy: string | null; study?: string | null; lead: { question: string; search: SearchRequest } | null }
export interface RadarView { dataAt: string | null; session: string | null; quality: string; summary: string; today: { text: string } | null; findings: Finding[]; missing: string[] }

export interface ScenarioInput { id: string; name: string; legs: FullLeg[]; gestion?: Gestion; exitOn?: string; entryCashUsd?: number }
export interface Bound { limit: string; totalUsd: number | null; fromNowUsd: number | null; note: string | null }
export interface Hold { closeNowNetUsd: number | null; nextDecision: string | null; nextMovePct: number | null; nextGainUsd: number | null; nextLossUsd: number | null; maxGain: Bound | null; maxLoss: Bound | null; crossed: DatedEvent[]; reads: string; missing: string[] }
export interface PathExit { kind: 'objetivo' | 'stop' | 'fecha'; date: string; netUsd: number | null; order: string }
export interface PathResult { caseId: string; exit: PathExit | null; heldNetUsd: number | null; worstCloseUsd: number | null; points: { date: string; role: string; spot: number; netUsd: number | null; lowUsd: number | null; highUsd: number | null; state: string; events: string[] }[]; reads: string }
export interface Story { id: string; name: string; why: string; basis: { text: string }; path: { date: string; spot: number; events: string[] }[]; results: PathResult[] }
export interface Scenarios { quality: string; at: string | null; spot: number | null; cases: { id: string; name: string; legs: FullLeg[]; open?: boolean; /** False: Paper no la dejaría enviar, con sus motivos. */ operable?: boolean; operableWhy?: string[]; closeNowNetUsd: number | null; events: EventSplit; dates: { planned: string | null }; target: Rule | null; stop: Rule | null; hold: Hold | null; missing: string[]; belief?: { reads: string } | null }[]; stories: Story[]; assumptions: string[]; missing: string[] }
export interface Stress {
  quality: string; at: string | null; included: { id: string; new: boolean; maxLoss: Bound | null; buyingPowerUsd: number | null; notionalUsd: number | null; stressLossUsd: number | null }[]; shocks: { id: string; text: string; movePct: number; volPoints: number }[];
  rows: { shockId: string; openUsd: number | null; newUsd: number | null; totalUsd: number | null; parts: { positionId: string; netUsd: number | null }[] }[]; openMaxLossUsd: number | null; totalMaxLossUsd: number | null; repeated: { kind: string; what: string; positions: string[] }[]; reads: string; missing?: string[];
}
export interface Attribution { netUsd: number | null; grossUsd: number | null; feesUsd: number | null; parts: { id: string; name: string; usd: number | null; lowUsd: number | null; highUsd: number | null; reads: string }[]; residualUsd: number | null; unattributedUsd: number | null; cannotConclude: string[] }
export interface Closing { plan: { id: string; name: string; planned: string; actual: string; state: string }[]; process: string; result: string; netUsd: number | null; reads: string; attribution: Attribution | null; missing: string[];
  /** Lo que preveía la regla contra lo que quedó, los dos netos. */ gap?: { rule: string; expectedUsd: number | null; finalUsd: number | null; differenceUsd: number | null; missing: string | null } | null;
  /** Del aviso a la ejecución, lo que quedó guardado. */ sequence?: { at: string; name: string; netUsd: number | null }[]; sequenceMissing?: string[] }

const SLOW = { timeout: 120_000 };
const get = <T>(path: string, params?: object) => apiClient.get<T>('/App/Trade/' + path, { params, ...SLOW }).then(r => r.data);
const post = <T>(path: string, body: object) => apiClient.post<T>('/App/Trade/' + path, body, SLOW).then(r => r.data);
export const exploreApi = {
  radar: () => get<RadarView>('Radar'),
  reading: () => get<MarketReadingData>('Reading'),
  search: (b: SearchRequest) => post<SearchView>('Search', b),
  scenarios: (b: { structures: ScenarioInput[]; includeOpen?: boolean }) => post<{ scenarios: Scenarios }>('Scenarios', b).then(r => r.scenarios),
  stress: (structures: ScenarioInput[] = []) => post<{ stress: Stress }>('Stress', { structures }).then(r => r.stress),
  closing: (id: string) => get<{ closing: Closing | null }>('Position/Review', { id }).then(r => r.closing),
};
