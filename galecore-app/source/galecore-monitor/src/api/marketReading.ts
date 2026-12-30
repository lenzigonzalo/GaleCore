/** Contrato de `GET /App/Trade/Reading`: la lectura macro básica de SPY. Todo llega calculado y redactado; un null es «no se sabe». */
export interface ReadingLeg { id: string; name: string; origin: string; move: number | null; unit: string; usual: number | null; strong: number | null; rank: number | null; state: 'fuerte' | 'cuenta' | 'comun' | 'viejo' | 'sin_dato'; asOf: string | null; source: string }
export interface ReadingFact { text: string; origin: string }
export interface ReadingExplanation { id: string; title: string; status: 'se_sostiene' | 'en_duda' | 'no_arranca' | 'sin_dato'; side: number; why: string; for: ReadingFact[]; against: ReadingFact[]; sameOrigin: string[]; missing: string[] }
export interface ReadingWindow { sessions: number; from: string | null; to: string | null; spy: ReadingLeg; legs: ReadingLeg[]; explanations: ReadingExplanation[] }
export interface MarketReadingData {
  generatedAt: string; dataAt: string; session: string | null; exitOn: string | null; quality: 'completa' | 'parcial' | 'con_reservas' | 'sin_datos';
  headline: string; detail: string; leading: string | null; leadingSessions: number | null; week: ReadingWindow | null; last: ReadingWindow | null;
  decider: { text: string; symbol: string | null; last: number | null; above: number | null; below: number | null; level: string | null } | null;
  event: { name: string; date: string; time: string | null; source: string; beforeExit: boolean | null; tests: string } | null;
  chain: { topic: string; text: string }[]; assumptions: string[]; missing: string[]; datesMissing?: string | null;
}
