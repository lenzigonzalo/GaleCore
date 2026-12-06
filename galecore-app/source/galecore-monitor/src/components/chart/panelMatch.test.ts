import { hasSymbolWord, matchAttachments, operationResult } from './panelMatch';

test('el símbolo cuenta como palabra, sin distinguir mayúsculas', () => {
  expect(hasSymbolWord('Idea NVDA para diciembre', 'NVDA')).toBe(true);
  expect(hasSymbolWord('nvda-earnings', 'NVDA')).toBe(true);
  expect(hasSymbolWord('NVDAX', 'NVDA')).toBe(false);
  expect(hasSymbolWord('Informe de ANVDA', 'NVDA')).toBe(false);
  expect(hasSymbolWord('BRK.B tesis', 'BRK.B')).toBe(true);
  expect(hasSymbolWord('', 'NVDA')).toBe(false);
});

test('adjuntos: chats y archivos del proyecto que nombran el símbolo', () => {
  const found = matchAttachments('nvda',
    [{ id: 'c1', title: 'NVDA después del balance' }, { id: 'c2', title: 'AMD' }],
    [{ path: 'files/nvda-tesis.md', name: 'nvda-tesis.md' }, { path: 'files/x.board.json', name: 'x.board.json', title: 'Tablero NVDA' }, { path: 'files/amd.md', name: 'amd.md' }]);
  expect(found).toEqual([
    { kind: 'chat', id: 'c1', label: 'NVDA después del balance' },
    { kind: 'file', id: 'files/nvda-tesis.md', label: 'nvda-tesis' },
    { kind: 'file', id: 'files/x.board.json', label: 'Tablero NVDA' },
  ]);
});

test('resultado contra el último precio: la compra gana si sube, la venta si baja', () => {
  expect(operationResult({ side: 'buy', price: 100 }, 110)).toBeCloseTo(10);
  expect(operationResult({ side: 'sell', price: 100 }, 110)).toBeCloseTo(-10);
  expect(operationResult({ side: 'buy', price: 100 }, null)).toBeNull();
  expect(operationResult({ side: 'buy', price: 100 }, 0)).toBeNull();
});
