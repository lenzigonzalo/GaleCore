import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { CarteraDetalle } from './CarteraDetalle';
import { fetchActividad, fetchCarteraDetalle, fetchExposicion } from '../../api/cartera';

jest.mock('../../api/cartera', () => ({ __esModule: true, fetchCarteraDetalle: jest.fn(), fetchExposicion: jest.fn(), fetchActividad: jest.fn() }));
jest.mock('../account/NetLiqChart', () => ({ __esModule: true, NetLiqChart: ({ label }: { label: string }) => <div role="img" aria-label={label}/> }));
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

// Actividad (tramo B): un mes con un depósito de IBKR, una orden de Tastytrade de dos patas y un dividendo de IOL en pesos.
const op = (o: object) => ({ currency: 'USD', amount: 0, ...o });
const actividad = (over: object = {}) => ({
  asOf: '2026-12-15T21:00:00Z', scope: 'all', from: '2025-12-22', to: '2026-12-14', warnings: [],
  brokers: [{ id: 'ibkr', name: 'IBKR', status: 'ok', series: [], periods: [], warnings: [], check: { from: '2025-12-19', to: '2026-12-14', brokerTwrPct: 3.82, twrPct: 3.82, ok: true } }],
  series: [{ date: '2026-11-13', valueUsd: 25000, flowUsd: 0 }, { date: '2026-12-04', valueUsd: 27100, flowUsd: 2075 }, { date: '2026-12-14', valueUsd: 27004.68, flowUsd: 0 }],
  periods: [
    { id: 'day', label: 'Hoy', from: '2026-12-13', to: '2026-12-14', startUsd: 27084.81, endUsd: 27004.68, depositsUsd: 0, withdrawalsUsd: 0, gainUsd: -80.13, twrPct: -0.3 },
    { id: 'week', label: 'Semana', from: '2026-12-01', to: '2026-12-14', depositsUsd: 2075, withdrawalsUsd: 0, note: 'sin cierre anterior al período' },
    { id: 'month', label: 'Mes', from: '2026-11-13', to: '2026-12-14', startUsd: 25000, endUsd: 27004.68, depositsUsd: 2075, withdrawalsUsd: 0, gainUsd: -70.32, twrPct: -0.26 },
    { id: 'year', label: 'Año', from: '2026-01-02', to: '2026-12-14', startUsd: 12819.63, endUsd: 27004.68, depositsUsd: 13837.53, withdrawalsUsd: 824.08, gainUsd: 1171.59, twrPct: 8.79, note: 'desde el primer cierre con datos' },
  ],
  operations: [
    { broker: 'ibkr', id: 'C1', kind: 'deposit', date: '2026-12-04', amountUsd: 2075, items: [op({ broker: 'ibkr', id: 'C1', kind: 'deposit', date: '2026-12-04', amount: 2075, description: 'CASH RECEIPTS / ELECTRONIC FUND TRANSFERS' })] },
    { broker: 'tastytrade', id: '77', kind: 'trade', date: '2026-11-20', underlying: 'SPY', amountUsd: -58, items: [
      op({ broker: 'tastytrade', id: '2', kind: 'trade', date: '2026-11-20', at: '2026-11-20T15:31:00Z', symbol: 'SPY   261120P00680000', side: 'sell', quantity: 1, price: 0.72, amount: 72 }),
      op({ broker: 'tastytrade', id: '3', kind: 'trade', date: '2026-11-20', at: '2026-11-20T15:31:00Z', symbol: 'SPY   261120P00700000', side: 'buy', quantity: 1, price: 1.3, amount: -130 })] },
    { broker: 'tastytrade', id: '76', kind: 'trade', date: '2026-11-18', underlying: 'TSLA', amountUsd: -195, items: [
      op({ broker: 'tastytrade', id: '1', kind: 'trade', date: '2026-11-18', symbol: 'TSLA  261218C00390000', side: 'buy', quantity: 3, price: 0.65, amount: -195 })] },
    { broker: 'iol', id: '9:ARS', kind: 'dividend', date: '2026-11-15', underlying: 'GGAL', amountUsd: 6, items: [op({ broker: 'iol', id: '9:ARS', kind: 'dividend', date: '2026-11-15', amount: 9000, currency: 'ARS', underlying: 'GGAL' })] },
    { broker: 'iol', id: '8:ARS', kind: 'deposit', date: '2026-11-01', amountUsd: 1000, items: [op({ broker: 'iol', id: '8:ARS', kind: 'deposit', date: '2026-11-01', amount: 1500000, currency: 'ARS' })] },
  ],
  ...over,
});

