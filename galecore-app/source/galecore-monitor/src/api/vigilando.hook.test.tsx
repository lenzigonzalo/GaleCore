import { renderHook, act, waitFor } from '@testing-library/react';
import { useVigilando } from './vigilando';
import { fetchSpace } from './space';
import { fetchRuns } from './agents';

jest.mock('./space', () => ({ __esModule: true, fetchSpace: jest.fn(), saveSpaceItem: jest.fn() }));
jest.mock('./agents', () => ({ __esModule: true, fetchRuns: jest.fn() }));
jest.mock('./lab', () => ({ __esModule: true, applyLabAgents: jest.fn() }));

const sup = { kind: 'agent', key: 'supervisor', title: 's', content: JSON.stringify({ watches: [{ id: 'w', symbol: 'SPY', status: 'active' }] }) };

// WS-0157 (H2): una lectura caída no vacía lo que ya se había leído ni pasa por «nada».
test('la primera lectura que falla se informa; una posterior conserva lo anterior', async () => {
  (fetchSpace as jest.Mock).mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce({ items: [sup] }).mockRejectedValue(new Error('x'));
  const { result } = renderHook(() => useVigilando(null, true));
  await waitFor(() => expect(result.current.error).toBe('lectura'));
  expect(result.current.items).toHaveLength(0);
  act(() => result.current.reload());
  await waitFor(() => expect(result.current.items).toHaveLength(1));
  expect(result.current.error).toBeNull();
  act(() => result.current.reload());
  await waitFor(() => expect(result.current.error).toBe('lectura'));
  expect(result.current.items).toHaveLength(1);
});

test('si no se leen las corridas de un agente, se informa', async () => {
  (fetchRuns as jest.Mock).mockRejectedValue(new Error('x'));
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [{ kind: 'agent', key: 'a', title: 'a', content: JSON.stringify({ runs_on: 'cloud', about: ['SPY'] }) }] });
  const { result } = renderHook(() => useVigilando(null, true));
  await waitFor(() => expect(result.current.error).toBe('corridas'));
  expect(result.current.items).toHaveLength(1);
});
