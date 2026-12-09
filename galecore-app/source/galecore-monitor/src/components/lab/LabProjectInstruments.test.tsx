import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { Lab } from '../../pages/Lab';
import { labRequest } from '../../api/lab';
import { useGexStore } from '../../store/useGexStore';
import { resetOverviewCache } from './labOverview';

jest.mock('../../api/client', () => ({ __esModule: true, default: { get: jest.fn().mockResolvedValue({ data: { items: [] } }) } }));
jest.mock('../../api/space', () => ({ fetchSpace: () => Promise.resolve({ items: [], shared: [] }), saveSpaceItem: () => Promise.resolve() }));
jest.mock('../../api/lab', () => ({ labRequest: jest.fn(), fetchPlatformSkills: () => Promise.resolve([]) }));
jest.mock('../../pages/Gex', () => {
  const { useGexStore: store } = jest.requireActual('../../store/useGexStore');
  return { Gex: () => <div data-testid="market-chart">{store.getState().selectedSymbol}</div> };
});

const project = { id: 'rotacion', label: 'Rotación', relative: 'workspaces/rotacion' };
const overview = {
  project: project.id, agents: [], boards: [], files: [], chats: [],
  strategies: [
    { id: 'base', name: 'Cartera base', symbol: 'SPY', stage: 'rules' },
    { id: 'hedge', name: 'Protección', symbol: ' spy ', stage: 'rules' },
    { id: 'qqq', name: 'Rotación Growth', symbol: 'QQQ', stage: 'idea' },
    { id: 'unknown', name: 'Sin ticker', symbol: null, stage: 'idea' },
    { id: 'shared_hidden', name: 'Copia sin diseño', symbol: 'NVDA', shared_without_design: true },
  ],
};

beforeEach(() => {
  localStorage.clear();
  resetOverviewCache();
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = jest.fn();
  (labRequest as jest.Mock).mockReset().mockImplementation(async (path: string) => {
    if (path === '/workspaces') return { projects: [project], chats: [], providers: [] };
    if (path === '/workspaces/rotacion/overview') return overview;
    return {};
  });
  useGexStore.setState({ rules: {} as NonNullable<ReturnType<typeof useGexStore.getState>['rules']>, tickers: ['SPY'], selectedSymbol: 'SPY', adHocSymbols: [], adHocSearch: null, rulesError: null });
});

test('abre el símbolo publicado junto a sus estrategias y vuelve a la portada del mismo proyecto', async () => {
  render(<Lab onMonitor={() => {}} />);
  const section = await screen.findByRole('region', { name: 'Instrumentos' });
  const spy = await within(section).findByRole('button', { name: 'Abrir gráfico de SPY' });
  expect(spy).toHaveTextContent('Por estrategias · Cartera base, Protección');
  expect(within(section).getAllByRole('button', { name: 'Abrir gráfico de SPY' })).toHaveLength(1);
  expect(within(section).queryByRole('button', { name: 'Abrir gráfico de NVDA' })).not.toBeInTheDocument();
  fireEvent.click(spy);
  expect(await screen.findByTestId('market-chart')).toHaveTextContent('SPY');
  fireEvent.click(screen.getByRole('button', { name: 'Volver a Rotación' }));
  expect(await screen.findByRole('heading', { name: 'Rotación' })).toBeVisible();
  expect(await screen.findByRole('button', { name: 'Abrir gráfico de SPY' })).toBeVisible();
  expect(screen.getByRole('tab', { name: 'SPY' })).toBeInTheDocument();
});

test('un instrumento fuera del universo no abre el gráfico del símbolo anterior', async () => {
  render(<Lab onMonitor={() => {}} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Abrir gráfico de QQQ' }));
  expect(await screen.findByText(/No se pudo abrir el gráfico de QQQ/)).toBeVisible();
  expect(screen.queryByTestId('market-chart')).not.toBeInTheDocument();
  expect(useGexStore.getState().selectedSymbol).toBe('SPY');
});
