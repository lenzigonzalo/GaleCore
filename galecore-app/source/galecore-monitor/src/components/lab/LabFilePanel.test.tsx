import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LabFilePanel } from './LabFilePanel';
import { labRequest } from '../../api/lab';

jest.mock('../../api/lab', () => ({ labRequest: jest.fn(), labRaw: jest.fn() }));

const panel = (turns: number) => <LabFilePanel projectId="p" folder="p" path="files/qqq.html" board turns={turns} onOpen={() => {}}/>;
const frame = (c: HTMLElement) => c.querySelector('iframe')!.getAttribute('srcdoc');

beforeEach(() => jest.resetAllMocks());

test('al terminar un turno del chat el tablero se vuelve a leer y muestra el cambio', async () => {
  (labRequest as jest.Mock).mockResolvedValueOnce({ text: '<h1>v1</h1>' }).mockResolvedValueOnce({ text: '<h1>v1</h1>' }).mockResolvedValueOnce({ text: '<h1>v2</h1>' });
  const { container, rerender } = render(panel(0));
  await waitFor(() => expect(frame(container)).toBe('<h1>v1</h1>'));
  rerender(panel(1));                                           // turno terminado, sin cambios: nada se mueve
  await waitFor(() => expect(labRequest).toHaveBeenCalledTimes(2));
  expect(frame(container)).toBe('<h1>v1</h1>');
  rerender(panel(2));
  await waitFor(() => expect(frame(container)).toBe('<h1>v2</h1>'));
});

test('el botón Recargar fuerza la lectura', async () => {
  (labRequest as jest.Mock).mockResolvedValueOnce({ text: 'a' }).mockResolvedValueOnce({ text: 'b' });
  const { container } = render(panel(0));
  await waitFor(() => expect(frame(container)).toBe('a'));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Recargar' })); });
  await waitFor(() => expect(frame(container)).toBe('b'));
});

test('un .board.json abre el tablero (LabBoard) y no un iframe', async () => {
  (labRequest as jest.Mock).mockResolvedValue({ text: JSON.stringify({ schema: 'galecore.board/1', title: 'QQQ', pieces: [] }) });
  const { container } = render(<LabFilePanel projectId="p" folder="p" path="files/qqq.board.json" board onOpen={() => {}}/>);
  expect(await screen.findByRole('heading', { name: 'QQQ' })).toBeInTheDocument();
  expect(container.querySelector('iframe')).toBeNull();
  (labRequest as jest.Mock).mockClear();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Actualizar todo' })); });
  await waitFor(() => expect(labRequest).toHaveBeenCalledTimes(1));   // vuelve a leer la receta
});
