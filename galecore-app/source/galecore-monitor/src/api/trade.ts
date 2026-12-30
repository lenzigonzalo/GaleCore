import apiClient from './client';

/** Contratos de `App/Trade` (WS-0157). Todo llega calculado: acá no se hace ninguna cuenta financiera. */
export interface PricePoint { t: string; o: number; h: number; l: number; c: number; v: number }
export interface Metric { id: string; family: string; name: string; unit: string; value: number | null; change1: number | null; change5: number | null; percentile: number | null; missing: string | null; definition: string; series: (number | null)[] }
export interface Relation { symbol: string; name: string; group: string; unit: string; actual: number | null; expected: number | null; gap: number | null; percentile: number | null; state: string }
export interface MarketRow { symbol: string; name: string; group: string; last: number | null; ret1: number | null; ret5: number | null; ret21: number | null; vsSpy21: number | null; vsSma50: number | null; asOf: string | null; spark: (number | null)[] }
export interface Situation { id: string; family: string; title: string; fact: string; percentile: number | null; new: boolean; sessionsActive: number; readingA: string; readingB: string; watch: string; metrics: string[]; after: { episodes: number; sessions: number; medianPct: number | null; lowPct: number | null; highPct: number | null; upShare: number | null } | null }
export interface Expiry { label: string; dte: number; atmStrike: number | null; atmIv: number | null; straddle: number | null; straddlePct: number | null; putIv25: number | null; callIv25: number | null; putSkew: number | null; callSkew: number | null; putVolume: number | null; callVolume: number | null; putOi: number | null; callOi: number | null }
export interface TradeEvent { name: string; kind: string; date: string | null; time: string | null; days: number; source: string }
export interface Health { name: string; state: 'ok' | 'delayed' | 'stale' | 'missing'; asOf: string | null; note: string | null }
export interface Level { name: string; price: number; distancePct: number; kind: string }
export interface Move { label: string; dte: number; sessions: number; impliedPct: number; insideShare: number | null; medianAbsPct: number | null; independent: number }
export interface TradeState {
  volatility?: { iv30?: { value: number | null; missing: string | null } | null };
  mode: 'live' | 'practice'; session: string | null; generatedAt: string; marketPhase: string; partial: boolean; spot: number;
  prices: PricePoint[]; averages: Record<string, (number | null)[]>; levels: Level[]; metrics: Metric[]; relations: Relation[]; markets: MarketRow[];
  situations: Situation[]; extremeChanges: number; measuredChanges: number; term: Expiry[]; move: Move | null; events: TradeEvent[]; health: Health[]; missing: string[]; /** Qué fechas de datos macro no se pudieron leer. */ datesMissing?: string | null;
}
export interface OptionRow { strike: number; type: 'C' | 'P'; bid: number | null; ask: number | null; iv: number | null; delta: number | null; volume: number | null; openInterest: number | null; /** Con qué nombre se suscribe en vivo. */ streamer?: string | null }
export interface TradeChain { expiry: Expiry; spot: number; asOf: string | null; rows: OptionRow[]; callWall: number | null; putWall: number | null; gammaZero: number | null; notes: string[]; /** Faltan partes que llegan después. */ loading?: boolean }
export interface Leg { side: 'BUY' | 'SELL'; type: 'C' | 'P'; strike: number }
export interface StructureView {
  structure: string; expiration: string; dte: number; legs: { side: string; type: string; strike: number; bid: number | null; ask: number | null; delta: number | null }[];
  credit: number; midCredit: number; maxLoss: number; maxGain: number | null; costs: number; breakevens: number[];
  greeks: { delta: number; gamma: number; thetaPerDay: number; vegaPerVolPoint: number } | null;
  payoff: { price: number; atExpiry: number; today: number | null }[]; problem: string | null; cost?: CostView | null;
}
/** Lo que cuesta entrar y salir con la horquilla de ahora, y si el precio sirve para operar. */
export interface CostView { state: 'vigente' | 'precio_viejo' | 'mercado_cerrado' | 'sin_precio'; operable: boolean; reason: string | null; naturalCredit: number | null; midCredit: number | null; limitCredit: number | null; limitChosen: boolean; /** Si a ese límite se ejecuta ya. */ executableNow?: boolean | null; /** A cuánto se cerraría ahora. */ closeNow?: number | null; /** El stop dispara más lejos que la pérdida máxima: no se puede abrir. Trae los dos importes. */ stopProblem?: string | null; totalUsd: number | null; pctOfPremium: number | null; pctOfTarget: number | null; pctOfStop: number | null; summary: string | null; warnings: string[] }
export interface ComparisonRow { view: StructureView; width: number; riskUsd: number; rewardUsd: number | null; fits: boolean; history: { winShare: number; averageUsd: number; worstTenthUsd: number; windows: number; independent: number } | null }
export interface StructureBody { structure: string; dte: number; delta: number; width: number; legs?: Leg[]; expiration?: string; note?: string; exitDays?: number; entryCredit?: number; /** A qué precio se la quiere abrir, con signo. */ limitCredit?: number }
/** El resultado el día que se planea salir: columnas, movimiento de SPY; filas, cambio de volatilidad en puntos. Es un modelo. */
export interface ExitView { exitDays: number; dte: number; spot: number; moves: number[]; volShifts: number[]; atExit: number[][]; atExpiry: number[]; curve: { price: number; pnl: number }[]; exitSpreadUsd: number; problem: string | null }