beforeEach(() => {
  (fetchActividad as jest.Mock).mockImplementation(() => Promise.resolve(actividad()));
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
  expect(screen.queryByRole('radiogroup', { name: 'Cuenta' })).not.toBeInTheDocument();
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

test('evolución: ganancia sin depósitos, operaciones del período con su tipo y el período elegido', async () => {
  render(<CarteraDetalle onNavigate={jest.fn()}/>);
  const evo = await screen.findByRole('region', { name: 'Evolución' });
  expect(await within(evo).findByText('−70,32 USD')).toBeInTheDocument();          // Mes por defecto
  expect(within(evo).getByText('−0,26 %')).toBeInTheDocument();
  expect(within(evo).getByText('Ganancia · Desde el 13/11')).toBeInTheDocument();
  expect(within(evo).getByText('2.075,00 USD')).toBeInTheDocument();               // depositado, aparte
  const tabla = within(evo).getByRole('table', { name: 'Operaciones del período' });
  expect(within(tabla).getByRole('row', { name: /04\/12.*IBKR.*Depósito.*Cash receipts/ })).toBeInTheDocument();
  expect(within(tabla).getByRole('row', { name: /Tastytrade.*Orden.*SPY 20\/11\/26 Put 680 \/ 700 · 2 patas.*−58,00/ })).toBeInTheDocument();
  expect(within(tabla).getByRole('row', { name: /Compra.*TSLA 18\/12\/26 Call 390 · 3 a 0,65 USD/ })).toBeInTheDocument();  // el contrato, no sólo TSLA
  expect(within(tabla).getByRole('row', { name: /IOL.*Dividendo.*GGAL · \+9\.000,00 ARS/ })).toBeInTheDocument();
  expect(within(tabla).queryByText(/1\.500\.000/)).not.toBeInTheDocument();          // 01/11 queda fuera del mes
  expect(within(evo).getByRole('img', { name: 'Valor de la cartera, Mes' })).toBeInTheDocument();

  fireEvent.click(within(evo).getByRole('radio', { name: 'Hoy' }));
  expect(within(evo).getByText('Ganancia · Del 13/12 al 14/12')).toBeInTheDocument();
  expect(within(evo).queryByRole('img')).not.toBeInTheDocument();                   // dos puntos no son un gráfico
  expect(within(evo).getByText('Sin operaciones en el período.')).toBeInTheDocument();

  // Sin cierre de partida: no hay ganancia (un guion, no un cero), pero el depósito y las operaciones del período sí.
  fireEvent.click(within(evo).getByRole('radio', { name: 'Semana' }));
  expect(within(evo).getByText(/No hay valor de la cartera al inicio del período/)).toBeInTheDocument();
  expect(within(evo).getByTitle('Falta el valor de la cartera al inicio del período')).toHaveTextContent('—');
  expect(within(evo).getByRole('row', { name: /04\/12.*IBKR.*Depósito/ })).toBeInTheDocument();

  fireEvent.click(within(evo).getByRole('radio', { name: 'Año' }));
  expect(within(evo).getByText('+1.171,59 USD')).toBeInTheDocument();
  expect(within(evo).getByText(/se mide desde su primer cierre/)).toBeInTheDocument();
  expect(within(evo).getByRole('row', { name: /IOL.*Depósito.*\+1\.500\.000,00 ARS/ })).toBeInTheDocument();
});

test('evolución: elegir una orden muestra cada pata con hora, cantidad, precio e importe en su moneda; otra vez la cierra', async () => {
  render(<CarteraDetalle onNavigate={jest.fn()}/>);
  const evo = await screen.findByRole('region', { name: 'Evolución' });
  const fila = await within(evo).findByRole('row', { name: /2 patas/ });
  fireEvent.click(fila);
  const detalle = within(evo).getByRole('region', { name: 'Detalle de la operación' });
  expect(within(detalle).getByText('Orden del 20/11 · Tastytrade')).toBeInTheDocument();
  expect(within(detalle).getByRole('row', { name: /SPY 20\/11\/26 Put 680.*Venta.*1.*0,72 USD.*\+72,00 USD/ })).toBeInTheDocument();
  expect(within(detalle).getByRole('row', { name: /SPY 20\/11\/26 Put 700.*Compra.*1.*1,30 USD.*−130,00 USD/ })).toBeInTheDocument();
  fireEvent.click(fila);
  expect(within(evo).queryByRole('region', { name: 'Detalle de la operación' })).not.toBeInTheDocument();
});

test('evolución: si el rendimiento no da el de IBKR o falta un broker, se dice; muchas operaciones, de a 20', async () => {
  const muchas = Array.from({ length: 25 }, (_, i) => ({ broker: 'ibkr', id: `F${i}`, kind: 'fee', date: '2026-12-01', amountUsd: -0.15,
    items: [op({ broker: 'ibkr', id: `F${i}`, kind: 'fee', date: '2026-12-01', amount: -0.15, description: 'PAXOS ACCOUNT MAINTENANCE FEE' })] }));
  (fetchActividad as jest.Mock).mockImplementation(() => Promise.resolve(actividad({
    warnings: ['IOL no respondió: el total no lo incluye.'], operations: muchas,
    brokers: [{ id: 'ibkr', name: 'IBKR', status: 'ok', series: [], periods: [], warnings: [], check: { from: '2025-12-19', to: '2026-12-14', brokerTwrPct: 3.82, twrPct: 4.5, ok: false } }],
  })));
  render(<CarteraDetalle onNavigate={jest.fn()}/>);
  const evo = await screen.findByRole('region', { name: 'Evolución' });
  expect(await within(evo).findByText('IOL no respondió: el total no lo incluye.')).toBeInTheDocument();
  expect(within(evo).getByText('IBKR informa +3,82 % del 19/12 al 14/12; GaleCore calcula +4,50 %.')).toBeInTheDocument();
  const tabla = within(evo).getByRole('table', { name: 'Operaciones del período' });
  expect(within(tabla).getAllByRole('row')).toHaveLength(21);                      // encabezado + 20
  expect(within(tabla).getAllByText('Paxos account maintenance fee')).toHaveLength(20);
  fireEvent.click(within(evo).getByRole('button', { name: 'Ver todas (25)' }));
  expect(within(tabla).getAllByRole('row')).toHaveLength(26);
});

test('evolución: si no se puede leer, lo dice y el resto del detalle sigue', async () => {
  (fetchActividad as jest.Mock).mockRejectedValue(new Error('x'));
  render(<CarteraDetalle onNavigate={jest.fn()}/>);
  expect(await screen.findByText('No se pudo leer la evolución.')).toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'Exposición' })).toBeInTheDocument();
});

