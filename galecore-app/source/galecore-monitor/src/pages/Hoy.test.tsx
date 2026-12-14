import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { Hoy } from './Hoy';
import { fetchSpace } from '../api/space';
import { fetchCartera, fetchEvolucion } from '../api/hoy';
import { fetchMarketDataBatch } from '../api/marketdata';

// Inicio 60/40 (owner 08/12): los casos de la guía §11.1 — varias decisiones suben arriba, datos parciales se nombran.
jest.mock('../api/space', () => ({ __esModule: true, fetchSpace: jest.fn() }));
jest.mock('../api/lab', () => ({ __esModule: true, decideFicha: jest.fn() }));
jest.mock('../api/vigilando', () => ({ __esModule: true, useVigilando: () => ({ items: [], reload: jest.fn() }) }));
jest.mock('../api/marketdata', () => ({ __esModule: true, fetchMarketDataBatch: jest.fn() }));
jest.mock('../api/hoy', () => ({ __esModule: true, ...jest.requireActual('../api/hoy'), fetchCartera: jest.fn(), fetchEvolucion: jest.fn() }));
jest.mock('../components/cartera/CarteraDetalle', () => ({ __esModule: true, CarteraDetalle: () => null }));

const ficha = (id: string) => ({ id, estado: 'requiere_decision', decision: '¿Cubrimos ' + id + '?', actualizada: '2026-12-05T10:00:00Z', alternativas: [] });
const agent = { kind: 'agent', key: 'cartera', title: 'cartera', content: JSON.stringify({ name: 'Cartera', fichas: [ficha('a'), ficha('b')] }), format: 'json', visibility: 'private', version: 1, updatedAt: '', owner: '', isOwn: true };

beforeEach(() => {
  (fetchCartera as jest.Mock).mockResolvedValue({ totalUsd: 1000, cashUsd: 250, cashPct: 25, sinDatos: ['IOL'] });
  (fetchEvolucion as jest.Mock).mockResolvedValue([]);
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