export interface PracticePosition { structure: string; legs: Leg[]; credit: number; maxRisk: number; dte: number; pnl: number | null; problem: string | null; status: string; exitReason: string | null; exitDays?: number | null }
export interface Practice {
  id: string; day: number; revealed: boolean; startDate: string | null; date: string | null; atEnd: boolean; position: PracticePosition | null; closed: PracticePosition[];
  steps: { day: number; action: string; note: string | null; spot: number; pnl: number | null; dte?: number | null; exitDays?: number | null }[]; result: number | null;
  /** A cuántos días corridos cae cada rueda que viene. */
  sessions?: number[] | null;
}
export interface PracticeSummary { available: boolean; reason: string | null; days: number; sessions: number; recent: Practice[] }

export interface PaperThesis { author: string; structure: string; summary: string; for: string[]; against: string[]; invalidIf: string; /** Fecha de salida elegida por el trader. */ exitOn?: string | null }
/** Una pata ejecutada. `commission` null: IBKR todavía no la informó. */
export interface PaperFill { execId: string; occ: string; side: string; price: number; quantity: number; executedAt?: string | null; commission?: number | null; currency?: string | null; replacedBy?: string | null }
export interface PaperExecution { ref: string; sentAt: string; limitCredit: number; quoted: { side: string; type: string; strike: number; bid: number | null; ask: number | null }[]; fills: PaperFill[] }
/** `final`: las dos comisiones las informó IBKR; si no, lo que falta es un supuesto. */
export interface PaperCosts { entryUsd: number; entryReal: boolean; exitUsd: number; exitReal: boolean; totalUsd: number; final: boolean; /** IBKR todavía debe una comisión. */ awaiting?: boolean }
/** Manda la primera entre la fecha elegida y la de la regla con que se abrió (`kind`: dias, plazo o fecha). */
export interface PaperExitPlan { chosen: string | null; ruleDate: string; effective: string; byTrader: boolean; kind?: 'dias' | 'plazo' | 'fecha'; ruleText?: string }
/** La salida por tiempo que se elige al abrir, si no es una fecha. Una sola. */
export interface ExitChoice { exitDte?: number; termPct?: number }
export interface ShadowPosition { positionId: string; structure: string; status: string; entryCredit: number; maxRisk: number; entryAt: string; exitAt: string | null; exitReason: string | null; exitDebit: number | null; realizedPnl: number | null; unrealizedPnl: number | null; lastSpreadValue: number | null; currentDte: number | null; entryDte: number; lastValuedAt: string | null; valuationProblems: string[] | null; legs: { side: string; type: string; strike: number; expiration: string | null; entryPrice: number; exitPrice?: number | null }[] }
export interface PaperOrder {
  ref: string; kind: string; sentAt: string; state: string; structure?: StructureView;
  cancelAskedAt?: string | null; reason?: string | null;
}
export interface Settlement {
  state: 'pendiente_de_verificacion' | 'pendiente_de_broker' | 'verificada';
  reason: string; detail: string; since: string; lastCheckAt: string; checks: number;
  seenClose?: number | null; nextCheckAt?: string | null; evidence?: string | null;
}
export type Capability = { can: boolean; why: string | null };
export type PaperRepair =
  | { kind: 'cancel' | 'resolve'; ref: string }
  | { kind: 'outside'; positionId: string; debit?: number }
  | { kind: 'entry'; credit: number }
  | { kind: 'verify'; spyClose: number; source: string; confirm?: boolean }
  | { kind: 'unblock'; seenAt: string; resultMissing?: boolean; pnlUsd?: number; note?: string; confirm?: boolean }
  | { kind: 'price'; positionId: string; debit?: number; pnlUsd?: number; note?: string; confirm?: boolean };
