import React, { useRef, useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LabTabBar } from './LabTabBar';
import { LabOpenMenu } from './LabOpenMenu';
import { Workspace, activeTab, closeGroup, closeTab, createGroup, emptyWorkspace, findGroupByName, focusTab, groupOf, makeTab, moveTab, openTab, renameGroup, setActiveGroup } from './labTabs';
import { labRequest } from '../../api/lab';

jest.mock('../../api/lab', () => ({ labRequest: jest.fn() }));
const request = labRequest as jest.Mock;
beforeEach(() => { jest.resetAllMocks(); Element.prototype.scrollIntoView = jest.fn(); });

function Bar({ initial }: { initial: Workspace }) {
  const [ws, setWs] = useState(initial);
  const plus = useRef<HTMLButtonElement>(null), box = useRef<HTMLDivElement>(null);
  return <div ref={box} style={{ position: 'relative' }}><LabTabBar ws={ws} container={box} projectName="Mesa" color="#19d3c5" labelOf={t => t.type === 'home' ? 'Portada' : t.id}
    onFocus={uid => setWs(w => focusTab(w, uid))} onClose={uid => setWs(w => closeTab(w, uid))} onMove={(uid, g) => setWs(w => moveTab(w, uid, g))}
    onNewGroup={(name, uid) => setWs(w => { const made = createGroup(w, name); const g = findGroupByName(made, name); return uid && g ? moveTab(made, uid, g.id) : made; })}
    onSwitchGroup={id => setWs(w => setActiveGroup(w, id))} onRenameGroup={(id, n) => setWs(w => renameGroup(w, id, n))} onCloseGroup={id => setWs(w => closeGroup(w, id))}
    menuOpen={false} onToggleMenu={() => {}} menuButton={plus} expanded={false} onExpand={() => {}}/><output data-testid="active">{activeTab(ws).id}</output><output data-testid="group">{groupOf(ws).name}</output></div>;
}
const start = () => ['NVDA', 'ANT'].reduce((w, s) => openTab(w, makeTab('chart', s)), emptyWorkspace());

test('con un solo grupo no hay pastillas; las pestañas se enfocan con clic y se cierran con el clic medio', () => {
  render(<Bar initial={start()}/>);
  expect(screen.queryByRole('group', { name: 'Grupos de pestañas' })).not.toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'ANT', selected: true })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'NVDA' }));
  expect(screen.getByTestId('active')).toHaveTextContent('NVDA');
  fireEvent(screen.getByRole('tab', { name: 'NVDA' }).parentElement!, new MouseEvent('auxclick', { bubbles: true, button: 1 }));
  expect(screen.queryByRole('tab', { name: 'NVDA' })).not.toBeInTheDocument();
});

test('clic derecho: Mover a › Nuevo grupo… pide el nombre y crea la pastilla con la pestaña adentro', () => {
  render(<Bar initial={start()}/>);
  fireEvent.contextMenu(screen.getByRole('tab', { name: 'ANT' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Nuevo grupo…' }));
  const name = screen.getByRole('textbox', { name: 'Nombre del grupo' });
  expect(screen.getByRole('button', { name: 'Crear' })).toBeDisabled();   // nombre vacío: no se crea
  fireEvent.change(name, { target: { value: 'Comparables' } });
  fireEvent.click(screen.getByRole('button', { name: 'Crear' }));
  expect(screen.getByRole('button', { name: 'Comparables', pressed: true })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'General', pressed: false })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'ANT' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'General' }));
  expect(screen.queryByRole('tab', { name: 'ANT' })).not.toBeInTheDocument();   // cada grupo tiene sus pestañas
  expect(screen.getByTestId('group')).toHaveTextContent('General');
});