// WS-0157 (4.6, 4.4): el rendimiento sin depósitos con su comparación, sus motivos y el MEP dudoso a la vista.
const retorno = (over: object = {}) => ({ id: 'month', from: '2026-11-13', to: '2026-12-14', status: 'ok', reasons: [], twrPct: -0.26, mwrPct: -0.3, benchmark: { symbol: 'SPY', twrPct: 1.2 }, ...over });

test('rendimiento sin depósitos: SPY del mismo período, ponderado por dinero y motivos cuando hay reservas', async () => {
  (fetchActividad as jest.Mock).mockImplementation(() => Promise.resolve(actividad({ returns: [retorno({ status: 'doubtful', reasons: ['El rendimiento no incluye a IOL: no respondió.'] })] })));
  render(<CarteraDetalle onNavigate={jest.fn()}/>);
  const evo = await screen.findByRole('region', { name: 'Evolución' });
  expect(await within(evo).findByText('SPY en el mismo período +1,20 % · Ponderado por dinero −0,30 %')).toBeInTheDocument();
  expect(within(evo).getByText('Con reservas: El rendimiento no incluye a IOL: no respondió.')).toBeInTheDocument();
});

test('sin número: se dice el motivo, desde cuándo sí se puede y no se ve como ganancia', async () => {
  const periods = actividad().periods.map(p => p.id === 'month' ? { ...p, gainUsd: undefined, twrPct: undefined, note: 'IBKR: faltan fotos.' } : p);
  (fetchActividad as jest.Mock).mockImplementation(() => Promise.resolve(actividad({ periods,
    returns: [retorno({ status: 'unavailable', twrPct: undefined, mwrPct: undefined, benchmark: undefined, reasons: ['IBKR: faltan fotos.'], validFrom: '2026-12-01', validTo: '2026-12-14' })] })));
  render(<CarteraDetalle onNavigate={jest.fn()}/>);
  const evo = await screen.findByRole('region', { name: 'Evolución' });
  expect(await within(evo).findByTitle('IBKR: faltan fotos.')).toHaveTextContent('—');
  expect(within(evo).getByText('Se puede medir del 01/12 al 14/12.')).toBeInTheDocument();
  expect(within(evo).queryByText(/SPY en el mismo/)).toBeNull();
});

test('un MEP dudoso se ve junto al valor, con su motivo', async () => {
  (fetchCarteraDetalle as jest.Mock).mockImplementation((scope: string) => Promise.resolve({ ...detalle(scope), totalIsDoubtful: true, fxStatus: 'doubtful', fxNotes: ['Saltó 12 % contra el día anterior.'] }));
  render(<CarteraDetalle onNavigate={jest.fn()}/>);
  expect(await screen.findByText('MEP dudoso: el valor puede no ser correcto. Saltó 12 % contra el día anterior.')).toBeInTheDocument();
});
