import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ProfileSettings } from './ProfileSettings';
import { deleteSpaceItem, saveSpaceItem, SpaceItem } from '../../api/space';
jest.mock('../../api/space', () => ({
  saveSpaceItem: jest.fn(), deleteSpaceItem: jest.fn(), keyFromTitle: (t: string) => t.toLowerCase().replace(/\W+/g, '-'),
}));

const item = (kind: string, key: string, title: string, content: string) =>
  ({ kind, key, title, content, format: 'markdown', visibility: 'private', isOwn: true } as SpaceItem);
const items = [
  item('convention', 'como-te-llamo', 'Cómo te llamo', 'Llamame «Gonza».'),
  item('convention', 'intereses', 'Intereses', 'opciones sobre SPY'),
  item('memory', 'riesgo', 'Riesgo por posición', 'nunca más del 20 % del riesgo del portfolio'),
  item('profile', 'perfil', 'Perfil', '{"version":12}'),
];
const view = (changed = jest.fn()) => render(<ProfileSettings items={items} onChanged={changed} />);

beforeEach(() => { (saveSpaceItem as jest.Mock).mockReset().mockResolvedValue(undefined); (deleteSpaceItem as jest.Mock).mockReset().mockResolvedValue(undefined); });

test('muestra nombre, qué opera, intereses y memoria', () => {
  view();
  expect(screen.getByLabelText('¿Cómo querés que te llame?')).toHaveValue('Gonza');
  expect(screen.getByLabelText('Qué te interesa')).toHaveValue('opciones sobre SPY');
  expect(screen.getByText('Riesgo por posición')).toBeInTheDocument();
  expect(screen.getByText('nunca más del 20 % del riesgo del portfolio')).toBeInTheDocument();
  expect(screen.queryByText(/Versión vigente|Capital de referencia|Límites/)).toBeNull();
});

test('agregar un ítem de memoria guarda título y un renglón', async () => {
  const changed = jest.fn(); view(changed);
  fireEvent.click(screen.getByText('+ Agregar'));
  expect(screen.getByText('Guardar')).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Título'), { target: { value: 'Horizonte' } });
  fireEvent.change(screen.getByLabelText('Un renglón'), { target: { value: 'operaciones de 30 a 45 días' } });
  fireEvent.click(screen.getByText('Guardar'));
  await waitFor(() => expect(changed).toHaveBeenCalled());
  expect(saveSpaceItem).toHaveBeenCalledWith('memory', 'horizonte', expect.objectContaining({ title: 'Horizonte', content: 'operaciones de 30 a 45 días' }));
});

test('editar y borrar un ítem de memoria', async () => {
  const changed = jest.fn(); view(changed);
  fireEvent.click(screen.getByLabelText('Editar Riesgo por posición'));
  fireEvent.change(screen.getByLabelText('Un renglón'), { target: { value: 'nunca más del 15 %' } });
  fireEvent.click(screen.getByText('Guardar'));
  await waitFor(() => expect(saveSpaceItem).toHaveBeenCalledWith('memory', 'riesgo', expect.objectContaining({ content: 'nunca más del 15 %' })));
  fireEvent.click(await screen.findByLabelText('Borrar Riesgo por posición'));
  fireEvent.click(screen.getByText('Borrar'));
  await waitFor(() => expect(deleteSpaceItem).toHaveBeenCalledWith('memory', 'riesgo'));
});

test('el nombre y los intereses se guardan al salir del campo', async () => {
  view();
  fireEvent.change(screen.getByLabelText('Qué te interesa'), { target: { value: 'volatilidad' } });
  fireEvent.blur(screen.getByLabelText('Qué te interesa'));
  await waitFor(() => expect(saveSpaceItem).toHaveBeenCalledWith('convention', 'intereses', expect.objectContaining({ content: 'volatilidad' })));
  fireEvent.change(screen.getByLabelText('¿Cómo querés que te llame?'), { target: { value: '' } });
  fireEvent.blur(screen.getByLabelText('¿Cómo querés que te llame?'));
  await waitFor(() => expect(deleteSpaceItem).toHaveBeenCalledWith('convention', 'como-te-llamo'));
});

test('marcar un instrumento guarda en el perfil sin perder lo que ya tenía', async () => {
  const changed = jest.fn(); view(changed);
  fireEvent.click(screen.getByRole('button', { name: 'Opciones' }));
  expect(screen.getByRole('button', { name: 'Opciones' })).toHaveAttribute('aria-pressed', 'true');
  await waitFor(() => expect(changed).toHaveBeenCalled());
  expect(saveSpaceItem).toHaveBeenCalledWith('profile', 'perfil', expect.objectContaining({ format: 'json' }));
  const saved = JSON.parse((saveSpaceItem as jest.Mock).mock.calls[0][2].content);
  expect(saved).toEqual({ version: 12, instruments: ['opciones'], markets: [] });
});

test('si no se guarda, la tarjeta vuelve a como estaba y se dice qué falló', async () => {
  (saveSpaceItem as jest.Mock).mockRejectedValueOnce(new Error('x'));
  view();
  fireEvent.click(screen.getByRole('button', { name: 'BYMA' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('No se guardó el cambio en mercados.');
  expect(screen.getByRole('button', { name: 'BYMA' })).toHaveAttribute('aria-pressed', 'false');
});

test('cada tarjeta dice qué es al pasar el mouse', () => {
  view();
  expect(screen.getByRole('button', { name: 'Cauciones' })).toHaveAttribute('title', expect.stringContaining('Préstamos de corto plazo'));
  expect(screen.getByRole('button', { name: 'Treasuries' })).toHaveAttribute('title', expect.stringContaining('Tesoro de EE. UU.'));
});
