import type { Layers } from '../../api/desk';
import type { Expiry, OptionRow, TradeChain, TradeEvent, TradeState } from '../../api/trade';
import { day, num } from '../trade/format';
import { atr, macd, rsi } from './indicators';

/** Una capa que se puede poner sobre el gráfico. `where`: sobre el precio, a la derecha por strike o en un panel debajo. */
export interface LayerDef {
  id: string; name: string; group: 'Sobre el precio' | 'Por strike' | 'Momento' | 'Volatilidad' | 'Alrededor'; where: 'precio' | 'strike' | 'debajo';
  /** Token de color. */ color: string; /** Lo que se lee en la franja. */ value: string; /** Por qué no se puede ver. */ missing: string | null;
  /** Para los paneles: un valor por vela. */ series?: (number | null)[]; digits?: number; /** Qué es y de dónde sale. */ about?: string;
}

const METRICS: Record<string, [name: string, group: LayerDef['group'], color: string]> = {
  'precio.volumen': ['Volumen / promedio 20', 'Momento', '--info'],
  'vol.vix': ['VIX', 'Volatilidad', '--warning'], 'vol.rv21': ['Realizada 21 ruedas', 'Volatilidad', '--series-3'], 'vol.prima': ['VIX − realizada', 'Volatilidad', '--series-1'],
  'vol.corta': ['VIX 9 días / VIX', 'Volatilidad', '--tag-range'], 'vol.larga': ['VIX / VIX 3 meses', 'Volatilidad', '--warning'], 'vol.vvix': ['VVIX', 'Volatilidad', '--series-2'],
  'interna.iguales': ['Acción promedio − SPY', 'Alrededor', '--info'], 'interna.sectores': ['Sectores sobre su media', 'Alrededor', '--series-1'], 'interna.gigantes': ['Gigantes − SPY', 'Alrededor', '--series-3'], 'interna.defensivos': ['Defensivos − cíclicos', 'Alrededor', '--tag-range'],
  'macro.credito': ['Crédito sin SPY', 'Alrededor', '--series-2'], 'macro.bonos': ['Bonos largos', 'Alrededor', '--series-3'], 'macro.dolar': ['Dólar', 'Alrededor', '--info'], 'macro.petroleo': ['Petróleo', 'Alrededor', '--warning'], 'macro.oro': ['Oro', 'Alrededor', '--tag-move'],
};
const LAST = <T,>(a: T[]) => a[a.length - 1];