export interface PaperPosition {
  /** Se ejecutó después de darse por terminada; se avisa hasta reconocerlo. */ late?: { seenAt: string; cancelled: boolean; ackAt: string | null } | null;
  alerts?: { id: string; severity: string; text: string }[]; estimatedEntry?: PaperOrder | null;
  resultNote?: string | null; settlement?: Settlement | null;
  entry?: PaperExecution | null; exit?: PaperExecution | null; costs?: PaperCosts; exitPlan?: PaperExitPlan | null; exitDueSince?: string | null; quotedAt?: string | null;
  position: ShadowPosition; thesis: PaperThesis; broker: string; orderRef: string | null; marks: { at: string; pnl: number; spot: number | null }[]; lesson?: string | null }
export interface PaperEvent { actor?: string; at: string; runId: string; step: string; outcome: 'ok' | 'no' | 'stop' | 'error'; title: string; detail: string | null; checks: { name: string; ok: boolean; detail: string }[] | null; positionId: string | null }
export interface PaperTicket { id: string; kind: 'open' | 'close'; createdAt: string; expiresAt: string; structure: StructureView; thesis: PaperThesis; checks: { name: string; ok: boolean; detail: string }[]; broker: string; reason: string | null; allowed: boolean }
export interface Paper {
  /** De quién es el libro. `mine: false`: llega vacío y `text` dice por qué. */ access?: { mine: boolean; state?: 'propia' | 'ajena' | 'sin_definir' | 'sin_sesion'; text: string | null; /** Qué hacer para resolverlo, tal cual. */ step?: string | null };
  results?: {
    realizedUsd: number; realizedCloses: number; complete: boolean; reservedUsd: number;
    reserves: { positionId: string; closedAt: string | null; reservedUsd: number; reason: string; estimated: boolean }[];
    monthRealizedUsd: number; monthReservedUsd: number; monthCountedUsd: number; monthLimitUsd: number;
  };
  account?: { state: string; ok: boolean; at: string; detail: string };
  openState?: { stopReviewRequired?: boolean; riskUsd: number; priceSource: string; valuedAgeSeconds: number | null; valuationStale: boolean; canClose: boolean; closeBlocked: string | null } | null;
  /** `needsWidthOk`: el cierre paga más de lo que la estructura puede valer. `needsStaleOk`: hay patas con precio viejo. Se aceptan aparte; `warning` dice qué. */
  ticketState?: { canConfirm: boolean; blocked: string | null; expired: boolean; warning?: string | null; needsWidthOk?: boolean; needsStaleOk?: boolean; closeResultUsd?: number | null; exitPlan?: PaperExitPlan | null; cost?: CostView | null; /** Entre qué precios se puede poner el límite. */ limitRange?: { min: number; max: number; step: number } | null } | null;
  pendingState?: { limitCredit: number; cancelAt: string | null; text: string } | null;
  /** Lo que podría estar en riesgo por una orden sin resultado. */
  possibleRiskUsd?: number | null;
  entryBlocked?: string | null; readOnly?: string | null; unpricedCloses?: number;
  capabilities?: Record<'value' | 'monitor' | 'open' | 'close' | 'cancel', Capability>;
  process?: { enabled: boolean; lastRunAt: string | null; lastProblem: string | null; nextWakeAt: string | null; recordsBytes: number };
  book: { blocked?: { state: string; detail: string; at: string; order?: PaperOrder | null } | null;
    enabled: boolean; broker: string; lastRunAt: string | null; open: PaperPosition | null; pending: PaperOrder | null; ticket: PaperTicket | null; closed: PaperPosition[]; /** La última orden que no se ejecutó. */ lastUnfilled?: { reason?: string | null; text?: string | null } | null };
  brokers: { link?: string | null; lastTryAt?: string | null; /** La última vez que contestó conectado. */ lastReadyAt?: string | null; id: string; name: string; ready: boolean; detail: string }[]; events: PaperEvent[]; realized: number; phase: string; nextRun: string | null;
  limits: { maxLossUsd: number; maxOpen: number; entriesPerDay: number; monthlyLossUsd: number; exitDte: number; takeProfitPct: number; stopLossPct: number; debitStopPct?: number };
}

const SLOW = { timeout: 120_000 };   // el primer pedido del día arma historia, cadena y griegas
const get = <T>(path: string, params?: object) => apiClient.get<T>('/App/Trade/' + path, { params, ...SLOW }).then(r => r.data);
const post = <T>(path: string, body: object = {}) => apiClient.post<T>('/App/Trade/' + path, body, SLOW).then(r => r.data);

