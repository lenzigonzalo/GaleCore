import React, { useRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { LabAssistant, useAssistant } from './LabAssistant';
import { cachedOverview, loadOverview } from './labOverview';

let mockStrikeNotify: (() => void) | undefined;
let mockAgentNotify: (() => void) | undefined;
let mockStrike: { id: string; title: string }[] = [];
jest.mock('../layout/SupervisorAlerts', () => ({
  SupervisorAlerts: () => <div>Avisos de la cuenta</div>,
  useStrikeAlerts: (_active: boolean, notify: () => void) => { mockStrikeNotify = notify; return { alerts: mockStrike, notice: null }; },
  useAgentAlerts: (_active: boolean, notify: () => void) => { mockAgentNotify = notify; return []; },
}));
jest.mock('./labOverview', () => ({ cachedOverview: jest.fn(), loadOverview: jest.fn() }));
const load = loadOverview as jest.Mock;

let mockWidth = 1200;
beforeAll(() => { Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => mockWidth }); });
beforeEach(() => { localStorage.clear(); mockWidth = 1200; mockStrike = []; (cachedOverview as jest.Mock).mockReturnValue(undefined); load.mockReset(); });

function Harness({ single = true, onAgent = () => {} }: { single?: boolean; onAgent?: (id: string) => void }) {
  const stage = useRef<HTMLDivElement>(null);
  const asst = useAssistant({ live: true, stage, single });
  return <div><button onClick={asst.toggle}>Asistente{asst.count ? ' ' + asst.count : ''}</button>
    <div ref={stage}>{asst.on && <LabAssistant assistant={asst} projectId="p" projectName="Personal" onOpenAgent={onAgent}/>}</div></div>;
}
const win = () => screen.queryByRole('complementary', { name: 'Asistente' });

test('con una sola vista (chat o portada) y ancho de sobra aparece sola, acoplada y «Sobre <proyecto>»', () => {
  render(<Harness/>);
  expect(win()).toHaveAttribute('data-docked', 'true');
  expect(win()).toHaveTextContent('Sobre Personal');
  expect(screen.getByText('Avisos de la cuenta')).toBeInTheDocument();
});

test('con vista dividida, con un gráfico o sin ancho no aparece sola; el botón la abre flotando y × o Escape la cierran', () => {
  const { rerender } = render(<Harness single={false}/>);
  expect(win()).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Asistente' }));
  expect(win()).toHaveAttribute('data-docked', 'false');
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(win()).toBeNull();
  mockWidth = 800; act(() => { window.dispatchEvent(new Event('resize')); });
  rerender(<Harness single/>);                                   // una vista pero angosta
  expect(win()).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Asistente' }));
  expect(win()).toHaveAttribute('data-docked', 'false');
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar el asistente' }));
  expect(win()).toBeNull();
});

test('× la deja cerrada (también al volver a haber lugar) hasta que se abre con el botón', () => {
  const { rerender } = render(<Harness/>);
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar el asistente' }));
  expect(win()).toBeNull();
  expect(localStorage.getItem('galecore:lab:assistant')).toBe('closed');
  rerender(<Harness single={false}/>); rerender(<Harness/>);
  expect(win()).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Asistente' }));
  expect(win()).toHaveAttribute('data-docked', 'true');
  expect(localStorage.getItem('galecore:lab:assistant')).toBe('open');
});

test('un aviso de strike nuevo abre el asistente en «Ahora», flotando si no hay lugar', () => {
  render(<Harness single={false}/>);
  expect(win()).toBeNull();
  act(() => mockStrikeNotify?.());
  expect(win()).toHaveAttribute('data-docked', 'false');
  expect(screen.getByRole('button', { name: /^Ahora/ })).toHaveAttribute('aria-pressed', 'true');
});

test('un aviso nuevo de un agente también abre el asistente en «Ahora»', () => {
  render(<Harness single={false}/>);
  expect(win()).toBeNull();
  act(() => mockAgentNotify?.());
  expect(win()).not.toBeNull();
  expect(screen.getByRole('button', { name: /^Ahora/ })).toHaveAttribute('aria-pressed', 'true');
});

test('el globito del botón cuenta los avisos no vistos y se apaga al verlos en «Ahora»', () => {
  localStorage.setItem('galecore:lab:assistant', 'closed');
  mockStrike = [{ id: 'k1', title: 'SPY cerca del strike' }];
  render(<Harness/>);
  expect(win()).toBeNull();
  expect(screen.getByRole('button', { name: 'Asistente 1' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Asistente 1' }));
  expect(screen.getByRole('button', { name: 'Asistente' })).toBeInTheDocument();
});

test('pestaña Agentes: lista los del proyecto con cuándo, dónde, estado y sus últimas 3 corridas; el clic abre el agente', async () => {
  const onAgent = jest.fn();
  const run = (summary: string, health: string) => ({ at: '2026-11-01T10:00:00Z', health, summary });
  load.mockResolvedValue({ project: 'p', strategies: [], files: [], boards: [], chats: [], agents: [
    { id: 'nvda', name: 'Vigía NVDA', schedule: 'Lun a vie 10:00', runs_on: 'vps', status: 'active', runs: [run('Todo en orden', 'ok'), run('Falló la fuente', 'failed'), run('Avisó', 'fired'), run('Cuarta', 'ok')] },
  ] });
  render(<Harness onAgent={onAgent}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Agentes' }));
  const agent = await screen.findByRole('button', { name: 'Agente Vigía NVDA' });
  expect(agent).toHaveTextContent('Lun a vie 10:00 · Servidor · Activo');
  expect(screen.getByText('Todo en orden')).toBeInTheDocument();
  expect(screen.getByText('Avisó')).toBeInTheDocument();
  expect(screen.queryByText('Cuarta')).not.toBeInTheDocument();      // sólo las últimas 3
  fireEvent.click(agent);
  expect(onAgent).toHaveBeenCalledWith('nvda');
});

test('pestaña Agentes sin agentes lo dice', async () => {
  load.mockResolvedValue({ project: 'p', strategies: [], files: [], boards: [], chats: [], agents: [] });
  render(<Harness/>);
  fireEvent.click(screen.getByRole('button', { name: 'Agentes' }));
  expect(await screen.findByText('Este proyecto no tiene agentes todavía')).toBeInTheDocument();
});
