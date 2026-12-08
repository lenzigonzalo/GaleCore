import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { Hoy } from './Hoy';
import { decideFicha } from '../api/lab';

const mockFicha = {
  id: 'f1', estado: 'requiere_decision', actualizada: new Date().toISOString(), decision: '¿Qué hacemos con USD 6.000 sin plan?',
  alternativas: [{ titulo: 'Comprar USD 2.000 de SPY', revisar_si: 'SPY pasa 50 %' }, { titulo: 'Comprar USD 7.000 de QQQ' }],
  propuesta: { opcion: 1, por_que: 'La caja pesa 30 %', resigna: 'Sube SPY a 50 %', elegiria_otra_si: 'Necesitás la plata' },
  impactos: [
    { plan: 'Mantener', caja_usd: 6000, caja_pct: 30, spy_pct: 40, spy_menos10_usd: -800, viable: true },
    { plan: 'Comprar USD 2.000 de SPY', caja_usd: 4000, caja_pct: 20, spy_pct: 50, spy_menos10_usd: -1000, viable: true },
    { plan: 'Comprar USD 7.000 de QQQ', caja_usd: 6000, caja_pct: 30, spy_pct: 40, spy_menos10_usd: -800, viable: false, nota: 'no alcanza la caja' }],
};
jest.mock('../api/space', () => ({ fetchSpace: () => Promise.resolve({ items: [
  { kind: 'agent', key: 'cartera', content: JSON.stringify({ name: 'cartera', fichas: [mockFicha] }) }] }) }));
jest.mock('../api/lab', () => ({ decideFicha: jest.fn() }));
jest.mock('../api/vigilando', () => ({ useVigilando: () => ({ items: [] }) }));
jest.mock('../components/hoy/CarteraUnificada', () => ({ CarteraUnificada: () => null }));
jest.mock('./Resumen', () => ({ Resumen: () => null }));
jest.mock('../api/hoy', () => ({ ...jest.requireActual('../api/hoy'),
  fetchCartera: () => Promise.resolve({ totalUsd: 20000, cashUsd: 6000, cashPct: 30, sinDatos: [], brokers: [] }),
  fetchExposicion: () => Promise.resolve({ underlying: 'SPY', totalUsd: 8000, pctOfPortfolio: 40, portfolioUsd: 20000, rows: [], missing: [], notes: [] }),
  fetchCambios: () => Promise.resolve({ changes: [], note: 'Hace falta una segunda foto' }) }));

test('la Mesa lista la decisión en un renglón y abre la Decisión con los planes y sus números', async () => {
  (decideFicha as jest.Mock).mockResolvedValue({});
  render(<Hoy onNavigate={jest.fn()} onAskChat={jest.fn()}/>);
  expect(await screen.findByText('Hace falta una segunda foto')).toBeInTheDocument();
  fireEvent.click(await screen.findByRole('button', { name: /Qué hacemos con USD 6\.000/ }));
  expect(screen.getByText(/Propuesta: Comprar USD 2\.000 de SPY/)).toBeInTheDocument();
  const rows = screen.getAllByRole('row').slice(1);
  expect(rows.map(r => within(r).getAllByRole('cell')[0].textContent)).toEqual(
    ['Mantener', 'Comprar USD 2.000 de SPYpropuesta', 'Comprar USD 7.000 de QQQno alcanza la caja']);
  fireEvent.click(rows[2]);
  expect(screen.getByRole('button', { name: /Registrar/ })).toBeDisabled();      // un plan que no entra no se registra
  fireEvent.click(rows[1]);
  fireEvent.click(screen.getByRole('button', { name: 'Registrar «Comprar USD 2.000 de SPY»' }));
  await waitFor(() => expect(decideFicha).toHaveBeenCalledWith('f1', '1', 'Comprar USD 2.000 de SPY. Revisar si: SPY pasa 50 %'));
  expect(await screen.findByText('Registrado: Comprar USD 2.000 de SPY')).toBeInTheDocument();
});
