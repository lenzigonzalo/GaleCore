import React from 'react';
import { act, render, screen, fireEvent, within } from '@testing-library/react';
import { LabProyecto } from './LabProyecto';
import { labRequest } from '../../api/lab';
import { resetOverviewCache } from './labOverview';
import { fetchSpace } from '../../api/space';
import { notifyAgentProjectChange } from '../../api/agentProjects';
jest.mock('../../api/lab', () => ({ labRequest: jest.fn() }));
jest.mock('../../api/space', () => ({ fetchSpace: jest.fn() }));

const project = { id: 'sandwich_spy', label: 'Sandwich SPY', relative: 'workspaces/sandwich_spy', strategies: ['bonos_ar', 'evento_ar'] };
const overview = {
  project: 'sandwich_spy', label: 'Sandwich SPY',
  chats: [{ id: 'c1', title: 'Armemos el sandwich', updated: '2026-11-20T12:00:00Z' }],
  boards: [{ path: 'files/semis.html', name: 'semis.html', modified: '2026-11-21T09:00:00Z' }],
  strategies: [
    { id: 'bonos_ar', name: 'bonos_ar', stage: 'rules', mode: 'seguimiento', updated: '2026-11-22T10:00:00Z' },
    { id: 'evento_ar', name: 'evento_ar', stage: 'idea', mode: null, updated: '2026-11-23T10:00:00Z' },
  ],
  agents: [
    { id: 'a1', name: 'GEX de SPY', about: ['SPY'], from_chat: 'c1', serves: 'bonos_ar', schedule: 'Días hábiles 09:35', runs_on: 'pc', status: 'active',
      runs: [{ at: '2026-11-24T12:35:00Z', health: 'failed', summary: 'No llegó la cadena' }, { at: '2026-11-23T12:35:00Z', health: 'ok', summary: 'Sin novedades' }] },
    { id: 'a2', name: 'Aviso VIX', about: [], from_chat: null, serves: null, schedule: 'Cada hora', runs_on: 'vps', status: 'paused', runs: [{ at: '2026-11-24T10:00:00Z', health: 'fired', summary: 'VIX > 25' }] },
  ],
  files: [{ path: 'memory/contexto.md', name: 'contexto.md', modified: '2026-11-01T10:00:00Z' }],
};
const empty = { project: 'x', agents: [], strategies: [], files: [], boards: [], chats: [] };
const show = (cb: Partial<{ onDesign: any; onOpenFile: any; onOpenChat: any; onResults: any }> = {}) =>
  render(<LabProyecto project={project} running={false} onDesign={cb.onDesign || jest.fn()} onOpenFile={cb.onOpenFile || jest.fn()} onOpenChat={cb.onOpenChat} onResults={cb.onResults}/>);

beforeEach(() => {
  jest.clearAllMocks(); resetOverviewCache();
  (labRequest as jest.Mock).mockResolvedValue(overview);
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [] });
});

