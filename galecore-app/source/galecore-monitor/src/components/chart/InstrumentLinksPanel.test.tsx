import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { InstrumentLinksPanel } from './InstrumentLinksPanel';
import apiClient from '../../api/client';
import { labRequest } from '../../api/lab';
import { fetchSpace } from '../../api/space';

jest.mock('../../api/client', () => ({ __esModule: true, default: { get: jest.fn() } }));
jest.mock('../../api/lab', () => ({ labRequest: jest.fn() }));
jest.mock('../../api/space', () => ({ fetchSpace: jest.fn() }));

const get = apiClient.get as jest.Mock;
const lab = labRequest as jest.Mock;
const space = fetchSpace as jest.Mock;

const spyLinks = {
  symbol: 'SPY', partial: [],
  projects: [
    { id: 'cobertura', label: 'Cobertura', shared: true, mine: false, strategies: [{ id: 'proteccion', name: 'Protección', stage: 'rules', mode: null }], agents: [] },
    { id: 'rotacion', label: 'Rotación de cartera', shared: false, mine: true, strategies: [{ id: 'rotacion_growth', name: 'Rotación Growth', stage: 'rules', mode: null }],
      agents: [{ id: 'revisa_rotacion', name: 'Revisa la rotación', serves: null, schedule: 'diario', runs_on: 'pc', status: 'active', runs: [{ at: '2026-12-16T14:00:00Z', health: 'ok', summary: '' }] }] },
  ],
};
const spyExposure = {
  asOf: '2026-12-16T15:00:00Z', underlying: 'SPY', totalUsd: 12500, portfolioUsd: 100000, pctOfPortfolio: 12.5, notes: [],
  rows: [{ broker: 'tastytrade', symbol: 'SPY', type: 'Equity', method: 'value', exposureUsd: 10000 },
    { broker: 'iol', symbol: 'SPY', type: 'CEDEARS', method: 'value', exposureUsd: 2500 }],
  missing: [{ broker: 'tastytrade', symbol: 'SPY   261218C00700000', reason: 'GaleCore no devolvió el delta.' }],
};
// Un agente en la nube vinculado desde Agentes (WS-0133) a Rotación, y otro vinculado a un proyecto que no publica SPY.
const preferences = { items: [
  { key: 'agent-project-nube', kind: 'preference', isOwn: true, content: JSON.stringify({ agentKey: 'nube', projectId: 'rotacion', createdAt: 'c1' }) },
  { key: 'agent-project-ajeno', kind: 'preference', isOwn: true, content: JSON.stringify({ agentKey: 'ajeno', projectId: 'semis', createdAt: 'c2' }) },
] };
const agentItems = { items: [
  { key: 'nube', kind: 'agent', isOwn: true, title: 'Resumen de SPY', content: JSON.stringify({ id: 'nube', status: 'active', runs_on: 'cloud', created_at: 'c1' }) },
  { key: 'ajeno', kind: 'agent', isOwn: true, title: 'Mira SPY y NVDA', content: JSON.stringify({ id: 'ajeno', status: 'active', runs_on: 'cloud', created_at: 'c2' }) },
] };

function api({ exposure = spyExposure as unknown, runs = true, alerts = true } = {}) {
  get.mockImplementation(async (url: string, opts?: { params?: { underlying?: string } }) => {
    if (url === '/Data/Portfolio/Exposure') {
      if (exposure instanceof Error) throw exposure;
      return { data: { ...(exposure as object), underlying: opts?.params?.underlying } };
    }
    if (url === '/App/GaleCore/Agents/nube/Runs') { if (!runs) throw new Error('caída'); return { data: { runs: [{ id: 'run-42', agent_key: 'nube', origin: 'schedule', status: 'ok', summary: 'SPY firme', created_at: '2026-12-16T13:00:00Z', finished_at: '2026-12-16T13:05:00Z' }] } }; }
    if (url === '/App/GaleCore/Agents/Alerts') { if (!alerts) throw new Error('caída'); return { data: { alerts: [{ id: 'aviso-7', agent_key: 'nube', title: 'SPY tocó 700', created_at: '2026-12-16T15:30:00Z' }, { id: 'otro', agent_key: 'ajeno', title: 'NVDA', created_at: '2026-12-16T16:00:00Z' }] } }; }
    throw new Error('inesperado ' + url);
  });
}
const nav = () => ({ onProject: jest.fn(), onStrategy: jest.fn(), onAgent: jest.fn() });

