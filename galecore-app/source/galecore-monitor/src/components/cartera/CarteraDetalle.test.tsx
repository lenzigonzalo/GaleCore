import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { CarteraDetalle } from './CarteraDetalle';
import { fetchCarteraDetalle, fetchExposicion } from '../../api/cartera';

jest.mock('../../api/cartera', () => ({ __esModule: true, fetchCarteraDetalle: jest.fn(), fetchExposicion: jest.fn() }));
jest.mock('../../pages/Resumen', () => ({ __esModule: true, Resumen: () => <p>vista de Tastytrade</p> }));

const brokers = [
  { id: 'tastytrade', name: 'Tastytrade', status: 'ok', valueUsd: 2638.89, isClose: false, check: 'ok' },
  { id: 'ibkr', name: 'IBKR', status: 'ok', valueUsd: 12186.79, isClose: true, reportDate: '2026-12-08', check: 'diff', brokerTotalUsd: 12386.79, checkDiffUsd: -200 },
  { id: 'iol', name: 'IOL', status: 'invalid', message: 'La credencial no sirve.', isClose: false },
];
const detalle = (scope: string) => ({
  asOf: '2026-12-09T17:00:00Z', scope, netLiq: 20871.75, cash: 6972.34, fxRate: 1450, fxName: 'MEP', positions: [],
  brokers, cashLines: [],
  holdings: [{ broker: 'ibkr', market: 'us', kind: 'Acción/ETF', symbol: 'SPY', quantity: 9.3166, currency: 'USD', marketValueUsd: 6748.57, pnlUsd: 120.5, weightPct: 32.3 }],
});

beforeEach(() => {
  (fetchCarteraDetalle as jest.Mock).mockImplementation((scope: string) => Promise.resolve(detalle(scope)));
  (fetchExposicion as jest.Mock).mockResolvedValue({
    portfolioUsd: 20871.75, cashUsd: 6972.34, cashPct: 33.41,
    underlyings: [{ underlying: 'SPY', exposureUsd: 8023.43, pctOfPortfolio: 38.44, rows: [
      { broker: 'ibkr', symbol: 'SPY', method: 'value', exposureUsd: 6748.57 }, { broker: 'iol', symbol: 'SPY', method: 'value', exposureUsd: 1274.86 }] }],
    outsideDelta: [{ kind: 'Bono', valueUsd: 3473.72, pctOfPortfolio: 16.64, symbols: ['TZX27'] }],
    missing: [],
  });
});

test('muestra valor, exposición por subyacente, cuentas con su estado y el cierre que no coincide', async () => {
  render(<CarteraDetalle onNavigate={jest.fn()}/>);
  expect(await screen.findByText('20.871,75 USD')).toBeInTheDocument();
  const exp = screen.getByRole('region', { name: 'Exposición' });
  expect(within(exp).getByText('8.023,43 USD')).toBeInTheDocument();
  expect(within(exp).getByText('38,4 %')).toBeInTheDocument();
  expect(within(exp).getByText('Bonos')).toBeInTheDocument();
  fireEvent.click(within(exp).getByRole('button', { name: /SPY/ }));
  expect(within(exp).getByText('1.274,86 USD')).toBeInTheDocument();

  const cuentas = screen.getByRole('region', { name: 'Cuentas' });
  expect(within(cuentas).getByText('En vivo')).toBeInTheDocument();
  expect(within(cuentas).getByText('Al cierre 08/12')).toBeInTheDocument();
  expect(within(cuentas).getByText('No cierra con IBKR: −200,00 USD')).toBeInTheDocument();
  expect(within(cuentas).getByText('La credencial no sirve.')).toBeInTheDocument();
  expect(screen.getByRole('radio', { name: 'IOL' })).toBeDisabled();
});

test('filtrar por una cuenta pide su detalle sin exposición; Tastytrade abre su vista propia', async () => {
  render(<CarteraDetalle onNavigate={jest.fn()}/>);
  await screen.findByText('20.871,75 USD');
  fireEvent.click(screen.getByRole('radio', { name: 'IBKR' }));
  expect(fetchCarteraDetalle).toHaveBeenLastCalledWith('ibkr');
  await screen.findByRole('region', { name: 'Posiciones' });
  expect(screen.queryByRole('region', { name: 'Exposición' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('radio', { name: 'Tastytrade' }));
  expect(screen.getByText('vista de Tastytrade')).toBeInTheDocument();
});
