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
  localStorage.clear(); resetFichas(); useMesaStore.getState().reset(); useMesaStore.getState().setAmbito('global'); useMesaStore.getState().setSideOpen(true);
  mockExposicion.mockResolvedValue({ underlying: 'SPY', totalUsd: 9000, pctOfPortfolio: 45, portfolioUsd: 20000,
    rows: [{ broker: 'ibkr', symbol: 'SPY', type: 'STK', method: 'valor', exposureUsd: 8000 }], missing: [], notes: [] });
});

test('la Mesa muestra los asuntos con la propuesta a la vista, lo que hay para retomar, y abre la decisión por su id', async () => {
  const w = renderMesa();
  expect(await screen.findByText('Hace falta una segunda foto')).toBeInTheDocument();
  expect(screen.getByText('Semis vs S&P')).toBeInTheDocument();
  const asunto = await screen.findByRole('button', { name: /Qué hacemos con la caja sin plan/ });
  expect(within(asunto).getByText(/Propuesta: Comprar USD 2\.000 de SPY — La caja pesa 30 %/)).toBeInTheDocument();
  fireEvent.click(asunto);
  expect(w.openDecision).toHaveBeenCalledWith('f1');
});

test('elegir una posición abre su detalle al costado; Preguntar lleva al chat con el ámbito y la posición como referencias', async () => {
  renderMesa();
  const filas = await screen.findAllByRole('row', { name: /SPY/ });
  fireEvent.click(filas[0]);
  expect(screen.getByRole('tab', { name: 'Detalle' })).toHaveAttribute('aria-selected', 'true');
  const detalle = screen.getByRole('tabpanel');
  expect(within(detalle).getByText('IBKR')).toBeInTheDocument();
  expect(within(detalle).getByText('IOL')).toBeInTheDocument();
  expect(await within(detalle).findByText(/45,0 %/)).toBeInTheDocument();
  expect(within(detalle).getByText('Sin motivo registrado.')).toBeInTheDocument();
  fireEvent.click(within(detalle).getByRole('button', { name: /Preguntar/ }));
  expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
  const chat = screen.getByLabelText('chat de la mesa');
  expect(within(chat).getByRole('button', { name: 'Global' })).toBeInTheDocument();
  fireEvent.click(within(chat).getByRole('button', { name: 'SPY' }));
  expect(within(chat).queryByRole('button', { name: 'SPY' })).not.toBeInTheDocument();
});

test('la distribución filtra la tabla y el ámbito Exterior pesa sobre su subtotal', async () => {
  renderMesa();
  await screen.findAllByRole('row', { name: /SPY/ });
  fireEvent.click(screen.getByRole('button', { name: /CEDEAR/ }));
  expect(screen.getAllByRole('row', { name: /SPY/ })).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: /CEDEAR/ }));
  fireEvent.click(screen.getByRole('radio', { name: 'Exterior' }));
  expect(screen.getByText('Subtotal Exterior')).toBeInTheDocument();
  expect(screen.queryByText('Cedear SPY')).not.toBeInTheDocument();
});

test('una cuenta muestra su resumen (no sólo Tastytrade) y filtra la tabla', async () => {
  renderMesa();
  await screen.findAllByRole('row', { name: /SPY/ });
  fireEvent.click(screen.getByRole('button', { name: /^IOL/ }));
  expect(screen.getByRole('tab', { name: 'Detalle' })).toHaveAttribute('aria-selected', 'true');
  const panel = screen.getByRole('tabpanel');
  expect(within(panel).getByRole('heading', { name: 'IOL' })).toBeInTheDocument();
  expect(within(panel).getByText('Posiciones · 1')).toBeInTheDocument();
  expect(screen.getAllByRole('row', { name: /SPY/ })).toHaveLength(1);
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
