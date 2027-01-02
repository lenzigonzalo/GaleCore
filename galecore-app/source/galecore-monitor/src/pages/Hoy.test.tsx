import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Hoy } from './Hoy';
import { fetchAgenda } from '../api/agenda';
import { fetchMyNews } from '../api/news';
import { fetchArgentinaBoard } from '../api/argentina';
import { exploreApi } from '../api/explore';
import { HoyNoticias } from '../components/hoy/HoyBloques';
import { deskApi } from '../api/desk';
import { fetchSpace } from '../api/space';
import { fetchCartera, fetchEvolucion } from '../api/hoy';
import { fetchMarketDataBatch } from '../api/marketdata';

// Inicio 60/40 (owner 08/12): los casos de la guía §11.1 — varias decisiones suben arriba, datos parciales se nombran.
jest.mock('../api/space', () => ({ __esModule: true, fetchSpace: jest.fn() }));
jest.mock('../api/lab', () => ({ __esModule: true, decideFicha: jest.fn() }));
jest.mock('../api/vigilando', () => ({ __esModule: true, useVigilando: () => ({ items: mockVigiles, reload: mockReload, error: mockVigError, loaded: true }) }));
let mockVigError: string | null = null, mockReload = jest.fn();
let mockVigiles: object[] = [];
jest.mock('../api/marketdata', () => ({ __esModule: true, fetchMarketDataBatch: jest.fn() }));
jest.mock('../api/hoy', () => ({ __esModule: true, ...jest.requireActual('../api/hoy'), fetchCartera: jest.fn(), fetchEvolucion: jest.fn() }));
jest.mock('../api/agenda', () => ({ __esModule: true, fetchAgenda: jest.fn() }));
jest.mock('../api/news', () => ({ __esModule: true, ...jest.requireActual('../api/news'), fetchMyNews: jest.fn() }));
jest.mock('../api/argentina');
jest.mock('../api/explore', () => ({ exploreApi: { reading: jest.fn() } }));
jest.mock('../api/desk', () => ({ __esModule: true, deskApi: { get: jest.fn() } }));
jest.mock('../components/cartera/CarteraDetalle', () => ({ __esModule: true, CarteraDetalle: () => null }));
jest.mock('../components/account/NetLiqChart', () => ({ __esModule: true, NetLiqChart: () => null }));

const ficha = (id: string) => ({ id, estado: 'requiere_decision', decision: '¿Cubrimos ' + id + '?', actualizada: '2026-12-05T10:00:00Z', alternativas: [] });
const agent = { kind: 'agent', key: 'cartera', title: 'cartera', content: JSON.stringify({ name: 'Cartera', fichas: [ficha('a'), ficha('b')] }), format: 'json', visibility: 'private', version: 1, updatedAt: '', owner: '', isOwn: true };

beforeEach(() => {
  (fetchCartera as jest.Mock).mockResolvedValue({ totalUsd: 1000, cashUsd: 250, cashPct: 25, sinDatos: ['IOL'] });
  (fetchEvolucion as jest.Mock).mockResolvedValue({ puntos: [], avisos: [] });
  (fetchAgenda as jest.Mock).mockResolvedValue({ events: [{ id: 'a', name: 'Inflación (CPI)', date: '2027-01-13', time: '08:30' }], errors: [] });
  jest.mocked(exploreApi.reading).mockResolvedValue({
    generatedAt: '2026-12-31T21:00:00Z', dataAt: '2026-12-31T21:00:00Z', session: '2026-12-31',
    exitOn: null, quality: 'con_reservas', headline: 'Bolsa cerrada', detail: '', leading: null,
    leadingSessions: null, week: null, last: null, decider: null, event: null, chain: [], missing: [], assumptions: [],
  });
  jest.mocked(fetchArgentinaBoard).mockResolvedValue({ asOf: '2026-12-31T21:00:00Z', blocks: {} });
  (fetchMyNews as jest.Mock).mockResolvedValue({ items: [{ id: 'n', title: 'Titular', url: 'javascript:alert(1)', publisher: 'Medio', reason: 'Está en tu cartera', publishedAt: '2026-12-28T10:00:00Z' }], missing: ['Yahoo'] });
  (deskApi.get as jest.Mock).mockRejectedValue({ response: { status: 404 } });
  (fetchMarketDataBatch as jest.Mock).mockResolvedValue([]);
});

