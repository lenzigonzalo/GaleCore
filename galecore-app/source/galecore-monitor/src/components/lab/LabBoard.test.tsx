import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import apiClient from '../../api/client';
import { useMarketStore } from '../../store/useMarketStore';
import { applyBoard, fetchBoardLibrary } from '../../api/lab';
import { dataTime, downWhy, LabBoard, getPath, layoutOf, minSize, resolveQuery } from './LabBoard';
import type { BoardPiece } from './LabBoard';
import { QQQ_BOARD } from './labBoardFixture.testutil';

jest.mock('../../api/client', () => ({ __esModule: true, default: { get: jest.fn() } }));
jest.mock('../../api/lab', () => ({ __esModule: true, applyBoard: jest.fn(), fetchBoardLibrary: jest.fn() }));
// La grilla real mide con el DOM y arrastra con el mouse: acá se captura lo que recibe y se dispara lo que ella avisaría.
const mockGrid: { props: any } = { props: null };
jest.mock('react-grid-layout', () => ({
  __esModule: true, verticalCompactor: {},
  GridLayout: (props: any) => { mockGrid.props = props; return require('react').createElement('div', { 'data-testid': 'grid' }, props.children); },
}));
const apply = applyBoard as jest.Mock, library = fetchBoardLibrary as jest.Mock;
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
  expect(within(vix).getByText('GaleCore no respondió (sin conexión o se cortó).')).toBeInTheDocument();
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
  expect(within(vix).getByText('El dato no trae la lista que esta pieza usa.')).toBeInTheDocument();
  expect(within(vix).getByText('Pedile al chat que la corrija.')).toBeInTheDocument();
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

const cell = (id: string) => mockGrid.props.layout.find((c: { i: string }) => c.i === id);
const dropped = (...changes: Record<string, number | string>[]) => mockGrid.props.layout.map((c: { i: string }) => ({ ...c, ...(changes.find(x => x.i === c.i) || {}) }));

test('las piezas sin posición se ubican por defecto al final y los mínimos son los del harness', () => {
  const layout = layoutOf(QQQ_BOARD.pieces as any);
  expect(layout.precio).toEqual({ x: 0, y: 0, w: 12, h: 4 });
  expect(layout.top).toEqual({ x: 0, y: 4, w: 6, h: 4 });
  expect(layout.muros).toEqual({ x: 6, y: 4, w: 6, h: 3 });
  expect(layout.vix).toEqual({ x: 0, y: 8, w: 6, h: 3 });
  expect(minSize({ shape: 'candles' })).toEqual([6, 3]);
  expect(minSize({ shape: 'numbers', fields: [{ path: 'a' }, { path: 'b' }, { path: 'c' }] })).toEqual([5, 2]);
  expect(minSize({ shape: 'table' })).toEqual([4, 4]);
  expect(minSize({ shape: 'otra' })).toEqual([3, 2]);
  expect(minSize({ shape: 'vega', spec: { layer: [{ mark: { type: 'text' } }, { mark: 'text' }] } })).toEqual([2, 2]);
  expect(minSize({ shape: 'vega', spec: { mark: 'line' } })).toEqual([4, 3]);
});

test('soltar guarda con una sola llamada layout con todas las que cambiaron; después relee la receta', async () => {
  apply.mockResolvedValue({ ok: true, applied: [{}], failed: [] });
  const reload = jest.fn();
  render(<LabBoard text={text()} project="mercado" name="qqq" market={market()} onReload={reload}/>);
  await idle();
  act(() => mockGrid.props.onDragStop(dropped({ i: 'vix', x: 6, y: 4 }, { i: 'muros', x: 6, y: 7 })));
  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply).toHaveBeenCalledWith('mercado', 'qqq', [{ op: 'layout', items: [{ id: 'muros', x: 6, y: 7, w: 6, h: 3 }, { id: 'vix', x: 6, y: 4, w: 6, h: 3 }] }]);
  expect(cell('vix')).toMatchObject({ x: 6, y: 4 });            // optimista: ya se ve ahí
  await waitFor(() => expect(reload).toHaveBeenCalled());
  act(() => mockGrid.props.onDragStop(mockGrid.props.layout));   // sin cambios: no se guarda
  expect(apply).toHaveBeenCalledTimes(1);
});

