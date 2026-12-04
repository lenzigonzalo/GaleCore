import { clearSpaceCache, fetchSpace, saveSpaceItem } from './space';
import { removeOperation } from './operations';

jest.mock('./space', () => ({ fetchSpace: jest.fn(), saveSpaceItem: jest.fn(), clearSpaceCache: jest.fn() }));

const item = (ids: string[], version = 1) => ({ kind: 'data', key: 'operaciones', title: 'Mis operaciones', format: 'json', visibility: 'private', isOwn: true, version,
  content: JSON.stringify({ operations: ids.map(id => ({ id, symbol: 'NVDA', side: 'buy', qty: 1, price: 1, at: '2026-11-28' })) }) });

beforeEach(() => { jest.clearAllMocks(); (saveSpaceItem as jest.Mock).mockResolvedValue(undefined); });

test('borrar reescribe la pieza data/operaciones sin esa operación', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [item(['a', 'b'])], shared: [] });
  await removeOperation('a');
  expect(clearSpaceCache).toHaveBeenCalled();
  const [kind, key, body] = (saveSpaceItem as jest.Mock).mock.calls[0];
  expect([kind, key, body.format, body.visibility]).toEqual(['data', 'operaciones', 'json', 'private']);
  expect(JSON.parse(body.content).operations.map((o: any) => o.id)).toEqual(['b']);
});

test('si la pieza cambió de versión mientras se leía, rehace sobre lo nuevo', async () => {
  (fetchSpace as jest.Mock)
    .mockResolvedValueOnce({ items: [item(['a', 'b'], 1)], shared: [] })
    .mockResolvedValueOnce({ items: [item(['a', 'b', 'c'], 2)], shared: [] })
    .mockResolvedValue({ items: [item(['a', 'b', 'c'], 2)], shared: [] });
  await removeOperation('a');
  expect(saveSpaceItem).toHaveBeenCalledTimes(1);
  expect(JSON.parse((saveSpaceItem as jest.Mock).mock.calls[0][2].content).operations.map((o: any) => o.id)).toEqual(['b', 'c']);
});

test('una operación que ya no está no escribe nada', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [item(['b'])], shared: [] });
  await removeOperation('a');
  expect(saveSpaceItem).not.toHaveBeenCalled();
});
