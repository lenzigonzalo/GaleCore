import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import apiClient from '../../api/client';
import { useMarketStore } from '../../store/useMarketStore';
import { LabBoard, getPath, resolveQuery } from './LabBoard';
import { QQQ_BOARD } from './labBoardFixture.testutil';

jest.mock('../../api/client', () => ({ __esModule: true, default: { get: jest.fn() } }));
const mockSeries = { setData: jest.fn(), update: jest.fn() };
jest.mock('lightweight-charts', () => ({
  ColorType: { Solid: 'solid' }, CandlestickSeries: 'candles', LineSeries: 'line',
  createChart: jest.fn(),
}));
const get = apiClient.get as jest.Mock;
const createChart = require('lightweight-charts').createChart as jest.Mock;

const strike = (s: number, n: number) => ({ strike: s, netGEX: n });
const GEX = { gex: { global: { callWall: 620, putWall: 600, strikes: [strike(600, -18300), strike(620, 34147.27), strike(610, 21700), strike(615, 12900), strike(605, -9400), strike(590, 1000)] } } };
const CANDLES = { data: [1, 2, 3].map(i => ({ time: 1_700_000_000_000 + i * 86_400_000, open: 600 + i, high: 612 + i, low: 598 + i, close: 610 + i })) };
const VIX = { data: [{ date: '2026-11-30', close: 17.3 }, { date: '2026-12-01', close: 16.68 }] };
const answer = (path: string) => path.includes('Candle') ? CANDLES : path.includes('Gex') ? GEX : VIX;
const text = (b: object = QQQ_BOARD) => JSON.stringify(b);
const market = () => ({ subscribeSymbol: jest.fn(), unsubscribeSymbol: jest.fn() });
const flush = () => act(async () => { await Promise.resolve(); });
const idle = () => waitFor(() => expect(screen.queryAllByText('Cargando…')).toHaveLength(0));

beforeEach(() => {
  jest.clearAllMocks();
  mockSeries.setData = jest.fn(); mockSeries.update = jest.fn();
  createChart.mockImplementation(() => ({ addSeries: () => mockSeries, timeScale: () => ({ fitContent: jest.fn() }), remove: jest.fn() }));
  useMarketStore.setState({ tickers: {} });
  get.mockImplementation(async (path: string) => ({ data: answer(path) }));
});
afterEach(() => { jest.useRealTimers(); delete (document as any).visibilityState; });

test('las 4 piezas de la receta dibujan su forma con el formato de la receta', async () => {
  render(<LabBoard text={text()} market={market()}/>);
  expect(screen.getByRole('heading', { name: 'QQQ' })).toBeInTheDocument();
  const top = screen.getByRole('region', { name: '5 strikes con más gamma' });
  await waitFor(() => expect(within(top).getAllByRole('row')).toHaveLength(6));   // encabezado + 5 con más |gamma neta|
  const rows = within(top).getAllByRole('row');
  expect(rows[1]).toHaveTextContent('620,00+34,1 mil M');
  expect(rows[2]).toHaveTextContent('610,00+21,7 mil M');
  expect(rows[3]).toHaveTextContent('600,00\u221218,3 mil M');
  expect(within(top).queryByText('590,00')).not.toBeInTheDocument();
  const muros = screen.getByRole('region', { name: 'Muros de gamma' });
  expect(await within(muros).findByText('Put wall')).toBeInTheDocument();
  expect(within(muros).getByText('620,00')).toBeInTheDocument();
  const vix = screen.getByRole('region', { name: 'VIX diario' });
  expect(await within(vix).findByText('16,68')).toBeInTheDocument();
  expect(within(vix).getByText('\u22120,62')).toBeInTheDocument();
  expect(within(vix).getByText(/cierre 01\/12/)).toBeInTheDocument();
  const precio = screen.getByRole('region', { name: 'Precio 3 meses' });
  expect(await within(precio).findByText('613,00')).toBeInTheDocument();
  expect(within(precio).getByText('en vivo')).toBeInTheDocument();
  expect(mockSeries.setData).toHaveBeenCalled();
});

test('top y muros comparten un solo pedido de la misma capacidad; -90d llega resuelto a fecha', async () => {
  render(<LabBoard text={text()} market={market()}/>);
  await idle();
  const paths = get.mock.calls.map(c => c[0]);
  expect(paths.filter(p => p === '/App/Gex/Analysis')).toHaveLength(1);
  expect(paths).toHaveLength(3);
  const vix = get.mock.calls.find(c => c[0] === '/Data/Cboe/IndexHistory')!;
  expect(vix[1].params).toEqual({ Index: 'VIX', From: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) });
  const candle = get.mock.calls.find(c => c[0] === '/Data/Tastytrade/MarketData/Candle')!;
  expect(candle[1].params).toMatchObject({ symbol: 'QQQ', interval: '1d', fromTime: vix[1].params.From });
});

test('resolveQuery y getPath: fechas relativas y rutas con índices', () => {
  const now = new Date('2026-12-02T15:00:00Z');
  expect(resolveQuery({ path: '/x', query: { a: '-90d', b: '+60d', c: 'QQQ' }, relative: ['a', 'b'] }, now)).toEqual({ a: '2026-09-03', b: '2027-01-31', c: 'QQQ' });
  expect(getPath({ a: [{ b: 5 }] }, 'a.0.b')).toBe(5);
  expect(getPath({ a: 1 }, 'a.b')).toBeUndefined();
});

