import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { Mesa } from './Mesa';
import { DecisionTab } from './DecisionTab';
import { MesaContext, MesaWork } from './MesaLayout';
import { resetFichas } from './useFichas';
import { useMesaStore } from '../../store/useMesaStore';
import { decideFicha } from '../../api/lab';

const mockFicha = {
  id: 'f1', estado: 'requiere_decision', actualizada: new Date().toISOString(), decision: '¿Qué hacemos con la caja sin plan?',
  alternativas: [{ titulo: 'Comprar USD 2.000 de SPY', revisar_si: 'SPY pasa 50 %' }, { titulo: 'Comprar USD 7.000 de QQQ' }],
  propuesta: { opcion: 1, por_que: 'La caja pesa 30 %', resigna: 'Sube SPY a 50 %', elegiria_otra_si: 'Necesitás la plata' },
  impactos: [
    { plan: 'Mantener', caja_usd: 6000, caja_pct: 30, spy_pct: 40, spy_menos10_usd: -800, viable: true },
    { plan: 'Comprar USD 2.000 de SPY', caja_usd: 4000, caja_pct: 20, spy_pct: 50, spy_menos10_usd: -1000, viable: true },
    { plan: 'Comprar USD 7.000 de QQQ', caja_usd: 6000, caja_pct: 30, spy_pct: 40, spy_menos10_usd: -800, viable: false, nota: 'no alcanza la caja' }],
};
jest.mock('../../api/space', () => ({ fetchSpace: () => Promise.resolve({ items: [
  { kind: 'agent', key: 'cartera', content: JSON.stringify({ name: 'cartera', fichas: [mockFicha] }) }] }) }));
jest.mock('../../api/lab', () => ({ decideFicha: jest.fn() }));
jest.mock('../../api/vigilando', () => ({ useVigilando: () => ({ items: [] }) }));
const mockExposicion = jest.fn();
jest.mock('../../api/hoy', () => ({ ...jest.requireActual('../../api/hoy'),
  fetchCartera: () => Promise.resolve({ totalUsd: 20000, cashUsd: 6000, cashPct: 30, sinDatos: [],
    brokers: [{ id: 'ibkr', name: 'IBKR', status: 'ok', totalUsd: 14000 }, { id: 'iol', name: 'IOL', status: 'ok', totalUsd: 6000 }],
    positions: [{ broker: 'ibkr', symbol: 'SPY', description: 'SPDR S&P 500', type: 'STK', quantity: 10, marketValueUsd: 8000, pnlUsd: 100 },
      { broker: 'iol', symbol: 'SPY', description: 'Cedear SPY', type: 'CEDEARS', quantity: 50, marketValueUsd: 1000, pnlUsd: 20 }],
    cash: [{ broker: 'ibkr', currency: 'USD', amountUsd: 6000 }] }),
  fetchExposicion: (...a: unknown[]) => mockExposicion(...a),
  fetchCambios: () => Promise.resolve({ changes: [], note: 'Hace falta una segunda foto' }) }));

const work = (): MesaWork => ({
  renderChat: ({ refs, onRemoveRef }) => <div aria-label="chat de la mesa">{refs.map(r => <button key={r.id} onClick={() => onRemoveRef(r.id)}>{r.label}</button>)}</div>,
  openChatTab: jest.fn(), openChart: jest.fn(), renderChart: () => null, openDecision: jest.fn(), openChat: jest.fn(), openAgentes: jest.fn(),
  recientes: [{ id: 'c1', project: 'semis', projectName: 'Semis', title: 'Semis vs S&P', at: Date.now() - 60_000 }],
});
const renderMesa = (w = work()) => { render(<MesaContext.Provider value={w}><Mesa/></MesaContext.Provider>); return w; };

beforeEach(() => {
  localStorage.clear(); resetFichas(); useMesaStore.getState().reset(); useMesaStore.getState().setAmbito('global'); 
  mockExposicion.mockResolvedValue({ underlying: 'SPY', totalUsd: 9000, pctOfPortfolio: 45, portfolioUsd: 20000,
    rows: [{ broker: 'ibkr', symbol: 'SPY', type: 'STK', method: 'valor', exposureUsd: 8000 }], missing: [], notes: [] });
});