test('el menú del grupo renombra y cierra', () => {
  render(<Bar initial={createGroup(start(), 'Comparables')}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Opciones del grupo Comparables' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Renombrar' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Nuevo nombre del grupo' }), { target: { value: 'Pares' } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
  expect(screen.getByRole('button', { name: 'Pares' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Opciones del grupo Pares' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Cerrar grupo' }));
  expect(screen.queryByRole('button', { name: 'Pares' })).not.toBeInTheDocument();
  expect(screen.queryByRole('group', { name: 'Grupos de pestañas' })).not.toBeInTheDocument();   // vuelve a haber uno solo
});

const state = { chats: [{ id: 'c1', project: 'p', title: 'Idea sobre NVDA', createdAt: '2026-11-01T10:00:00Z' }, { id: 'c2', project: 'otro', title: 'Ajeno' }], projects: [], providers: [] } as any;
function Menu({ onPick, onClose = () => {}, s = state }: { onPick: (t: string, id: string) => void; onClose?: () => void; s?: any }) {
  const anchor = useRef<HTMLButtonElement>(null);
  return <div style={{ position: 'relative' }}><button ref={anchor}>＋</button><LabOpenMenu anchor={anchor} projectId="p" state={s} symbols={['SPY', 'NVDA']} onPick={onPick} onClose={onClose}/></div>;
}
const tree = { tree: [{ name: 'notas', path: 'notas', kind: 'folder', children: [{ name: 'idea.md', path: 'notas/idea.md', kind: 'file' }, { name: 'precios.csv', path: 'notas/precios.csv', kind: 'file' }, { name: 'config.json', path: 'notas/config.json', kind: 'file' }, { name: 'calc.py', path: 'notas/calc.py', kind: 'file' }, { name: 'tablero.html', path: 'tablero.html', kind: 'file' }] }] };
const overview = { project: 'p', boards: [{ path: 'tableros/nvda.html', name: 'nvda.html', modified: '2026-11-01T10:00:00Z' }], agents: [], strategies: [], files: [], chats: [] };
/** Responde por ruta: el árbol de archivos y el overview del proyecto (de donde salen los tableros). */
const serve = () => request.mockImplementation(async (path: string) => path.endsWith('/overview') ? overview : tree);

test('＋ Abrir: muestra sólo recursos del proyecto, filtra por tipo y se navega con flechas y Enter', async () => {
  serve();
  const pick = jest.fn();
  render(<Menu onPick={pick}/>);
  expect(screen.getByRole('combobox', { name: 'Buscar para abrir' })).toHaveFocus();
  expect(await screen.findByRole('option', { name: /idea\.md/ })).toBeInTheDocument();
  expect(screen.queryByRole('option', { name: /Ajeno/ })).not.toBeInTheDocument();   // chat de otro proyecto
  fireEvent.click(screen.getByRole('button', { name: 'Gráficos' }));
  expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual(['SPYGráfico', 'NVDAGráfico']);
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' });
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
  expect(pick).toHaveBeenCalledWith('chart', 'NVDA');
});

test('＋ Abrir: lo tipeado que parece símbolo ofrece abrir ese gráfico; sin coincidencias lo dice', async () => {
  serve();
  const pick = jest.fn();
  render(<Menu onPick={pick}/>);
  await screen.findByRole('option', { name: /idea\.md/ });
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'xyz' } });
  fireEvent.click(await screen.findByRole('option', { name: /Abrir gráfico de XYZ/ }));
  expect(pick).toHaveBeenCalledWith('chart', 'XYZ');
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'no existe nada así' } });
  expect(await screen.findByText('Sin resultados')).toBeInTheDocument();
});

test('＋ Abrir: una fuente caída no se confunde con «sin resultados» y se puede reintentar', async () => {
  request.mockImplementation(async (path: string) => { if (path.endsWith('/overview')) return overview; throw new Error('caído'); });
  render(<Menu onPick={() => {}}/>);
  expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo consultar Documentos');
  expect(screen.queryByText('Sin resultados')).not.toBeInTheDocument();
  request.mockImplementation(async (path: string) => path.endsWith('/overview') ? overview : tree);
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByRole('option', { name: /idea\.md/ })).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
});

test('＋ Abrir: Escape cierra', async () => {
  serve();
  const close = jest.fn();
  render(<Menu onPick={() => {}} onClose={close}/>);
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' });
  expect(close).toHaveBeenCalled();
  await screen.findByRole('option', { name: /idea\.md/ });
});

test('＋ Abrir: «Documentos» muestra sólo lo que se lee (md, txt, csv); json, py y html quedan en el explorador', async () => {
  serve();
  render(<Menu onPick={() => {}}/>);
  await screen.findByRole('option', { name: /idea\.md/ });
  fireEvent.click(screen.getByRole('button', { name: 'Documentos' }));
  const names = screen.getAllByRole('option').map(o => o.textContent);
  expect(names.some(n => /idea\.md/.test(n!))).toBe(true);
  expect(names.some(n => /precios\.csv/.test(n!))).toBe(true);
  expect(names.some(n => /Archivos del proyecto/.test(n!))).toBe(true);
  expect(names.some(n => /config\.json|calc\.py|tablero\.html/.test(n!))).toBe(false);
});

test('＋ Abrir: «Tableros» lista los tableros del overview y se abren como pestaña board', async () => {
  serve();
  const pick = jest.fn();
  render(<Menu onPick={pick}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Tableros' }));
  fireEvent.click(await screen.findByRole('option', { name: /nvda/ }));
  expect(pick).toHaveBeenCalledWith('board', 'tableros/nvda.html');
});
