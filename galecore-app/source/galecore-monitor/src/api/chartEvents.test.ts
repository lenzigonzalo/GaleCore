import { isHighImpact, upcomingEvents, ChartEvent } from './chartEvents';

test('alto impacto: CPI, FOMC / decisión de tasa y empleo', () => {
  for (const n of ['Consumer Price Index', 'Inflación · CPI', 'Reunión FOMC', 'Decisión de tasa · FOMC', 'Employment Situation', 'Empleo · Nonfarm payrolls']) expect(isHighImpact(n)).toBe(true);
  for (const n of ['Producer Price Index', 'Gross Domestic Product', 'Advance Monthly Sales for Retail and Food Services', 'NVDA · balance']) expect(isHighImpact(n)).toBe(false);
});

test('si el dato trae impacto, manda sobre la lista de nombres', () => {
  expect(isHighImpact('Producer Price Index', 'high')).toBe(true);
  expect(isHighImpact('Consumer Price Index', 'low')).toBe(false);
});

test('próximos eventos: de hoy en adelante, balances y macro de alto impacto', () => {
  const ev = (id: string, kind: ChartEvent['kind'], name: string, date: string): ChartEvent => ({ id, kind, name, date });
  const list = [ev('1', 'earnings', 'NVDA · balance', '2026-11-27'), ev('2', 'earnings', 'NVDA · balance', '2026-12-04'), ev('3', 'macro', 'Producer Price Index', '2026-12-05'),
    ev('4', 'macro', 'Decisión de tasa · FOMC', '2026-12-10')];
  expect(upcomingEvents(list, '2026-12-04').map(e => e.id)).toEqual(['2', '4']);
});