test('quitar una pieza a mano: × y confirmar; una sola llamada remove y después relee la receta', async () => {
  apply.mockResolvedValue({ ok: true, applied: [{}], failed: [] });
  const reload = jest.fn();
  render(<LabBoard text={text()} project="mercado" name="qqq" market={market()} onReload={reload}/>);
  await idle();
  fireEvent.click(screen.getByRole('button', { name: 'Quitar VIX diario' }));
  expect(apply).not.toHaveBeenCalled();                              // el primer clic sólo pide confirmar
  fireEvent.click(screen.getByRole('button', { name: 'Quitar' }));
  expect(apply).toHaveBeenCalledWith('mercado', 'qqq', [{ op: 'remove', id: 'vix' }]);
  await waitFor(() => expect(reload).toHaveBeenCalled());
});

test('sin proyecto ni nombre (sólo lectura) no hay × para quitar', async () => {
  render(<LabBoard text={text()} market={market()}/>);
  await idle();
  expect(screen.queryByRole('button', { name: 'Quitar VIX diario' })).not.toBeInTheDocument();
});

test('si guardar falla vuelve a la posición anterior y avisa en una línea', async () => {
  apply.mockResolvedValue({ ok: false, applied: [], failed: [{ i: 0, op: 'layout', error: 'invalid_layout', message: 'mínimo 4×4 para tabla (pediste 3×2)' }] });
  const reload = jest.fn();
  render(<LabBoard text={text()} project="mercado" name="qqq" market={market()} onReload={reload}/>);
  await idle();
  act(() => mockGrid.props.onResizeStop(dropped({ i: 'top', w: 3, h: 2 })));
  expect(await screen.findByRole('alert')).toHaveTextContent('mínimo 4×4 para tabla');
  expect(cell('top')).toMatchObject({ w: 6, h: 4 });
  expect(reload).not.toHaveBeenCalled();
  apply.mockRejectedValue(new Error('El Lab no responde'));
  act(() => mockGrid.props.onDragStop(dropped({ i: 'vix', x: 6, y: 0 })));
  expect(await screen.findByText('El Lab no responde')).toBeInTheDocument();
  expect(cell('vix')).toMatchObject({ x: 0, y: 8 });
});

const LIB = {
  groups: [{ key: 'precio', label: 'Precio y volatilidad', pieces: [
    { key: 'velas', label: 'Velas diarias', what: 'Velas diarias de {symbol}, 3 meses', needs_symbol: true, piece: { id: 'velas-{symbol}', shape: 'candles' } },
    { key: 'vix', label: 'VIX diario', what: 'Cierre diario del VIX', needs_symbol: false, piece: { id: 'vix', shape: 'line' } },
  ] }],
  templates: [{ key: 'gamma', label: 'Gamma de un símbolo', pieces: ['velas', 'vix'] }],
};

test('＋ Pieza lista la biblioteca con el símbolo del tablero; agregar manda add_library y marca las que ya están', async () => {
  library.mockResolvedValue(LIB);
  apply.mockResolvedValue({ ok: true, applied: [{}], failed: [] });
  const reload = jest.fn();
  render(<LabBoard text={text()} project="mercado" name="qqq" market={market()} onReload={reload}/>);
  fireEvent.click(screen.getByRole('button', { name: '＋ Pieza' }));
  const panel = await screen.findByRole('complementary', { name: 'Agregar una pieza' });
  expect(within(panel).getByLabelText('Símbolo')).toHaveValue('QQQ');
  expect(await within(panel).findByText('Velas diarias de QQQ, 3 meses')).toBeInTheDocument();
  expect(within(panel).getByText('Pedíselo al chat')).toBeInTheDocument();
  expect(within(panel).queryByRole('button', { name: /Cierre diario del VIX/ })).not.toBeInTheDocument();   // el VIX ya está en el tablero: sin botón
  fireEvent.click(within(panel).getByRole('button', { name: /Velas diarias de QQQ/ }));
  await waitFor(() => expect(apply).toHaveBeenCalledWith('mercado', 'qqq', [{ op: 'add_library', key: 'velas', symbol: 'QQQ' }]));
  await waitFor(() => expect(reload).toHaveBeenCalled());
  expect(screen.queryByRole('complementary', { name: 'Agregar una pieza' })).not.toBeInTheDocument();
});

test('una plantilla agrega todas sus piezas en un solo pedido; un error queda en el panel', async () => {
  library.mockResolvedValue({ ...LIB, groups: [{ ...LIB.groups[0], pieces: [LIB.groups[0].pieces[0], { ...LIB.groups[0].pieces[1], piece: { id: 'vix9d', shape: 'line' } }] }] });
  apply.mockResolvedValue({ ok: false, applied: [], failed: [{ i: 0, op: 'add_library', error: 'unknown_capability', message: 'GaleCore no tiene eso' }] });
  render(<LabBoard text={text()} project="mercado" name="qqq" market={market()}/>);
  fireEvent.click(screen.getByRole('button', { name: '＋ Pieza' }));
  fireEvent.click(await screen.findByRole('button', { name: /Gamma de un símbolo/ }));
  await waitFor(() => expect(apply).toHaveBeenCalledWith('mercado', 'qqq', [{ op: 'add_library', key: 'velas', symbol: 'QQQ' }, { op: 'add_library', key: 'vix' }]));
  expect(await screen.findByText('GaleCore no tiene eso')).toBeInTheDocument();
  expect(screen.getByRole('complementary', { name: 'Agregar una pieza' })).toBeInTheDocument();
});