beforeEach(() => {
  get.mockReset(); lab.mockReset(); space.mockReset();
  space.mockImplementation(async (kind: string) => kind === 'preference' ? preferences : agentItems);
  lab.mockImplementation(async (url: string) => url === '/instruments/SPY/links' ? spyLinks : { symbol: url.split('/')[2], projects: [], partial: [] });
});

test('vínculo inverso: exposición del endpoint, cada proyecto y estrategia una vez, agentes vinculados con su actividad e id', async () => {
  api(); const n = nav();
  render(<InstrumentLinksPanel symbol="SPY" {...n} />);
  const projects = await screen.findByRole('region', { name: 'Proyectos' });
  expect(within(projects).getAllByRole('button')).toHaveLength(2);
  expect(within(projects).getByRole('button', { name: 'Abrir proyecto Cobertura' })).toHaveTextContent('Por estrategia · Protección · Compartido con vos');
  expect(within(projects).getByRole('button', { name: 'Abrir proyecto Rotación de cartera' })).toHaveTextContent('Por estrategia · Rotación Growth');
  expect(within(screen.getByRole('region', { name: 'Estrategias' })).getAllByRole('button')).toHaveLength(2);
  // Misma cifra que el endpoint; CEDEAR con su plaza, aparte de la acción; lo que falta no suma y dice por qué.
  const exposure = screen.getByRole('region', { name: 'Exposición' });
  expect(within(exposure).getByText('12.500,00 USD')).toBeVisible();
  expect(within(exposure).getByText('SPY · CEDEAR · BYMA')).toBeVisible();
  expect(within(exposure).getByText('SPY · Acción/ETF · EE. UU.')).toBeVisible();
  expect(within(exposure).getByLabelText('Sin valor: GaleCore no devolvió el delta.')).toHaveTextContent('—');
  // Agentes: el del harness (del proyecto) y el vinculado desde Agentes; nunca el que sólo menciona el ticker en otro proyecto.
  const agents = await screen.findByRole('region', { name: 'Agentes' });
  expect(within(agents).getByRole('button', { name: 'Abrir agente Revisa la rotación' })).toHaveTextContent('del proyecto Rotación de cartera');
  expect(await within(agents).findByRole('button', { name: 'Abrir agente Resumen de SPY' })).toBeVisible();
  expect(screen.queryByText('Mira SPY y NVDA')).not.toBeInTheDocument();
  const activity = await screen.findByRole('region', { name: 'Actividad' });
  expect(await within(activity).findByText(/id run-42/)).toBeVisible();
  expect(within(activity).getByText('SPY tocó 700')).toBeVisible();
  expect(within(activity).queryByText('NVDA')).not.toBeInTheDocument();
  expect(screen.queryByText(/Cobertura parcial/)).not.toBeInTheDocument();
  fireEvent.click(within(projects).getByRole('button', { name: 'Abrir proyecto Rotación de cartera' }));
  fireEvent.click(screen.getByRole('button', { name: 'Abrir estrategia Rotación Growth' }));
  fireEvent.click(within(agents).getByRole('button', { name: 'Abrir agente Revisa la rotación' }));
  expect(n.onProject).toHaveBeenCalledWith('rotacion');
  expect(n.onStrategy).toHaveBeenCalledWith('rotacion', 'rotacion_growth');
  expect(n.onAgent).toHaveBeenCalledWith('rotacion', 'revisa_rotacion');
});

test('sin vínculos: estado vacío explícito, sin error ni secciones vacías', async () => {
  api({ exposure: { ...spyExposure, totalUsd: 0, pctOfPortfolio: 0, rows: [], missing: [] } });
  render(<InstrumentLinksPanel symbol="AAPL" {...nav()} />);
  expect(await screen.findByText('AAPL no está en tus proyectos ni en los compartidos con vos.')).toBeVisible();
  expect(await screen.findByText('Sin posiciones en AAPL.')).toBeVisible();
  expect(screen.queryByRole('region', { name: 'Proyectos' })).not.toBeInTheDocument();
  expect(screen.queryByText(/Cobertura parcial/)).not.toBeInTheDocument();
});

