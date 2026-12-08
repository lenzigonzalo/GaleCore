import { operationsFor, parseOperations } from './operations';

const op = (extra: Record<string, unknown> = {}) => ({ id: 'op-1', symbol: 'nvda', side: 'buy', qty: 10, price: 181.2, at: '2026-11-28T11:00:00-05:00', ...extra });

test('lee las operaciones de la pieza, en texto o ya como objeto', () => {
  const content = { operations: [op({ note: 'rompe el máximo', chat: 'c1', project: 'nvda' })] };
  for (const input of [JSON.stringify(content), content]) {
    expect(parseOperations(input)).toEqual([expect.objectContaining({ id: 'op-1', symbol: 'NVDA', side: 'buy', note: 'rompe el máximo', chat: 'c1', project: 'nvda' })]);
  }
});

test('descarta lo mal formado sin romper el resto', () => {
  const list = [op(), null, 'x', op({ id: 'a', side: 'hold' }), op({ id: 'b', qty: 0 }), op({ id: 'c', price: 'caro' }), op({ id: 'd', at: 'ayer' }), op({ id: '' }), op({ id: 'ok', side: 'sell' })];
  expect(parseOperations({ operations: list }).map(o => o.id)).toEqual(['op-1', 'ok']);
});

test('una pieza vacía, rota o sin operaciones es una lista vacía', () => {
  expect(parseOperations('no es json')).toEqual([]);
  expect(parseOperations({})).toEqual([]);
  expect(parseOperations(null)).toEqual([]);
  expect(parseOperations({ operations: 'x' })).toEqual([]);
});

test('filtra por símbolo sin distinguir mayúsculas', () => {
  const ops = parseOperations({ operations: [op(), op({ id: 'amd', symbol: 'AMD' })] });
  expect(operationsFor(ops, ' nvda ').map(o => o.id)).toEqual(['op-1']);
  expect(operationsFor(ops, null)).toEqual([]);
});
