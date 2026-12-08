import React, { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { LiveWatchlist } from './LiveWatchlist';
import { useGexStore } from '../../store/useGexStore';

jest.mock('../../api/gex', () => ({ fetchGexRules: jest.fn(), fetchGexAnalysis: jest.fn() }));
jest.mock('../../api/space', () => ({ fetchSpace: async () => ({ items: [] }), saveSpaceItem: jest.fn() }));
jest.mock('./TickerGrid', () => ({ TickerGrid: () => <div>Cotizaciones</div> }));
jest.mock('../macro/CalendarDock', () => ({ CalendarDock: () => <div>Eventos del calendario</div> }));
let mockStrikeNotify: (() => void) | undefined;
const mockStrikeActive: boolean[] = [];
jest.mock('../layout/SupervisorAlerts', () => ({
  SupervisorAlerts: () => <div>Avisos de la cuenta</div>,
  useStrikeAlerts: (active: boolean, notify: () => void) => { mockStrikeNotify = notify; mockStrikeActive.push(active); return { alerts: [], notice: null }; },
  useAgentAlerts: () => [],
}));

function Dock({ compact = true }: { compact?: boolean }) {
  const [open, setOpen] = useState(false);
  return <><textarea aria-label="Mensaje"/><LiveWatchlist open={open} enabled compact={compact}
    onClose={() => setOpen(false)} onToggle={() => setOpen(value => !value)} onSelect={() => {}}
    socketStatus="disconnected" subscribeSymbol={() => {}} unsubscribeSymbol={() => {}} /></>;
}
beforeEach(() => { useGexStore.setState({ rules: {} as any, rulesError: null, tickers: [] }); });

test('en el Chat la columna queda fija con sólo la watchlist (sin avisos, calendario ni cuenta), sin franja de aparición', async () => {
  const { container } = render(<Dock/>);
  expect(container.querySelector('.lw-reveal')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Mostrar paneles de mercado' })).not.toBeInTheDocument();
  expect(screen.getByRole('navigation', { name: 'Paneles de mercado' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Abrir watchlist' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Abrir calendario' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Abrir avisos' })).not.toBeInTheDocument();
  expect(screen.getAllByRole('button').filter(b => b.closest('#lw-tools'))).toHaveLength(1);
  await act(async () => {});
});

test('el botón abre y cierra el panel de la watchlist', async () => {
  render(<Dock/>);
  const button = screen.getByRole('button', { name: 'Abrir watchlist' });
  expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  fireEvent.click(button);
  expect(screen.getByRole('complementary')).toBeVisible(); expect(button).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByText('Cotizaciones')).toBeVisible();
  fireEvent.click(button);
  expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  fireEvent.click(button); fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  await act(async () => {});
});

test('en el Chat los avisos no se consultan acá (los trae el asistente); fuera del Chat sí, abren el panel y hay calendario', async () => {
  mockStrikeActive.length = 0;
  const { rerender } = render(<Dock/>);
  expect(mockStrikeActive.every(a => a === false)).toBe(true);
  expect(screen.queryByText('Avisos de la cuenta')).not.toBeInTheDocument();
  rerender(<Dock compact={false}/>);
  expect(mockStrikeActive[mockStrikeActive.length - 1]).toBe(true);
  expect(screen.getByRole('button', { name: 'Abrir calendario' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Abrir avisos' })).toBeInTheDocument();
  act(() => mockStrikeNotify?.());
  expect(screen.getByText('Avisos de la cuenta')).toBeVisible();
  await act(async () => {});
});
