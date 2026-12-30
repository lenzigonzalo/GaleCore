import type { SearchAlternative } from '../../api/explore';
import type { TradeState } from '../../api/trade';
import { dragged, drawingAt, grabPicked, handles } from './chart/drawings';
import type { ChartModel, Drawing } from './chart/model';
import { makeScale } from './chart/scale';
import { addDays } from './dates';
import { priceNow } from './price';
import { sharedStops, whyThis } from './windows/PlaysWindow';

const TODAY = '2026-12-29', bars = Array.from({ length: 100 }, (_, i) => ({ t: addDays(TODAY, i - 99), o: 700, h: 710, l: 690, c: 700, v: 1 }));
const model = { bars, spot: 700, today: TODAY, on: () => false, panes: [], legs: [], horizon: 40, band: () => null } as unknown as ChartModel, s = makeScale(1300, 700, model, { bars: 60, offset: 0, zoom: 1 });
const at = (date: string, price: number) => ({ date, price }), canal: Drawing = { id: 'c', kind: 'canal', a: at(addDays(TODAY, -40), 695), b: at(addDays(TODAY, -10), 700), width: 5 }, zona: Drawing = { ...canal, id: 'z', kind: 'zona' };
const middle = (d: Drawing) => { const a = s.place(d.a), b = s.place(d.b!); return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };

test('el canal se agarra de cualquiera de sus dos líneas y del medio sólo si está elegido', () => {
  const base = middle(canal), top = handles(s, canal)[2], inside = { x: base.x, y: (base.y + top.y) / 2 };
  expect(drawingAt(s, [canal], base)?.d.id).toBe('c'); expect(drawingAt(s, [canal], top)?.d.id).toBe('c'); expect(drawingAt(s, [canal], inside)).toBeNull(); expect(grabPicked(s, [canal], 'c', inside)?.part).toBe('todo'); expect(grabPicked(s, [canal], 'c', top)?.part).toBe('ancho');
});
test('una zona no tapa las velas de adentro hasta que se la elige', () => { const m = middle(zona); expect(drawingAt(s, [zona], m)).toBeNull(); expect(grabPicked(s, [zona], 'z', m)?.part).toBe('todo'); });
test('mover corre las dos puntas, una punta mueve sólo esa y el ancho no toca la línea', () => {
  const from = middle(canal), to = { x: from.x + s.barWidth * 5, y: from.y - (s.y(0) - s.y(2)) }, all = dragged(s, { d: canal, part: 'todo' }, from, to);
  expect(all.a.date).toBe(addDays(TODAY, -35)); expect(all.a.price).toBeCloseTo(697); expect(all.b!.date).toBe(addDays(TODAY, -5)); expect(all.width).toBe(5);
  const one = dragged(s, { d: canal, part: 'b' }, from, to); expect(one.a).toEqual(canal.a); expect(one.b!.price).toBeCloseTo(702); const wide = dragged(s, { d: canal, part: 'ancho' }, from, to); expect(wide.width).toBeCloseTo(7); expect(wide.a).toEqual(canal.a);
});

const NOW = Date.parse('2026-12-29T17:00:00Z'), state = (more: object = {}) => ({ marketPhase: 'abierto', spot: 700, session: TODAY, generatedAt: '2026-12-29T16:55:00Z', prices: bars, health: [], ...more }) as unknown as TradeState, tick = (ago: number) => ({ price: 701, at: new Date(NOW - ago) });
test('el precio dice en vivo sólo si está llegando', () => {
  expect(priceNow(state(), false, tick(3000), NOW)).toEqual({ value: 701, tone: 'ok', text: 'En vivo · 13:59 ARG' }); expect(priceNow(state(), false, tick(60_000), NOW)).toEqual({ value: 701, tone: 'warning', text: 'Demorado · 13:59 ARG' });
  expect(priceNow(state(), false, null, NOW)).toEqual({ value: 700, tone: 'warning', text: 'Demorado · 13:55 ARG' }); expect(priceNow(state(), true, null, NOW).text).toBe('Sin conexión · precio de las 13:55 ARG'); expect(priceNow(null, true, null, NOW).text).toBe('Sin conexión');
});
test('con el mercado cerrado, o sin la vela de hoy, es un cierre y no el último movimiento', () => {
  expect(priceNow(state({ marketPhase: 'después' }), false, tick(1000), NOW)).toEqual({ value: 700, tone: 'off', text: 'Cierre del 29 dic' }); expect(priceNow(state({ health: [{ name: 'Precio diario de SPY', state: 'stale', asOf: '2026-12-28', note: null }] }), false, null, NOW).text).toBe('Cierre del 28 dic');
});

test('el porqué de una jugada sale del criterio y de los casos de la API', () => {
  const a = { stands: ['la que más gana si nada cambia', 'la más barata de ejecutar'], cases: [{ id: 'igual', netUsd: 40 }, { id: 'baja', netUsd: -210 }], risk: { maxLossUsd: 300, maxLossMissing: null }, roundTripPctOfTarget: 22, roundTripUsd: 12, size: { operable: 1, operableWhy: [] }, events: { crossed: [{ name: 'Fed', date: '2027-01-28' }, { name: 'PCE', date: '2027-01-29' }] } } as unknown as SearchAlternative;
  expect(whyThis(a, [{ id: 'baja', text: 'SPY baja 3.0 %, a 716', movePct: -3, volPoints: 0 }])).toEqual({ chosen: 'La que más gana si nada cambia: +40 USD; la más barata de ejecutar: 12 USD de ida y vuelta', against: 'pierde 210 USD si SPY baja 3,0 %, a 716; ir y volver cuesta el 22 % del objetivo; cruza Fed, el 28 ene, y 1 más' });
});
test('lo que frena a todas por igual se dice una vez', () => {
  const a = (...operableWhy: string[]) => ({ size: { operable: 0, operableWhy } }) as unknown as SearchAlternative;
  expect(sharedStops([a('Riesgo abierto.', 'Ya hay una posición.'), a('Ya hay una posición.')])).toEqual(['Ya hay una posición.']); expect(sharedStops([a('Ya hay una posición.'), { size: { operable: 1, operableWhy: [] } } as unknown as SearchAlternative])).toEqual([]);
});
