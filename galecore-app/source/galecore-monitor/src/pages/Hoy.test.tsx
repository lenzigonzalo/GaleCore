import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Hoy } from './Hoy';
import { fetchAgenda } from '../api/agenda';
import { fetchMyNews } from '../api/news';
import { deskApi } from '../api/desk';
import { fetchSpace } from '../api/space';
import { fetchCartera, fetchEvolucion } from '../api/hoy';
import { fetchMarketDataBatch } from '../api/marketdata';

// Inicio 60/40 (owner 08/12): los casos de la guía §11.1 — varias decisiones suben arriba, datos parciales se nombran.
jest.mock('../api/space', () => ({ __esModule: true, fetchSpace: jest.fn() }));
jest.mock('../api/lab', () => ({ __esModule: true, decideFicha: jest.fn() }));
jest.mock('../api/vigilando', () => ({ __esModule: true, useVigilando: () => ({ items: mockVigiles, reload: jest.fn() }) }));
let mockVigiles: object[] = [];
jest.mock('../api/marketdata', () => ({ __esModule: true, fetchMarketDataBatch: jest.fn() }));
jest.mock('../api/hoy', () => ({ __esModule: true, ...jest.requireActual('../api/hoy'), fetchCartera: jest.fn(), fetchEvolucion: jest.fn() }));
jest.mock('../api/agenda', () => ({ __esModule: true, fetchAgenda: jest.fn() }));
jest.mock('../api/news', () => ({ __esModule: true, ...jest.requireActual('../api/news'), fetchMyNews: jest.fn() }));
jest.mock('../api/desk', () => ({ __esModule: true, deskApi: { get: jest.fn() } }));
jest.mock('../components/cartera/CarteraDetalle', () => ({ __esModule: true, CarteraDetalle: () => null }));

const ficha = (id: string) => ({ id, estado: 'requiere_decision', decision: '¿Cubrimos ' + id + '?', actualizada: '2026-12-05T10:00:00Z', alternativas: [] });
const agent = { kind: 'agent', key: 'cartera', title: 'cartera', content: JSON.stringify({ name: 'Cartera', fichas: [ficha('a'), ficha('b')] }), format: 'json', visibility: 'private', version: 1, updatedAt: '', owner: '', isOwn: true };

beforeEach(() => {
  (fetchCartera as jest.Mock).mockResolvedValue({ totalUsd: 1000, cashUsd: 250, cashPct: 25, sinDatos: ['IOL'] });
  (fetchEvolucion as jest.Mock).mockResolvedValue({ puntos: [], avisos: [] });
  (fetchAgenda as jest.Mock).mockResolvedValue({ events: [{ id: 'a', name: 'Inflación (CPI)', date: '2027-01-13', time: '08:30' }], errors: [] });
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
  expect(await screen.findByText('Sin datos de IOL')).toBeInTheDocument();
  expect(screen.getByText('1.000,00 USD')).toBeInTheDocument();
});

test('sin decisiones: una línea al costado, no un bloque arriba', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [{ ...agent, content: JSON.stringify({ name: 'Cartera', fichas: [] }) }], shared: [] });
  const { container } = render(<Hoy onNavigate={jest.fn()} onAskChat={jest.fn()}/>);
  await waitFor(() => expect(screen.getByText('Nada para decidir')).toBeInTheDocument());
  expect(container.querySelector('.hoy > .hoy-decide')).toBeNull();
  expect(container.querySelector('.hoy-side .hoy-decide')).not.toBeNull();
});

test('muestra la espera vencida de Trade, el próximo evento y noticias con su motivo; un enlace raro no se puede abrir', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [], shared: [] });
  (deskApi.get as jest.Mock).mockResolvedValue({ capital: { positions: [] }, continuity: { state: 'cambio', title: 'Toca revisar', detail: 'Esperabas al 28 dic.', changes: [] } });
  const open = jest.fn(); render(<Hoy onNavigate={jest.fn()} onAskChat={jest.fn()} onTrade={open}/>);
  fireEvent.click(await screen.findByText('Toca revisar')); expect(open).toHaveBeenCalled();
  expect(await screen.findByText(/13 ene · 08:30 NY/)).toBeInTheDocument();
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