test('varias decisiones: van arriba, antes de la cartera, y los datos parciales se nombran', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [agent], shared: [] });
  const { container } = render(<Hoy onNavigate={jest.fn()} onAskChat={jest.fn()}/>);
  expect(await screen.findByRole('heading', { name: 'Te pide decisión (2)' })).toBeInTheDocument();
  const decide = container.querySelector('.hoy > .hoy-decide');
  expect(decide).not.toBeNull();
  expect(decide!.compareDocumentPosition(screen.getByRole('region', { name: 'Tu cartera' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(await screen.findByText('Total parcial: sin datos de IOL')).toBeInTheDocument();
  expect(screen.getByText('1.000,00 USD')).toBeInTheDocument();
});

test('sin decisiones: una línea al costado, no un bloque arriba', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [{ ...agent, content: JSON.stringify({ name: 'Cartera', fichas: [] }) }], shared: [] });
  const { container } = render(<Hoy onNavigate={jest.fn()} onAskChat={jest.fn()}/>);
  await waitFor(() => expect(screen.getByText('Nada para decidir')).toBeInTheDocument());
  expect(container.querySelector('.hoy > .hoy-decide')).toBeNull();
  expect(container.querySelector('.hoy-side .hoy-decide')).not.toBeNull();
});

test('muestra la espera vencida de Trade, el próximo evento y el Research diario', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [], shared: [] });
  (deskApi.get as jest.Mock).mockResolvedValue({ capital: { positions: [] }, continuity: { state: 'cambio', title: 'Toca revisar', detail: 'Esperabas al 28 dic.', changes: [] } });
  const open = jest.fn(); render(<Hoy onNavigate={jest.fn()} onAskChat={jest.fn()} onTrade={open}/>);
  fireEvent.click(await screen.findByText('Toca revisar')); expect(open).toHaveBeenCalled();
  expect(await screen.findByText(/13 ene · 08:30 NY/)).toBeInTheDocument();
  expect(await within(screen.getByRole('region', { name: 'Research diario' })).findByText('Bolsa cerrada')).toBeInTheDocument();
});

test('noticias con su motivo; un enlace raro no se puede abrir', async () => {
  render(<HoyNoticias/>);
  expect(await screen.findByText(/Está en tu cartera · Medio/)).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Titular' })).toBeNull(); expect(screen.getByText('Sin respuesta de Yahoo')).toBeInTheDocument();
});
test('una API sin Trade no muestra la tarjeta', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [], shared: [] });
  render(<Hoy onNavigate={jest.fn()} onAskChat={jest.fn()} onTrade={jest.fn()}/>);
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Trade' })).toBeNull());
});

test('sin la carpeta de Trade en el servidor, la tarjeta no aparece; con otro error, lo dice', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [], shared: [] });
  (deskApi.get as jest.Mock).mockRejectedValue({ response: { status: 503, data: { code: 'trade_store_unconfigured' } } });
  const { unmount } = render(<Hoy onNavigate={jest.fn()} onAskChat={jest.fn()} onTrade={jest.fn()}/>);
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Trade' })).toBeNull()); unmount();
  (deskApi.get as jest.Mock).mockRejectedValue({ response: { status: 503 } });
  render(<Hoy onNavigate={jest.fn()} onAskChat={jest.fn()} onTrade={jest.fn()}/>);
  expect(await screen.findByText('No se pudo leer Trade')).toBeInTheDocument();
});