test('la portada muestra el vínculo inverso una vez, mantiene el historial previo y se actualiza al quitarlo', async () => {
  const link = (agentKey: string, projectId: string, createdAt?: string) => ({
    isOwn: true, kind: 'preference', key: `agent-project-${agentKey}`, content: JSON.stringify({ agentKey, projectId, createdAt }),
  });
  const agent = (key: string, title: string, createdAt?: string) => ({
    key, title, isOwn: true, kind: 'agent', content: JSON.stringify({ id: key, status: 'active', runs_on: 'cloud', created_at: createdAt }),
  });
  let links = [link('a1', project.id), link('cloud', project.id), link('recreated', project.id, 'anterior'), link('other', 'otro-proyecto')];
  (fetchSpace as jest.Mock).mockImplementation(kind => Promise.resolve({ items: kind === 'preference' ? links : [
    agent('a1', 'Nombre publicado'), agent('cloud', 'Resumen en la nube'), agent('recreated', 'Agente recreado', 'nuevo'), agent('other', 'Agente de otro proyecto'),
  ] }));
  show();
  const direct = await screen.findByRole('button', { name: 'Agente Resumen en la nube' });
  expect(screen.getAllByRole('button', { name: 'Agente GEX de SPY' })).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'Agente recreado' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Agente de otro proyecto' })).not.toBeInTheDocument();
  fireEvent.click(direct);
  expect(screen.getByText('Vinculado en Agentes')).toBeVisible();
  expect(screen.getByText('Sin corridas publicadas')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Volver a Sandwich SPY' }));
  fireEvent.click(screen.getByRole('button', { name: 'Agente GEX de SPY' }));
  expect(screen.getByText('No llegó la cadena')).toBeVisible();
  links = [];
  await act(async () => { notifyAgentProjectChange(); });
  fireEvent.click(await screen.findByRole('button', { name: 'Volver a Sandwich SPY' }));
  expect(screen.queryByRole('button', { name: 'Agente Resumen en la nube' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Agente GEX de SPY' })).toBeVisible();
});

test('si falla la lectura de vínculos, muestra la parte conocida de la portada', async () => {
  (fetchSpace as jest.Mock).mockRejectedValueOnce(new Error('offline'));
  show();
  expect(await screen.findByText('No se pudieron consultar los vínculos de Agentes.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Agente GEX de SPY' })).toBeVisible();
});

test('la portada lee /overview y muestra los números y los cinco grupos', async () => {
  show();
  expect(await screen.findByRole('heading', { name: 'Sandwich SPY' })).toBeInTheDocument();
  expect(labRequest).toHaveBeenCalledWith('/workspaces/sandwich_spy/overview', undefined, expect.any(Number));
  expect(screen.getByText('1 activas')).toBeInTheDocument();
  expect(screen.getByText('1 con falla')).toBeInTheDocument();   // sólo la última corrida de a1 falló
  for (const g of ['Chats', 'Tableros', 'Estrategias', 'Agentes', 'Archivos']) expect(screen.getByRole('region', { name: g })).toBeInTheDocument();
  expect(screen.getByText('Seguimiento')).toBeInTheDocument();   // modo
  expect(screen.getByText('Idea')).toBeInTheDocument();          // etapa
  expect(screen.queryByText('Bots')).not.toBeInTheDocument();   // sin ninguna en Shadow no hay sub-lista
  expect(screen.getByText('semis')).toBeInTheDocument();       // sin extensión; el tooltip la conserva
  expect(screen.getByRole('button', { name: 'Tablero semis' })).toHaveAttribute('title', expect.stringContaining('semis.html'));
  expect(screen.getByText('contexto')).toBeInTheDocument();
  expect(screen.queryByText('contexto.md')).not.toBeInTheDocument();
  expect(screen.getByRole('img', { name: 'Falló' })).toBeInTheDocument();
  expect(screen.getByRole('img', { name: 'Avisó' })).toBeInTheDocument();
});

test('cada fila abre lo que ya abría el monitor', async () => {
  const onDesign = jest.fn(), onOpenFile = jest.fn(), onOpenChat = jest.fn(), onResults = jest.fn();
  show({ onDesign, onOpenFile, onOpenChat, onResults });
  fireEvent.click(await screen.findByRole('button', { name: 'Chat Armemos el sandwich' })); expect(onOpenChat).toHaveBeenCalledWith('c1');
  fireEvent.click(screen.getByRole('button', { name: 'Tablero semis' })); expect(onOpenFile).toHaveBeenCalledWith('files/semis.html');
  fireEvent.click(screen.getByRole('button', { name: 'Informe contexto' })); expect(onOpenFile).toHaveBeenCalledWith('memory/contexto.md');
  fireEvent.click(screen.getByRole('button', { name: /Diseño de Evento/ })); expect(onDesign).toHaveBeenCalledWith('evento_ar');
  fireEvent.click(screen.getByRole('button', { name: /Resultados de Evento/ })); expect(onResults).toHaveBeenCalledWith('evento_ar');
});

test('grupos vacíos dicen «Ninguno todavía» y sin agentes no hay número de falla', async () => {
  (labRequest as jest.Mock).mockResolvedValue(empty);
  show();
  await screen.findByRole('heading', { name: 'Sandwich SPY' });
  expect(screen.getAllByText(/Ningun[ao] todavía/)).toHaveLength(5);
  expect(screen.queryByText(/con falla/)).not.toBeInTheDocument();
});

test('vista de agente: chips del hilo, qué hace y corridas; volver regresa a la portada', async () => {
  const onDesign = jest.fn(), onOpenChat = jest.fn();
  show({ onDesign, onOpenChat });
  fireEvent.click(await screen.findByRole('button', { name: 'Agente GEX de SPY' }));
  expect(screen.getByRole('heading', { name: 'GEX de SPY' })).toBeInTheDocument();
  expect(screen.getByTitle('Sobre')).toHaveTextContent('SPY');
  fireEvent.click(screen.getByTitle('Salió de este chat')); expect(onOpenChat).toHaveBeenCalledWith('c1');
  fireEvent.click(screen.getByTitle('Sirve a')); expect(onDesign).toHaveBeenCalledWith('bonos_ar');
  expect(screen.getByText('Días hábiles 09:35')).toBeInTheDocument();
  expect(screen.getByText('Esta PC')).toBeInTheDocument();
  expect(screen.getByText('Activo')).toBeInTheDocument();
  const runs = screen.getByRole('heading', { name: 'Corridas' }).parentElement!;
  expect(within(runs).getByText('No llegó la cadena')).toBeInTheDocument();
  expect(within(runs).getByText('Sin novedades')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Correr|Pausar/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Volver a Sandwich SPY' }));
  expect(screen.getByRole('region', { name: 'Agentes' })).toBeInTheDocument();
});

test('agente sin hilo no muestra chips', async () => {
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Agente Aviso VIX' }));
  expect(screen.queryByTitle('Sobre')).not.toBeInTheDocument();
  expect(screen.queryByTitle('Sirve a')).not.toBeInTheDocument();
});

test('si el Lab no responde lo dice', async () => {
  (labRequest as jest.Mock).mockRejectedValue(new Error('offline'));
  show();
  expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo leer el proyecto');
});

test('las estrategias con mode «shadow» van en «Bots» con su chip; las copias sin diseño se listan sin abrir', async () => {
  (labRequest as jest.Mock).mockResolvedValue({ ...overview, strategies: [
    { id: 'bonos_ar', name: 'bonos_ar', stage: 'complete', mode: 'shadow', updated: '2026-11-22T10:00:00Z' },
    { id: 'evento_ar', name: 'evento_ar', stage: 'idea', mode: null, updated: '2026-11-23T10:00:00Z' },
    { id: 'reversion_contagio', name: 'reversion_contagio', stage: null, mode: null, updated: null, shared_without_design: true },
  ] });
  const onDesign = jest.fn();
  show({ onDesign });
  const group = await screen.findByRole('region', { name: 'Estrategias' });
  expect(within(group).getByText('Bots')).toBeInTheDocument();
  expect(within(group).getByText('Shadow')).toBeInTheDocument();
  expect(within(group).getByText('No incluida en esta copia')).toBeInTheDocument();
  const order = Array.from(group.querySelectorAll('.lab-sub, .lab-row-name')).map(e => e.textContent);
  expect(order.indexOf('Bots')).toBeLessThan(order.indexOf('Ideas y trades'));
  expect(order.indexOf('Bonos Ar')).toBeLessThan(order.indexOf('Ideas y trades'));
  fireEvent.click(within(group).getByRole('button', { name: /Reversion contagio/ }));
  expect(onDesign).not.toHaveBeenCalled();
});

test('volver a la portada la muestra al instante con la última leída y la refresca por detrás (sin «Leyendo…»)', async () => {
  const first = show();
  expect(await screen.findByRole('heading', { name: 'Sandwich SPY' })).toBeInTheDocument();
  first.unmount();
  let resolve: (v: any) => void = () => {};
  (labRequest as jest.Mock).mockReturnValue(new Promise(r => { resolve = r; }));
  show();
  expect(screen.getByRole('heading', { name: 'Sandwich SPY' })).toBeInTheDocument();
  expect(screen.queryByText('Leyendo…')).not.toBeInTheDocument();
  expect(labRequest).toHaveBeenCalledTimes(2);
  resolve({ ...overview, label: 'Sandwich SPY' });
  expect(await screen.findByRole('heading', { name: 'Sandwich SPY' })).toBeInTheDocument();
});

test('un tablero como receta se lista con su título; uno roto se lista igual', async () => {
  (labRequest as jest.Mock).mockResolvedValue({ ...overview, boards: [
    { path: 'files/qqq.board.json', name: 'qqq', kind: 'board', title: 'QQQ', modified: '2026-11-21T09:00:00Z' },
    { path: 'files/roto.board.json', name: 'roto', kind: 'board', title: 'roto', broken: true, modified: '2026-11-21T09:00:00Z' }] });
  const onOpenFile = jest.fn();
  render(<LabProyecto project={project} running={false} onDesign={jest.fn()} onOpenFile={onOpenFile}/>);
  fireEvent.click(await screen.findByRole('button', { name: 'Tablero QQQ' }));
  expect(onOpenFile).toHaveBeenCalledWith('files/qqq.board.json');
  expect(screen.getByRole('button', { name: 'Tablero roto' })).toBeInTheDocument();
});
