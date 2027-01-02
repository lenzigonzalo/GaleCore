import { fireEvent, render, screen } from '@testing-library/react';
import { fetchArgentinaBoard } from '../../api/argentina';
import { exploreApi } from '../../api/explore';
import { ResearchDiario } from './ResearchDiario';

jest.mock('../../api/argentina');
jest.mock('../../api/explore', () => ({ exploreApi: { reading: jest.fn() } }));

const world = {
  generatedAt: '2027-01-01T12:00:00Z', dataAt: '2026-12-31T21:00:00Z', session: '2026-12-31',
  exitOn: null, quality: 'parcial' as const, headline: 'Mayor cautela en acciones', detail: '',
  leading: null, leadingSessions: null, week: null, last: null, decider: null, event: null, chain: [],
  missing: ['Sin lectura de crédito'], assumptions: [],
};

test('muestra el panorama aunque falle Argentina y prepara un borrador con la evidencia y la cartera', async () => {
  jest.mocked(exploreApi.reading).mockResolvedValue(world);
  jest.mocked(fetchArgentinaBoard).mockRejectedValue(new Error('sin datos'));
  const navigate = jest.fn(), ask = jest.fn();
  const portfolio = { id: 'cartera:todas', kind: 'cartera', label: 'Tu cartera' };
  render(<ResearchDiario onNavigate={navigate} onAskChat={ask} portfolio={portfolio}/>);

  expect(await screen.findByText('Mayor cautela en acciones')).toBeVisible();
  expect(await screen.findByText('No se pudo actualizar Argentina')).toBeVisible();
  expect(screen.getByText('Sin lectura de crédito')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Mundo' }));
  expect(navigate).toHaveBeenCalledWith('macro');
  expect(ask).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Abrir en el Lab' }));
  expect(ask).toHaveBeenCalledWith(null, expect.stringContaining('posiciones reales'), [
    expect.objectContaining({ kind: 'dato', summary: expect.stringContaining('2026-12-31') }), portfolio,
  ]);
});