test('Pedíselo al chat abre el chat del que salió el tablero', async () => {
  library.mockResolvedValue(LIB);
  const open = jest.fn();
  render(<LabBoard text={text({ ...QQQ_BOARD, from_chat: 'c1' })} project="mercado" name="qqq" market={market()} chats={[{ id: 'c1', title: 'Tablero QQQ' }]} onOpenChat={open}/>);
  fireEvent.click(screen.getByRole('button', { name: '＋ Pieza' }));
  fireEvent.click(await screen.findByRole('button', { name: /Pedíselo al chat/ }));
  expect(open).toHaveBeenCalledWith('c1');
});

test('al pasar el mouse por el estado se ve de dónde sale el dato y cuándo se actualiza', async () => {
  const info = { what: 'GEX de QQQ, calculado por GaleCore', origin: 'cadena de opciones de Tastytrade', refresh: 'cada 5 min' };
  const board = { ...QQQ_BOARD, pieces: QQQ_BOARD.pieces.map(p => p.id === 'muros' ? { ...p, info } : p) };
  render(<LabBoard text={text(board)} market={market()}/>);
  const muros = screen.getByRole('region', { name: 'Muros de gamma' });
  await within(muros).findByText('Put wall');
  fireEvent.mouseEnter(within(muros).getByTestId('lb-status'));
  const tip = await screen.findByRole('tooltip');
  expect(tip).toHaveTextContent('DatoGEX de QQQ, calculado por GaleCore');
  expect(tip).toHaveTextContent('Origencadena de opciones de Tastytrade');
  expect(tip).toHaveTextContent('Se actualizacada 5 min');
  expect(tip).toHaveTextContent(/Próxima\d\d:\d\d/);
  fireEvent.mouseLeave(within(muros).getByTestId('lb-status'));
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
});

test('una receta sin info muestra sólo cuándo se actualiza y la próxima', async () => {
  render(<LabBoard text={text()} market={market()}/>);
  const vix = screen.getByRole('region', { name: 'VIX diario' });
  await within(vix).findByText('16,68');
  fireEvent.mouseEnter(within(vix).getByTestId('lb-status'));
  const tip = await screen.findByRole('tooltip');
  expect(tip).toHaveTextContent('Se actualizauna vez al día');
  expect(tip).not.toHaveTextContent('Origen');
  expect(tip).not.toHaveTextContent('Dato');
});

test('dataTime: la hora del dato de GaleCore (sólo hora + día de retrievedAt, fecha, o nada)', () => {
  expect(dataTime({ asOf: '12:27:11', retrievedAt: '2026-12-04T15:39:21Z' })).toMatch(/^04\/12 12:27$/);
  expect(dataTime([{ asOf: '2026-12-01' }, {}])).toBe('01/12');
  expect(dataTime({ data: [] })).toBe('');
});

test('una receta con una ruta que no es de GaleCore no pide nada y lo dice', async () => {
  const outside = JSON.parse(text().replace('/Data/Cboe/IndexHistory', 'https://otro.sitio/robar'));
  render(<LabBoard text={JSON.stringify(outside)} market={market()}/>);
  const vix = screen.getByRole('region', { name: 'VIX diario' });
  expect(await within(vix).findByText('La pieza pide un dato que no es de GaleCore.')).toBeInTheDocument();
  expect(get.mock.calls.some(c => String(c[0]).startsWith('http'))).toBe(false);
});

test('downWhy: un bloque caído (INDEC 521) se nombra; uno que respondió no', () => {
  const data = { blocks: { balanza: { ok: false, error: 'indec: respondió 521', data: null }, tasas: { ok: true, data: [{ last: 30 }] } } };
  const piece = (path: string) => ({ id: 'x', title: 'x', shape: 'numbers', fields: [{ path }], request: { path: '/App/Macro/Argentina' }, refresh: '15m' }) as unknown as BoardPiece;
  expect(downWhy(piece('blocks.balanza.data.0.last'), data)).toBe('INDEC no responde (respondió 521)');
  expect(downWhy(piece('blocks.tasas.data.0.last'), data)).toBe('');
});
