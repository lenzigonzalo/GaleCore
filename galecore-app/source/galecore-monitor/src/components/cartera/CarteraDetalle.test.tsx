import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { CarteraDetalle } from './CarteraDetalle';
import { fetchCarteraDetalle, fetchExposicion } from '../../api/cartera';

jest.mock('../../api/cartera', () => ({ __esModule: true, fetchCarteraDetalle: jest.fn(), fetchExposicion: jest.fn() }));
jest.mock('../../pages/Resumen', () => ({ __esModule: true, OpcionesTastytrade: () => <section aria-label="Opciones">opciones de Tastytrade</section> }));

const brokers = [
  { id: 'tastytrade', name: 'Tastytrade', status: 'ok', valueUsd: 2638.89, availableUsd: 2400, isClose: false, check: 'ok' },
  { id: 'ibkr', name: 'IBKR', status: 'ok', valueUsd: 12186.79, isClose: true, reportDate: '2026-12-08', check: 'diff', brokerTotalUsd: 12386.79, checkDiffUsd: -200 },
  { id: 'iol', name: 'IOL', status: 'invalid', message: 'La credencial no sirve.', isClose: false },
];
const detalle = (scope: string) => ({
  asOf: '2026-12-09T17:00:00Z', scope, netLiq: 20871.75, cash: 6972.34, availableUsd: scope === 'ibkr' ? null : 2400, fxRate: 1450, fxName: 'MEP', positions: [],
  markets: [{ id: 'us', name: 'EE. UU.', valueUsd: 15000, pct: 71.9, pesosUsd: 1274.86 }, { id: 'ar', name: 'Argentina', valueUsd: 5871.75, pct: 28.1, pesosUsd: 4000 }],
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

  // Disponible ≠ efectivo: IBKR no lo informa y se nombra; IOL sin datos no cuenta.
  expect(screen.getByText('Disponible sin IBKR')).toBeInTheDocument();
  expect(screen.getByText('2.400,00 USD')).toBeInTheDocument();
  const ambito = screen.getByRole('region', { name: 'Por moneda y ámbito' });
  const exterior = within(ambito).getByRole('row', { name: /Exterior/ });
  expect(within(exterior).getByText('13.725,14')).toBeInTheDocument();     // 15.000 − 1.274,86 en pesos
  expect(within(exterior).getByText('1.274,86')).toBeInTheDocument();
  expect(within(ambito).getByRole('row', { name: /Local/ })).toHaveTextContent('28,1 %');
});

test('cada pestaña tiene la misma forma: el filtro sólo cambia los números (exposición incluida)', async () => {
  render(<CarteraDetalle onNavigate={jest.fn()}/>);
  await screen.findByText('20.871,75 USD');
  expect(fetchExposicion).toHaveBeenLastCalledWith('all');
  expect(screen.getByRole('region', { name: 'Opciones' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('radio', { name: 'IBKR' }));
  expect(fetchCarteraDetalle).toHaveBeenLastCalledWith('ibkr');
  expect(fetchExposicion).toHaveBeenLastCalledWith('ibkr');
  await screen.findByRole('region', { name: 'Posiciones' });
  for (const region of ['Exposición', 'Cuentas', 'Posiciones']) expect(screen.getByRole('region', { name: region })).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Opciones' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('radio', { name: 'Tastytrade' }));
  expect(fetchCarteraDetalle).toHaveBeenLastCalledWith('tastytrade');
  await screen.findByRole('region', { name: 'Opciones' });
  for (const region of ['Exposición', 'Cuentas', 'Posiciones']) expect(screen.getByRole('region', { name: region })).toBeInTheDocument();
});

// Cada usuario tiene sus cuentas: el detalle no supone los tres brokers.
test('sólo IOL (con cuenta afuera): sin filtro, sin los brokers no vinculados, con su corte por ámbito', async () => {
  const soloIol = [
    { id: 'tastytrade', name: 'Tastytrade', status: 'missing', message: 'Todavía no vinculaste tu cuenta.', isClose: false },
    { id: 'ibkr', name: 'IBKR', status: 'missing', message: 'Todavía no vinculaste tu cuenta.', isClose: false },
    { id: 'iol', name: 'IOL', status: 'ok', valueUsd: 9000, availableUsd: 500, isClose: false, check: 'ok' },
  ];
  (fetchCarteraDetalle as jest.Mock).mockImplementation((scope: string) => Promise.resolve({ ...detalle(scope), brokers: soloIol, netLiq: 9000, availableUsd: 500,
    markets: [{ id: 'us', name: 'EE. UU.', valueUsd: 3000, pct: 33.3, pesosUsd: 0 }, { id: 'ar', name: 'Argentina', valueUsd: 6000, pct: 66.7, pesosUsd: 6000 }] }));
  render(<CarteraDetalle onNavigate={jest.fn()}/>);
  expect((await screen.findAllByText('9.000,00 USD')).length).toBeGreaterThan(0);
  expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
  const cuentas = screen.getByRole('region', { name: 'Cuentas' });
  expect(within(cuentas).queryByText('Tastytrade')).not.toBeInTheDocument();
  expect(within(cuentas).queryByText('IBKR')).not.toBeInTheDocument();
  expect(screen.getByText('Disponible')).toBeInTheDocument();
  expect(within(screen.getByRole('region', { name: 'Por moneda y ámbito' })).getByRole('row', { name: /Exterior/ })).toBeInTheDocument();
});

test('Tastytrade e IBKR sin IOL: el filtro ofrece sólo esas dos; un solo ámbito y moneda no repite el corte', async () => {
  const dos = brokers.slice(0, 2);
  (fetchCarteraDetalle as jest.Mock).mockImplementation((scope: string) => Promise.resolve({ ...detalle(scope), brokers: [...dos, { id: 'iol', name: 'IOL', status: 'missing', isClose: false }],
    markets: [{ id: 'us', name: 'EE. UU.', valueUsd: 14825.68, pct: 100, pesosUsd: 0 }] }));
  render(<CarteraDetalle onNavigate={jest.fn()}/>);
  await screen.findByText('20.871,75 USD');
  expect(screen.getByRole('radio', { name: 'Tastytrade' })).toBeInTheDocument();
  expect(screen.getByRole('radio', { name: 'IBKR' })).toBeInTheDocument();
  expect(screen.queryByRole('radio', { name: 'IOL' })).not.toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Por moneda y ámbito' })).not.toBeInTheDocument();
});

test('sin ninguna cuenta vinculada lo dice y dónde se conectan', async () => {
  (fetchCarteraDetalle as jest.Mock).mockImplementation((scope: string) => Promise.resolve({ ...detalle(scope),
    brokers: brokers.map(b => ({ ...b, status: 'missing' })) }));
  render(<CarteraDetalle onNavigate={jest.fn()}/>);
  expect(await screen.findByText(/Todavía no vinculaste ninguna cuenta/)).toBeInTheDocument();
});