/** Todas las capas con su valor de ahora. Las series llegan de la API alineadas con las velas; RSI, MACD y ATR salen de esas mismas velas. */
export function layerDefs(state: TradeState, layers: Layers | null, layersError: string, profile: ProfileText, cone: string): LayerDef[] {
  const bars = state.prices, mean = (k: string) => LAST(state.averages[k] ?? []), level = (kind: string) => state.levels.filter(l => l.kind === kind).length;
  const own = (id: string, name: string, color: string, series: (number | null)[], digits: number, about: string): LayerDef => ({ id, name, group: 'Momento', where: 'debajo', color, series, digits, about, value: num(LAST(series), digits), missing: LAST(series) == null ? 'falta historia' : null });
  const metrics = Object.entries(METRICS).flatMap(([id, [name, group, color]]): LayerDef[] => {
    const m = state.metrics.find(x => x.id === id);
    return m ? [{ id, name, group, where: 'debajo', color, series: m.series, digits: 2, about: m.definition, value: m.value == null ? '—' : `${num(m.value, 2)}${['%', 'x', 'pp'].includes(m.unit) ? ' ' + m.unit : ''}`, missing: m.series.some(v => v != null) ? null : m.missing ?? 'sin datos' }] : [];
  });
  const daily = (layers?.layers ?? []).filter(l => l.id !== 'vix').map((l): LayerDef => { const by = new Map(l.points.map(q => [q.t, q.v])); return { id: 'serie:' + l.id, name: l.name, group: 'Alrededor', where: 'debajo', color: l.id === 'us2y' ? '--series-1' : l.id === 'hy' ? '--series-2' : '--info', series: bars.map(b => by.get(b.t) ?? null), digits: 2, value: `${num(l.last, l.unit === 'pb' ? 0 : 2)} ${l.unit}`, about: `${l.question} ${l.source}. ${l.lag}.`, missing: l.points.length ? null : (l.problem ?? 'sin datos').replace(/\.$/, '').toLowerCase() }; });
  const base = (id: string, name: string, color: string, value: string, missing: string | null = null, about?: string): LayerDef => ({ id, name, group: 'Sobre el precio', where: 'precio', color, value, missing, about });
  return [
    base('cono', 'Rango esperado', '--interaction', cone, state.term.some(t => t.straddle != null) ? null : 'sin straddles', 'Precio medio del straddle de cada vencimiento, sobre SPY. Es lo que se paga hoy, no un pronóstico.'),
    base('mapa', 'Mapa de resultado', '--positive', '', null, 'Resultado neto según el precio y el día, con la volatilidad de hoy. Lo calcula la API; no dice qué tan probable es.'),
    base('eventos', 'Eventos', '--warning', '', null),
    base('medias', 'Medias 50 y 200', '--series-3', `${num(mean('50'), 1)} / ${num(mean('200'), 1)}`),
    base('m20', 'Media 20', '--series-1', num(mean('20'), 1), state.averages['20'] ? null : 'sin datos'),
    base('niveles', 'Máximos y mínimos', '--info', '', level('extremo') ? null : 'sin datos', 'Extremos de 20 y 63 ruedas y de un año, y el precio con más volumen de 63 ruedas.'),
    base('volumen', 'Volumen', '--text-2', ''),
    base('marcas', 'Operaciones y esperas', '--text-2', '', null, 'Entradas y salidas del libro y los días que decidiste esperar.'),
    { id: 'gex', name: 'GEX', group: 'Por strike', where: 'strike', color: '--series-1', value: profile.gex, missing: null, about: 'Gamma e interés abierto de la cadena. Supone que las calls suman y las puts restan: es una estimación.' },
    { id: 'oi', name: 'Interés abierto', group: 'Por strike', where: 'strike', color: '--series-2', value: profile.oi, missing: null, about: 'Contratos abiertos por strike, al cierre de ayer.' },
    own('rsi', 'RSI 14', '--tag-range', rsi(bars), 1, 'Fuerza relativa de 14 ruedas, de las velas diarias.'), own('macd', 'MACD − señal', '--series-1', macd(bars), 2, '12, 26 y 9 ruedas, de las velas diarias.'), own('atr', 'ATR 14', '--series-3', atr(bars), 2, 'Rango medio diario de 14 ruedas, en USD.'),
    ...metrics,
    ...daily, ...(!layers ? [{ id: 'serie:espera', name: 'Tasas y crédito', group: 'Alrededor' as const, where: 'debajo' as const, color: '--info', value: '', missing: layersError ? 'no se pudo leer' : 'leyendo' }] : []),
  ];
}

/** El rango que pagan los straddles: exacto en cada vencimiento y con la raíz del tiempo en el medio. */
export function bandOf(term: Expiry[]): ((days: number) => number | null) {
  const known = term.filter(t => t.straddle != null && t.dte > 0).sort((a, b) => a.dte - b.dte);
  return days => {
    if (!known.length) return null;
    if (days <= 0) return 0;
    const i = known.findIndex(t => t.dte >= days);
    if (i < 0) return known[known.length - 1].straddle! * Math.sqrt(days / known[known.length - 1].dte);
    if (i === 0) return known[0].straddle! * Math.sqrt(days / known[0].dte);
    const a = known[i - 1], b = known[i], f = (Math.sqrt(days) - Math.sqrt(a.dte)) / (Math.sqrt(b.dte) - Math.sqrt(a.dte));
    return a.straddle! + (b.straddle! - a.straddle!) * f;
  };
}