test('el error de una pieza no rompe las otras y Reintentar vuelve a pedir', async () => {
  let fail = true;
  get.mockImplementation(async (path: string) => { if (path.includes('Cboe') && fail) throw new Error('caído'); return { data: answer(path) }; });
  render(<LabBoard text={text()} market={market()}/>);
  const vix = screen.getByRole('region', { name: 'VIX diario' });
  expect(await within(vix).findByText('No llegó el dato de GaleCore')).toBeInTheDocument();
  expect(within(vix).getByText(/Reintenta solo a las \d\d:\d\d\./)).toBeInTheDocument();
  expect(await within(screen.getByRole('region', { name: 'Muros de gamma' })).findByText('Put wall')).toBeInTheDocument();
  fail = false;
  fireEvent.click(within(vix).getByRole('button', { name: 'Reintentar' }));
  expect(await within(vix).findByText('16,68')).toBeInTheDocument();
});

test('una forma que no se puede dibujar queda como error de esa pieza', async () => {
  get.mockImplementation(async (path: string) => ({ data: path.includes('Cboe') ? { data: 'no es lista' } : answer(path) }));
  const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
  render(<LabBoard text={text()} market={market()}/>);
  const vix = screen.getByRole('region', { name: 'VIX diario' });
  expect(await within(vix).findByText('No se pudo dibujar esta pieza')).toBeInTheDocument();
  expect(await within(screen.getByRole('region', { name: 'Muros de gamma' })).findByText('Put wall')).toBeInTheDocument();
  quiet.mockRestore();
});

test('releer la receta sin cambios no vuelve a pedir; una pieza nueva sí; las sacadas desaparecen', async () => {
  const m = market();
  const { rerender } = render(<LabBoard text={text()} market={m}/>);
  await idle();
  expect(get).toHaveBeenCalledTimes(3);
  rerender(<LabBoard text={text({ ...QQQ_BOARD })} market={m}/>);
  await flush();
  expect(get).toHaveBeenCalledTimes(3);
  expect(screen.getByRole('region', { name: 'VIX diario' })).toHaveTextContent('16,68');
  const nueva = { id: 'otra', title: 'Otra', shape: 'list', refresh: '5m', rows: 'data', fields: [{ path: 'date' }], request: { path: '/Data/Otra', query: {} } };
  const next = { ...QQQ_BOARD, pieces: [...QQQ_BOARD.pieces.filter(p => p.id !== 'muros'), nueva] };
  rerender(<LabBoard text={text(next)} market={m}/>);
  expect(await screen.findByRole('region', { name: 'Otra' })).toBeInTheDocument();
  await waitFor(() => expect(get).toHaveBeenCalledTimes(4));
  expect(screen.queryByRole('region', { name: 'Muros de gamma' })).not.toBeInTheDocument();
});

test('por tiempo se pide cada refresh, y con la pestaña oculta no', async () => {
  jest.useFakeTimers();
  render(<LabBoard text={text()} market={market()}/>);
  await flush(); await flush();
  expect(get).toHaveBeenCalledTimes(3);
  let visibility = 'hidden';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  await act(async () => { jest.advanceTimersByTime(6 * 60_000); });
  expect(get).toHaveBeenCalledTimes(3);                       // oculta: nada se pide
  visibility = 'visible';
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  await flush();
  expect(get).toHaveBeenCalledTimes(4);                       // al volver venció la gamma (5m): un pedido para top y muros
  await act(async () => { jest.advanceTimersByTime(10_000); });
  expect(get).toHaveBeenCalledTimes(4);                       // el VIX es de 1d y el precio es en vivo: no se piden
});

test('el precio en vivo se suscribe al montar, se baja al desmontar y mueve la última vela', async () => {
  const m = market();
  const { unmount } = render(<LabBoard text={text()} market={m}/>);
  expect(m.subscribeSymbol).toHaveBeenCalledWith('QQQ');
  const precio = screen.getByRole('region', { name: 'Precio 3 meses' });
  await within(precio).findByText('613,00');
  act(() => { useMarketStore.getState().initTicker('QQQ'); useMarketStore.getState().updatePrice('QQQ', { price: 615.5 } as any); });
  expect(await within(precio).findByText('615,50')).toBeInTheDocument();
  await waitFor(() => expect(mockSeries.update).toHaveBeenCalledWith(expect.objectContaining({ close: 615.5, high: 615.5 })));
  unmount();
  expect(m.unsubscribeSymbol).toHaveBeenCalledWith('QQQ');
});

test('Actualizar todo pide de nuevo todas las piezas y relee la receta', async () => {
  const reload = jest.fn();
  render(<LabBoard text={text()} market={market()} onReload={reload}/>);
  await idle();
  fireEvent.click(screen.getByRole('button', { name: 'Actualizar todo' }));
  await waitFor(() => expect(get).toHaveBeenCalledTimes(6));
  expect(reload).toHaveBeenCalled();
});

test('el chip del chat de origen abre ese chat; una receta rota se avisa', () => {
  const open = jest.fn();
  const { rerender } = render(<LabBoard text={text({ ...QQQ_BOARD, from_chat: 'c1' })} market={market()} chats={[{ id: 'c1', title: 'Tablero QQQ' }]} onOpenChat={open}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Tablero QQQ' }));
  expect(open).toHaveBeenCalledWith('c1');
  rerender(<LabBoard text="{no es json" market={market()}/>);
  expect(screen.getByRole('alert')).toHaveTextContent('no se puede leer');
});