test('fuente caída: cobertura parcial con su nombre, nunca «sin actividad» ni «sin vínculos»', async () => {
  api({ exposure: new Error('502'), runs: false });
  lab.mockImplementation(async () => ({ ...spyLinks, partial: [{ source: 'harness', project: 'semis', label: 'Semiconductores', reason: 'x' }] }));
  render(<InstrumentLinksPanel symbol="SPY" {...nav()} />);
  expect(await screen.findByText(/Cobertura parcial: falta Exposición \(API\), Portada de Semiconductores, Corridas y avisos de GaleCore\./)).toBeVisible();
  expect(screen.getByText('Sin datos: la API no respondió.')).toBeVisible();
  expect(screen.queryByText('Sin corridas ni avisos registrados.')).not.toBeInTheDocument();
});

test('el Lab caído no se lee como «sin vínculos»', async () => {
  api(); lab.mockRejectedValue(new Error('Sin conexión con el Lab'));
  render(<InstrumentLinksPanel symbol="SPY" {...nav()} />);
  expect(await screen.findByText(/Cobertura parcial: falta Proyectos y agentes \(Lab\)\./)).toBeVisible();
  expect(screen.queryByText(/no está en tus proyectos/)).not.toBeInTheDocument();
});

test('cambio de símbolo: lo de SPY desaparece al instante y no vuelve aunque su respuesta llegue tarde', async () => {
  api();
  let releaseSpy: (v: unknown) => void = () => {};
  lab.mockImplementation((url: string) => url === '/instruments/SPY/links'
    ? new Promise(resolve => { releaseSpy = resolve; })
    : Promise.resolve({ symbol: 'QQQ', projects: [], partial: [] }));
  const n = nav();
  const { rerender } = render(<InstrumentLinksPanel symbol="SPY" {...n} />);
  expect(await screen.findByText('12.500,00 USD')).toBeVisible();
  rerender(<InstrumentLinksPanel symbol="QQQ" {...n} />);
  expect(screen.queryByText('12.500,00 USD')).not.toBeInTheDocument();
  expect(screen.getByRole('complementary', { name: 'Vínculos de QQQ' })).toBeInTheDocument();
  expect(await screen.findByText('QQQ no está en tus proyectos ni en los compartidos con vos.')).toBeVisible();
  await act(async () => { releaseSpy(spyLinks); });
  expect(screen.queryByText('Rotación de cartera')).not.toBeInTheDocument();
  expect(get).toHaveBeenCalledWith('/Data/Portfolio/Exposure', expect.objectContaining({ params: { underlying: 'QQQ' } }));
});

test('R1: un agente de otra estrategia del mismo proyecto no aparece; uno de una estrategia ajena entró por el proyecto', async () => {
  api();
  lab.mockImplementation(async () => ({ symbol: 'SPY', partial: [], projects: [{
    id: 'rotacion', label: 'Rotación de cartera', shared: false, mine: true,
    strategies: [{ id: 'rotacion_growth', name: 'Rotación Growth', stage: 'rules', mode: null }],
    strategyIds: ['rotacion_growth', 'qqq_base'],
    agents: [
      { id: 'de_qqq', name: 'Sigue QQQ base', serves: 'qqq_base', schedule: '', runs_on: 'pc', status: 'active', runs: [{ at: '2026-12-16T10:00:00Z', health: 'ok', summary: '' }] },
      { id: 'de_spy', name: 'Sigue Rotación Growth', serves: 'rotacion_growth', schedule: '', runs_on: 'pc', status: 'active', runs: [] },
      { id: 'del_proyecto', name: 'Revisa el proyecto', serves: 'otra_de_afuera', schedule: '', runs_on: 'pc', status: 'active', runs: [] },
    ],
  }] }));
  space.mockResolvedValue({ items: [] });
  render(<InstrumentLinksPanel symbol="SPY" {...nav()} />);
  const agents = await screen.findByRole('region', { name: 'Agentes' });
  expect(within(agents).getByRole('button', { name: 'Abrir agente Sigue Rotación Growth' })).toHaveTextContent('de la estrategia Rotación Growth');
  expect(within(agents).getByRole('button', { name: 'Abrir agente Revisa el proyecto' })).toHaveTextContent('del proyecto Rotación de cartera');
  expect(screen.queryByText('Sigue QQQ base')).not.toBeInTheDocument();
  expect(within(screen.getByRole('region', { name: 'Actividad' })).queryByText('Sigue QQQ base')).not.toBeInTheDocument();
});