const EVENTS: [RegExp, string][] = [[/^Empleo/, 'Empleo'], [/CPI/, 'CPI'], [/Fed/, 'Fed']];
export interface ChartEvent { name: string; full: string; days: number; date: string }
/** Los eventos con fecha confirmada que caen en el plazo. */
export const chartEvents = (events: TradeEvent[], until: number): ChartEvent[] => events.filter(e => e.date && e.days >= 0 && e.days <= until && e.kind !== 'vencimiento').map(e => ({ name: EVENTS.find(([r]) => r.test(e.name))?.[1] ?? (e.kind === 'feriado' ? 'Feriado' : e.name.split(' ').slice(0, 2).join(' ')), full: e.name, days: e.days, date: e.date! })).sort((a, b) => a.days - b.days);

/** GEX e interés abierto por strike, sumando los vencimientos elegidos. */
export interface StrikeRow { strike: number; gex: number | null; calls: number; puts: number }
export interface Profile { rows: StrikeRow[]; /** Vencimientos que entraron en la suma. */ used: string[]; /** Los pedidos que todavía no llegaron o fallaron. */ waiting: string[]; failed: string[]; gexMissing: boolean }
export interface ProfileText { gex: string; oi: string }
/** Los campos que manda la API y el tipo todavía no declaraba. */
type Row = OptionRow & { gamma?: number | null };
export function profileOf(chains: TradeChain[], spot: number, waiting: string[] = [], failed: string[] = []): Profile {
  const by = new Map<number, StrikeRow>(); let gammas = 0;
  chains.forEach(c => (c.rows as Row[]).forEach(r => {
    const oi = r.openInterest ?? 0, row = by.get(r.strike) ?? { strike: r.strike, gex: null, calls: 0, puts: 0 };
    if (r.type === 'C') row.calls += oi; else row.puts += oi;
    if (r.gamma != null && r.openInterest != null) { gammas++; row.gex = (row.gex ?? 0) + (r.type === 'C' ? 1 : -1) * r.gamma * oi * spot * spot; }
    by.set(r.strike, row);
  }));
  return { rows: Array.from(by.values()).sort((a, b) => a.strike - b.strike), used: chains.map(c => c.expiry.label), waiting, failed, gexMissing: chains.length > 0 && gammas === 0 };
}
const top = (rows: StrikeRow[], f: (r: StrikeRow) => number) => rows.reduce<StrikeRow | null>((a, r) => f(r) > 0 && (!a || f(r) > f(a)) ? r : a, null)?.strike ?? null;
export function profileText(p: Profile): ProfileText {
  const k = (v: number | null) => v == null ? '—' : num(v, 0);
  return p.rows.length === 0 ? { gex: p.waiting.length ? 'leyendo' : '—', oi: p.waiting.length ? 'leyendo' : '—' }
    : { gex: p.gexMissing ? 'sin gamma' : `${k(top(p.rows, r => r.gex ?? 0))} / ${k(top(p.rows, r => -(r.gex ?? 0)))}`, oi: `calls ${k(top(p.rows, r => r.calls))} · puts ${k(top(p.rows, r => r.puts))}` };
}

export type ProfileScope = string;   // 'setup' | '7' | '30' | 'todos' | fechas separadas por coma
export function scopeExpiries(scope: ProfileScope, term: Expiry[], range: [number, number]): Expiry[] {
  const within = (a: number, b: number) => term.filter(t => t.dte >= a && t.dte <= b);
  if (scope === 'setup') return within(...range);
  if (scope === '7' || scope === '30') return within(0, Number(scope));
  return scope === 'todos' ? term : term.filter(t => scope.split(',').includes(t.label));
}
export function scopeName(scope: ProfileScope, range: [number, number]): string {
  const fixed: Record<string, string> = { setup: `${range[0]}–${range[1]} días`, '7': 'Hasta 7 días', '30': 'Hasta 30 días', todos: 'Todos' };
  const dates = scope.split(',');
  return fixed[scope] ?? (dates.length === 1 ? day(dates[0]) : `${dates.length} fechas`);
}