test('Vigilando: una regla atrasada no tapa la falla de un agente', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [], shared: [] });
  mockVigiles = [{ id: 'r', kind: 'rule', status: 'active', health: 'ok', lastAt: '2026-01-05T15:00:00Z' }, { id: 'a', kind: 'agent', status: 'active', health: 'failed', lastAt: '2026-01-06T15:00:00Z' }];
  render(<Hoy onNavigate={jest.fn()} onAskChat={jest.fn()}/>);
  expect(await screen.findByText('Una falló en la última pasada')).toBeInTheDocument();
  expect(screen.getByText(/1 regla: sin revisar desde/)).toBeInTheDocument(); mockVigiles = [];
});

// WS-0157 (H2): una lectura que falla se dice y se puede reintentar; nunca se muestra como «no hay nada».
test('si no se leen las piezas, no dice que no hay agentes ni decisiones: dice que falló y reintenta', async () => {
  (fetchSpace as jest.Mock).mockRejectedValueOnce(new Error('caída')).mockResolvedValue({ items: [agent], shared: [] });
  render(<Hoy onNavigate={jest.fn()} onAskChat={jest.fn()}/>);
  const decide = await screen.findByRole('region', { name: 'Te pide decisión' });
  expect(await within(decide).findByText('No se pudieron leer las decisiones pendientes')).toBeInTheDocument();
  expect(screen.queryByText(/Activá Cartera|Nada para decidir/)).toBeNull();
  fireEvent.click(within(decide).getByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByRole('heading', { name: 'Te pide decisión (2)' })).toBeInTheDocument();
});

test('cartera, evolución, Trade, Research y agenda que fallan ofrecen reintentar y se recuperan', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [], shared: [] });
  (fetchCartera as jest.Mock).mockRejectedValueOnce(new Error('x'));
  (fetchEvolucion as jest.Mock).mockRejectedValueOnce(new Error('x'));
  jest.mocked(exploreApi.reading).mockRejectedValueOnce(new Error('x'));
  (fetchAgenda as jest.Mock).mockRejectedValueOnce(new Error('x'));
  (deskApi.get as jest.Mock).mockRejectedValueOnce({ response: { status: 500 } }).mockResolvedValue({ capital: { positions: [] }, continuity: { state: 'libre', title: '', detail: '', changes: [] } });
  render(<Hoy onNavigate={jest.fn()} onAskChat={jest.fn()} onTrade={jest.fn()}/>);
  const retry = async (region: string, text: string) => {
    const r = screen.getByRole('region', { name: region });
    expect(await within(r).findByText(text)).toBeInTheDocument();
    fireEvent.click(within(within(r).getByText(text).closest('p')!).getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(within(screen.getByRole('region', { name: region })).queryByText(text)).toBeNull());
  };
  await retry('Tu cartera', 'No se pudo leer la cartera');
  await retry('Tu cartera', 'No se pudo leer la evolución');
  await retry('Trade', 'No se pudo leer Trade');
  await retry('Research diario', 'No se pudo actualizar Mundo');
  await retry('Próximos eventos', 'No se pudo leer la agenda');
  expect(screen.getByText('1.000,00 USD')).toBeInTheDocument();
});

test('noticias: si ninguna fuente respondió, es un error y no «nada»', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [], shared: [] });
  (fetchMyNews as jest.Mock).mockResolvedValue({ items: [], missing: ['Yahoo', 'Finnhub'], none: true });
  render(<HoyNoticias/>);
  expect(await screen.findByText('No se pudieron leer las noticias')).toBeInTheDocument();
  expect(screen.queryByText(/Sin noticias|Nada en las fuentes/)).toBeNull();
});

test('Vigilando sin lectura no dice «nada activo»; con dato anterior lo muestra y avisa', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [], shared: [] });
  const reload = jest.fn();
  mockVigError = 'lectura';
  mockReload = reload;
  const first = render(<Hoy onNavigate={jest.fn()} onAskChat={jest.fn()}/>);
  const vig = () => screen.getByRole('region', { name: 'Vigilando' });
  expect(await within(vig()).findByText('No se pudo leer lo que se vigila')).toBeInTheDocument();
  expect(within(vig()).queryByText(/Nada activo/)).toBeNull();
  fireEvent.click(within(vig()).getByRole('button', { name: 'Reintentar' })); expect(reload).toHaveBeenCalled();
  first.unmount();
  mockVigiles = [{ id: 'r', kind: 'rule', status: 'active', health: 'ok', lastAt: '2026-01-05T15:00:00Z' }];
  render(<Hoy onNavigate={jest.fn()} onAskChat={jest.fn()}/>);
  expect(within(vig()).getByText('1 regla activa')).toBeInTheDocument();
  expect(within(vig()).getByText('No se pudo actualizar lo que se vigila: es la lectura anterior')).toBeInTheDocument();
  mockVigiles = []; mockVigError = null; mockReload = jest.fn();
});