/** De dónde salen la cadena y las cuentas: el mercado de hoy o una práctica. */
export interface TradeSource { chain(expiry?: Expiry | null): Promise<TradeChain>; structure(body: StructureBody): Promise<StructureView>; compare(expiry: Expiry): Promise<ComparisonRow[]>; exit?(body: StructureBody): Promise<ExitView> }
export const liveSource: TradeSource = {
  chain: e => get('Chain', { expiration: e?.label }),
  structure: b => post('Structure', b),
  compare: e => get('Compare', { expiration: e.label }),
  exit: b => post('Exit', b),
};
export const practiceSource = (id: string): TradeSource => ({
  chain: e => get(`Practice/${id}/Chain`, { dte: e?.dte }),
  structure: b => post(`Practice/${id}/Structure`, b),
  compare: e => get(`Practice/${id}/Compare`, { dte: e.dte }),
  exit: b => post(`Practice/${id}/Exit`, b),
});

export const fetchTradeState = () => get<TradeState>('State');
export const practiceApi = {
  summary: () => get<PracticeSummary>('Practice'),
  start: () => post<Practice>('Practice'),
  get: (id: string) => get<Practice>(`Practice/${id}`),
  state: (id: string) => get<TradeState>(`Practice/${id}/State`),
  open: (id: string, b: StructureBody) => post<Practice>(`Practice/${id}/Open`, b),
  pass: (id: string, note: string, dte?: number, exitDays?: number) => post<Practice>(`Practice/${id}/Pass`, { note, dte, exitDays }),
  close: (id: string, note: string) => post<Practice>(`Practice/${id}/Close`, { note }),
  advance: (id: string, days: number) => post<Practice>(`Practice/${id}/Advance?days=${days}`),
  reveal: (id: string) => post<Practice>(`Practice/${id}/Reveal`),
};
/** Lo que se aceptó aparte al confirmar un cierre: sólo lo que estaba a la vista. */
export interface CloseOk { width: boolean; stale: boolean }

export const paperApi = {
  get: () => get<Paper>('Paper'),
  repair: (action: PaperRepair) => {
    if (action.kind === 'price') {
      const { positionId, kind, ...fields } = action;
      return post<Paper>('Paper/Closed/' + encodeURIComponent(positionId) + '/Price', fields);
    }
    if (action.kind === 'cancel' || action.kind === 'resolve')
      return post<Paper>(`Paper/Order/${encodeURIComponent(action.ref)}/${action.kind === 'cancel' ? 'Cancel' : 'Resolve'}`);
    if (action.kind === 'outside')
      return post<Paper>(`Paper/Position/${encodeURIComponent(action.positionId)}/ClosedOutside`, { debit: action.debit });
    const paths = { verify: 'Settlement/Verify', entry: 'EntryPrice', unblock: 'Unblock' };
    const { kind, ...fields } = action;
    return post<Paper>('Paper/' + paths[kind], fields);
  },
  switch: (enabled: boolean, broker?: string) => post<Paper>('Paper/Switch', { enabled, broker }),
  close: (positionId: string) => post<Paper>(`Paper/Position/${encodeURIComponent(positionId)}/Close`),
  prepare: (b: { structure: string; expiration: string; legs: Leg[]; summary?: string; invalidIf?: string; thesisId?: string; exitOn?: string; exit?: ExitChoice; limitCredit?: number }) => post<Paper>('Paper/Ticket', b),
  confirm: (id: string, ok: CloseOk) => post<Paper>(`Paper/Ticket/${id}/Confirm?widthOk=${ok.width}&staleOk=${ok.stale}`),
  /** Otro límite es otra orden preparada: hay que volver a confirmarla. */
  limit: (id: string, limitCredit: number | null) => post<Paper>(`Paper/Ticket/${id}/Limit`, { limitCredit }),
  discard: (id: string) => post<Paper>(`Paper/Ticket/${id}/Discard`),
  /** Adelanta la salida; el servidor no deja correrla. */
  advanceExit: (positionId: string, exitOn: string) => post<Paper>(`Paper/Position/${positionId}/Exit`, { exitOn }),
  lateSeen: (positionId: string) => post<Paper>(`Paper/Position/${positionId}/LateSeen`),
  lesson: (positionId: string, text: string) => post<Paper>('Paper/Lesson', { positionId, text }),
};

/** El motivo legible de una falla, o uno genérico que dice qué hacer. */
export function tradeError(e: any): string {
  const text = e?.response?.data?.error;
  if (typeof text === 'string' && text) return text;
  if (e?.code === 'ECONNABORTED') return 'La fuente tardó más de dos minutos. Se conserva lo último que llegó.';
  return e?.response?.status ? `La API respondió con un error (${e.response.status}).` : 'No hay conexión con la API.';
}