test('Inicio muestra lo pendiente de decidir arriba y lo abre por su id; sin panel fijo', async () => {
  const w = renderMesa();
  const asunto = await screen.findByRole('button', { name: /Qué hacemos con la caja sin plan/ });
  expect(screen.queryByRole('tab', { name: 'Detalle' })).not.toBeInTheDocument();
  fireEvent.click(asunto);
  expect(w.openDecision).toHaveBeenCalledWith('f1');
});

test('elegir una posición abre su detalle a pedido, sin tocar Mercado; Preguntar lleva al chat con las referencias', async () => {
  const w = renderMesa();
  const filas = await screen.findAllByRole('row', { name: /SPY/ });
  fireEvent.click(filas[0]);
  expect(screen.getByRole('tab', { name: 'Detalle' })).toHaveAttribute('aria-selected', 'true');
  const detalle = screen.getByRole('tabpanel');
  expect(within(detalle).getByText('IBKR')).toBeInTheDocument();
  expect(within(detalle).getByText('IOL')).toBeInTheDocument();
  expect(await within(detalle).findByText(/45,0 %/)).toBeInTheDocument();
  expect(within(detalle).queryByText('Sin motivo registrado.')).not.toBeInTheDocument();
  expect(w.openChart).not.toHaveBeenCalled();
  fireEvent.click(within(detalle).getByRole('button', { name: /Preguntar/ }));
  expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
  const chat = screen.getByLabelText('chat de la mesa');
  expect(within(chat).getByRole('button', { name: 'Todas las cuentas' })).toBeInTheDocument();
  fireEvent.click(within(chat).getByRole('button', { name: 'SPY' }));
  expect(within(chat).queryByRole('button', { name: 'SPY' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar el panel' }));
  expect(screen.queryByRole('tab', { name: 'Chat' })).not.toBeInTheDocument();
});

test('las cuentas son pestañas con su patrimonio: elegir una filtra la tabla y los pesos son sobre esa cuenta', async () => {
  renderMesa();
  await screen.findAllByRole('row', { name: /SPY/ });
  expect(screen.getByRole('tab', { name: /Todos/ })).toHaveAttribute('aria-selected', 'true');
  fireEvent.click(screen.getByRole('tab', { name: /^IOL/ }));
  expect(screen.getByRole('tab', { name: /^IOL/ })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getAllByRole('row', { name: /SPY/ })).toHaveLength(1);
  expect(screen.getByRole('row', { name: /Cedear SPY/ })).toHaveTextContent('16,7 %');
  expect(screen.queryByRole('columnheader', { name: 'Cuenta' })).not.toBeInTheDocument();
  expect(screen.queryByText('Caja')).not.toBeInTheDocument();
  expect(screen.queryByText('Mayor tenencia')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: /Todos/ }));
  expect(screen.getAllByRole('row', { name: /SPY/ })).toHaveLength(2);
});

test('la decisión no elige por el trader: marca la propuesta, nada preseleccionado, y mantener también se registra', async () => {
  (decideFicha as jest.Mock).mockResolvedValue({});
  render(<MesaContext.Provider value={work()}><DecisionTab id="f1" onBack={jest.fn()}/></MesaContext.Provider>);
  expect(await screen.findByText(/Propuesta: Comprar USD 2\.000 de SPY/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Elegí un plan para registrar' })).toBeDisabled();
  const rows = screen.getAllByRole('row').slice(1);
  expect(rows.map(r => within(r).getAllByRole('cell')[0].textContent)).toEqual(
    ['Mantener', 'Comprar USD 2.000 de SPYpropuesta', 'Comprar USD 7.000 de QQQno alcanza la caja']);
  fireEvent.click(rows[2]);
  expect(screen.getByRole('button', { name: /Registrar/ })).toBeDisabled();
  fireEvent.click(rows[0]);
  fireEvent.click(screen.getByRole('button', { name: 'Registrar «Mantener»' }));
  await waitFor(() => expect(decideFicha).toHaveBeenCalledWith('f1', 'no_tocar', 'Mantener'));
  expect(await screen.findByText('Registrado: Mantener')).toBeInTheDocument();
});

test('una decisión que ya no está pendiente lo dice en vez de quedar en blanco', async () => {
  render(<DecisionTab id="otra" onBack={jest.fn()}/>);
  expect(await screen.findByText('Esta decisión ya no está pendiente.')).toBeInTheDocument();
});