test('cartera con un cierre viejo o sin brokers: lo dice', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [], shared: [] });
  (fetchCartera as jest.Mock).mockResolvedValue({ totalUsd: null, cashUsd: null, cashPct: null, sinDatos: ['IOL'] });
  const first = render(<Hoy onNavigate={jest.fn()} onAskChat={jest.fn()}/>);
  expect(await screen.findByText('No se pudo leer la cartera')).toBeInTheDocument(); first.unmount();
  const real = jest.requireActual('../api/hoy') as typeof import('../api/hoy');
  (fetchCartera as jest.Mock).mockResolvedValue(real.carteraDe({ totalUsd: 1000, gaps: [{ name: 'IBKR', kind: 'stale', lastGoodDate: '2026-12-22' }] } as never));
  render(<Hoy onNavigate={jest.fn()} onAskChat={jest.fn()}/>);
  expect(await screen.findByText('Incluye un cierre viejo: IBKR del 22/12')).toBeInTheDocument();
});

// WS-0157 (4.6, 4.4): un depósito no se ve como ganancia y un MEP dudoso se dice.
test('el mes se lee con su rendimiento sin depósitos; sin número, el motivo', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [], shared: [] });
  const puntos = [{ date: '2026-11-30', totalUsd: 1000 }, { date: '2026-12-28', totalUsd: 2000 }];
  (fetchEvolucion as jest.Mock).mockResolvedValue({ puntos, avisos: [], mes: { from: '2026-11-30', to: '2026-12-28', status: 'ok', reasons: [], gainUsd: -10, twrPct: -1, spyPct: 2 } });
  const first = render(<Hoy onNavigate={jest.fn()} onAskChat={jest.fn()}/>);
  expect(await screen.findByText('Mes, sin depósitos ni retiros: −1,00 % · SPY +2,00 %')).toBeInTheDocument();
  first.unmount();
  (fetchEvolucion as jest.Mock).mockResolvedValue({ puntos, avisos: [], mes: { from: '2026-11-30', to: '2026-12-28', status: 'unavailable', reasons: ['Falta la historia de IOL.'] } });
  render(<Hoy onNavigate={jest.fn()} onAskChat={jest.fn()}/>);
  expect(await screen.findByText('Sin rendimiento del mes: Falta la historia de IOL.')).toBeInTheDocument();
});

test('MEP dudoso: se dice en Inicio con el total al último MEP sano', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [], shared: [] });
  (fetchCartera as jest.Mock).mockResolvedValue({ totalUsd: 1000, cashUsd: null, cashPct: null, sinDatos: [], mepDudoso: { motivo: 'Saltó 12 %.', totalSano: 950 } });
  render(<Hoy onNavigate={jest.fn()} onAskChat={jest.fn()}/>);
  expect(await screen.findByText('MEP dudoso: el total puede no ser correcto. Saltó 12 %. Con el último MEP sano: 950,00 USD')).toBeInTheDocument();
});


test('un broker caído se rotula como total parcial y lleva a Brokers', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [], shared: [] });
  const brokers = jest.fn();
  render(<Hoy onNavigate={jest.fn()} onAskChat={jest.fn()} onBrokers={brokers}/>);
  const card = screen.getByRole('region', { name: 'Tu cartera' });
  fireEvent.click(await within(card).findByRole('button', { name: 'Revisar en Brokers' }));
  expect(brokers).toHaveBeenCalled();
});
