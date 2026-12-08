import { atToUnix, eventMarks, fmtMarkTime, nearestMarks, nyToUnix, operationMarks, shadowMarks, snapMarks, snapToCandle } from './chartMarks';
import type { Operation } from '../../api/operations';
import type { ChartEvent } from '../../api/chartEvents';
import type { ShadowPosition } from '../../types/shadow';

const op = (o: Partial<Operation> = {}): Operation => ({ id: 'op-1', symbol: 'NVDA', side: 'buy', qty: 10, price: 181.2, at: '2026-11-28T11:00:00-05:00', ...o });

test('compra: flecha arriba bajo la vela; venta: flecha abajo sobre la vela', () => {
  const [buy, sell] = operationMarks([op(), op({ id: 'op-2', side: 'sell', price: 190 })]);
  expect([buy.shape, buy.position, buy.title]).toEqual(['arrowUp', 'belowBar', 'Compra 181,20 · 28/11 11:00']);
  expect([sell.shape, sell.position, sell.title]).toEqual(['arrowDown', 'aboveBar', 'Venta 190,00 · 28/11 11:00']);
  expect(buy.operationId).toBe('op-1');
});

test('una fecha sola cae a mediodía de Nueva York y se muestra sin hora', () => {
  expect(atToUnix('2026-11-27')).toBe(nyToUnix(2026, 11, 27, 12, 0));
  expect(fmtMarkTime('2026-11-27')).toBe('27/11');
  expect(atToUnix('ayer')).toBeNull();
  expect(operationMarks([op({ at: 'ayer' })])).toEqual([]);
});

test('se pega a la última vela que no pasa del instante; fuera del rango no hay marca', () => {
  const times = [100, 200, 300];
  expect(snapToCandle(times, 250, 100)).toBe(200);
  expect(snapToCandle(times, 200, 100)).toBe(200);
  expect(snapToCandle(times, 399, 100)).toBe(300);
  expect(snapToCandle(times, 400, 100)).toBeNull();   // futuro más allá de la última vela
  expect(snapToCandle(times, 99, 100)).toBeNull();    // antes de la primera
  expect(snapToCandle([], 5, 100)).toBeNull();
});

test('el clic elige la marca de la vela más cercana, dentro de la tolerancia', () => {
  const a = operationMarks([op({ at: '2026-11-27T10:00:00-05:00' })])[0], b = operationMarks([op({ id: 'op-2', at: '2026-11-28T11:00:00-05:00' })])[0];
  const placed = [{ time: 1000, mark: a }, { time: 2000, mark: b }];
  expect(nearestMarks(placed, 1900, 500)).toEqual([b]);
  expect(nearestMarks(placed, 1400, 100)).toEqual([]);
  expect(nearestMarks([], 1, 100)).toEqual([]);
  expect(snapMarks([a, b], [a.at, b.at], 60).map(p => p.time)).toEqual([a.at, b.at]);
});

test('SHADOW: entrada y salida de las posiciones del símbolo, con la instancia', () => {
  const pos = (p: Partial<ShadowPosition>) => ({ positionId: 'p1', instanceId: 'i1', symbol: 'SPY', structure: 'PCS', legs: [], status: 'CLOSED', entryCredit: 1.5, maxRisk: 0, width: 5, entryDte: 7,
    entryAt: '2026-11-20T15:00:00Z', exitDebit: 0.5, exitAt: '2026-11-25T15:00:00Z', exitReason: 'take_profit', realizedPnl: 100, unrealizedPnl: null, lastSpreadValue: null, currentDte: null, lastValuedAt: null, valuationProblems: null, ...p }) as ShadowPosition;
  const marks = shadowMarks([pos({}), pos({ positionId: 'p2', symbol: 'QQQ' }), pos({ positionId: 'p3', exitAt: null, exitDebit: null })], 'spy', { i1: 'spy_pcs' });
  expect(marks.map(m => m.title)).toEqual(['Entrada 1,50 · spy_pcs', 'Salida 0,50 · spy_pcs', 'Entrada 1,50 · spy_pcs']);
  expect(marks[0].color).not.toBe(operationMarks([op()])[0].color);
});

test('eventos: «E» para los resultados y «M» sólo para el macro de alto impacto', () => {
  const ev = (id: string, kind: ChartEvent['kind'], name: string, extra: Partial<ChartEvent> = {}): ChartEvent => ({ id, kind, name, date: '2026-12-10', ...extra });
  const marks = eventMarks([ev('1', 'earnings', 'NVDA · balance', { timeOfDay: 'AMC' }), ev('2', 'macro', 'Consumer Price Index'), ev('3', 'macro', 'Producer Price Index'), ev('4', 'macro', 'Decisión de tasa · FOMC')]);
  expect(marks.map(m => m.text)).toEqual(['E', 'M', 'M']);
  expect(marks.map(m => m.kind)).toEqual(['earnings', 'macro', 'macro']);
  expect(marks[0].at).toBe(nyToUnix(2026, 12, 10, 16, 30));
  expect(marks[0].note).toContain('después del cierre');
});
