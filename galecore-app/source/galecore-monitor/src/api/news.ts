import api from './client';

/** Noticias con su fuente (WS-0117). Coincidir en la fecha con un movimiento no prueba que lo haya causado. */
export interface NewsItem { id: string; title: string; publisher: string; source: string; kind: string; publishedAt: string; url: string; tickers: string[] }
export interface UserNewsItem extends NewsItem { reason: string; matchedTicker: string | null }
interface SourceStatus { id: string; status: string }
const NAMES: Record<string, string> = { finnhub: 'Finnhub', yahoo: 'Yahoo', sec: 'SEC', fed: 'la Fed' };
/** Las fuentes que no contestaron: sin ellas, una lista vacía no significa que no hubo noticias. */
const missing = (list?: SourceStatus[]) => (list ?? []).filter(s => s.status === 'error' || s.status === 'missing_key').map(s => NAMES[s.id] ?? s.id);
/** Sólo enlaces web: lo que venga con otra forma se muestra sin enlace. */
export const safeUrl = (url: string) => /^https?:\/\//i.test(url ?? '') ? url : null;

/** Titulares que nombran al índice, a la Fed o a un dato macro: van primero, porque «noticias de SPY» trae también empresas sueltas. */
const MARKET = /\bS&P\b|\bSPY\b|wall street|stock (market|futures)|\bstocks\b|\bnasdaq\b|\bdow\b|\bfed(eral reserve)?\b|fomc|powell|inflation|\bcpi\b|\bppi\b|payrolls|jobs report|treasury|yields?\b|\bvix\b|volatility|tariff|recession/i;
export const marketFirst = <T extends { title: string }>(items: T[]): T[] => [...items.filter(n => MARKET.test(n.title)), ...items.filter(n => !MARKET.test(n.title))];

export const NEWS_DAYS = 29;
export async function fetchDayNews(symbol: string, day: string, signal?: AbortSignal): Promise<{ items: NewsItem[]; missing: string[] }> {
  const { data } = await api.get('/Data/News', { params: { tickers: symbol, day, limit: 200 }, timeout: 45_000, signal });
  return { items: marketFirst(data?.data?.items ?? []), missing: missing(data?.data?.sources) };
}
/** `none`: ninguna fuente respondió, así que una lista vacía es un error y no «sin noticias». */
export async function fetchMyNews(limit = 5): Promise<{ items: UserNewsItem[]; missing: string[]; none?: boolean }> {
  const { data } = await api.get('/App/GaleCore/News', { params: { limit }, timeout: 60_000 });
  const failed = missing(data?.sources);
  return { items: data?.items ?? [], missing: failed, none: failed.length > 0 && failed.length === (data?.sources?.length ?? 0) };
}
