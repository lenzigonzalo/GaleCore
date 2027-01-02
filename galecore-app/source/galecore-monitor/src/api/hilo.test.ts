import { candleRef, decisionRef, targetOf } from './hilo';
test('cada referencia del chat vuelve a su lugar, y lo que no tiene pantalla no es un enlace', () => {
  expect(targetOf(candleRef('2026-12-22'))).toEqual({ to: 'trade', date: '2026-12-22' });
  expect(targetOf(decisionRef('abc', '2026-12-24'))).toEqual({ to: 'trade', date: '2026-12-24' });
  expect(targetOf(decisionRef('abc', null))).toEqual({ to: 'trade', date: undefined });
  expect(targetOf('grafico:SPY')).toEqual({ to: 'trade' });
  expect(targetOf('grafico:SPY:1d')).toEqual({ to: 'mercado', symbol: 'SPY' });
  expect(targetOf('posicion:tastytrade:IWM')).toEqual({ to: 'mercado', symbol: 'IWM' });
  for (const id of ['documento:argentina/nota.md', 'rueda:QQQ:2026-12-22', 'rueda:SPY:ayer']) expect(targetOf(id)).toBeNull();
});
