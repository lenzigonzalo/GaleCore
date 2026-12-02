import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Lab } from './Lab';
import { seedChat } from '../components/lab/labSeed.testutil';
import { useLabLayout } from '../store/useLabLayout';
import { useLabOrganization } from '../store/useLabOrganization';
import { emptyOrganization } from '../components/lab/labColors';
jest.mock('../api/space', () => ({ fetchSpace: () => Promise.resolve({ items: [], shared: [] }), saveSpaceItem: () => Promise.resolve() }));
// Sin red en el test: las sugerencias del chat pedían /Lab/Suggestions de verdad (y Node 20.9 se cae al cerrar el socket).
jest.mock('../api/client', () => ({ __esModule: true, default: { get: jest.fn().mockResolvedValue({ data: { items: [] } }) } }));
import { labRequest } from '../api/lab';
jest.mock('../api/lab', () => ({ labRequest: jest.fn(), fetchPlatformSkills: () => Promise.resolve([]) }));
jest.mock('../components/lab/LabMarkdown', () => ({ LabMarkdown: () => null }));
jest.mock('./LabShadow', () => ({ LabShadow: () => null }));
beforeEach(() => {
  sessionStorage.clear(); localStorage.clear(); jest.clearAllMocks();
  useLabLayout.setState({ listHidden: false }); useLabOrganization.setState({ organization: emptyOrganization() });
  (labRequest as jest.Mock).mockResolvedValue({ projects: [{ id: 'personal', label: 'Personal', type: 'personal' }], chats: [], providers: [{ id: 'codex', label: 'Codex', installed: true }] });
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
});
const newChat = async () => fireEvent.click(await screen.findByText('Nuevo chat', { selector: '.wt-act' }));
test('browsing Claude history preserves the coherent Codex selection for a new chat', async () => {
  const history={id:'history',project:'personal',provider:'claude',model:'opus',effort:'high',title:'Anterior',state:'idle',messages:[]};
  const metadata={projects:[{id:'personal',label:'Personal',type:'personal'}],chats:[history],providers:[{id:'codex',installed:true},{id:'claude',installed:true}],chatOptions:{codex:{models:['gpt-fixture'],efforts:['high']},claude:{models:['opus'],efforts:['high']}}};
  (labRequest as jest.Mock).mockImplementation((path,body)=>Promise.resolve(path==='/workspaces'?metadata:path==='/chats'?{...history,id:'new',...body}:history));
  render(<Lab onMonitor={()=>{}}/>);
  await screen.findByRole('button',{name:'Personal'});
  await newChat();
  fireEvent.click(await screen.findByRole('button',{name:/Proveedor y modelo/}));
  fireEvent.click(screen.getByRole('option',{name:'Codex — GPT-fixture'}));
  fireEvent.click(screen.getByRole('button',{name:'Personal'}));
  fireEvent.click(screen.getByRole('button',{name:'Anterior'}));
  await screen.findByRole('button',{name:'Proveedor y modelo: Claude - Opus'});
  fireEvent.click(screen.getByRole('tab',{name:'Chat nuevo'}));   // el chat nuevo conserva su motor al volver del historial
  expect(screen.getByRole('button',{name:'Proveedor y modelo: Codex - GPT-fixture'})).toBeInTheDocument();
  fireEvent.change(screen.getByRole('textbox',{name:'Mensaje al proyecto'}),{target:{value:'fixture'}});
  fireEvent.click(screen.getByRole('button',{name:'Enviar mensaje'}));
  await waitFor(()=>expect(labRequest).toHaveBeenCalledWith('/chats',{project:'personal',provider:'codex',model:'gpt-fixture',effort:''}));
});
test('Lab mantiene proyectos y borrador, sin logo ni segundo control de barra', async () => {
  const props = { onMonitor: () => {}, onSidebarToggle: jest.fn() };
  const { rerender, container } = render(<Lab {...props} />);
  await screen.findByRole('button', { name: 'Personal' });
  await newChat();
  expect(screen.queryByRole('button', { name: 'Ir a Monitor' })).not.toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: 'Ocultar proyectos' })).toHaveLength(1);   // el de la cabecera de la lista; ya no hay otro en el riel ni en el header
  const composer = await screen.findByRole('textbox', { name: 'Mensaje al proyecto' });
  fireEvent.change(composer, { target: { value: 'Mi borrador' } });
  rerender(<Lab {...props} sidebarHidden />);
  expect(container.querySelector('.lab-chat-workspace')).toHaveClass('sidebar-hidden');
  expect(screen.queryByRole('separator', { name: 'Ancho de proyectos' })).not.toBeInTheDocument();
  expect(composer).toHaveValue('Mi borrador');
  rerender(<Lab {...props} sidebarHidden={false} />);
  expect(screen.getByRole('separator', { name: 'Ancho de proyectos' })).toBeInTheDocument();
  expect(composer).toHaveValue('Mi borrador');
});

test('cambiar conversaciones con carga demorada conserva el layout y descarta respuestas de otra selección', async () => {
  const first = { id: 'first', project: 'personal', provider: 'codex', title: 'Primera', state: 'idle', messages: [{ id: 'm1', role: 'user', text: 'Historial primero' }] };
  const second = { ...first, id: 'second', title: 'Segunda', messages: [{ id: 'm2', role: 'user', text: 'Historial segundo' }] };
  let resolveSecond!: (value: typeof second) => void;
  const pending = new Promise(resolve => { resolveSecond = resolve; });
  const metadata = { projects: [{ id: 'personal', label: 'Personal', type: 'personal' }], chats: [first, second], providers: [{ id: 'codex', installed: true }] };
  (labRequest as jest.Mock).mockImplementation((path: string) => path === '/chats/second' ? pending : Promise.resolve(path === '/workspaces' ? metadata : first));
  const { container } = render(<Lab onMonitor={() => {}} />);
  await screen.findByRole('button', { name: 'Personal' });
  const visible = () => within(container.querySelector('.wt-pane:not(.off)') as HTMLElement);
  fireEvent.click(screen.getByRole('tab', { name: 'Conversaciones' }));
  fireEvent.click(screen.getByRole('button', { name: /^Primera/ }));
  await screen.findByText('Historial primero');
  fireEvent.click(screen.getByRole('button', { name: /^Segunda/ }));
  expect(screen.getByText('Cargando conversación…')).toBeInTheDocument();
  expect(container.querySelector('.wt-pane:not(.off) .lab-chat-pane')).not.toHaveClass('empty');
  expect(screen.queryByRole('heading', { name: 'Tu espacio personal' })).not.toBeInTheDocument();
  expect(visible().queryByText('Historial primero')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Enviar mensaje' })).toBeDisabled();
  fireEvent.click(screen.getByRole('tab', { name: 'Primera' }));
  expect(visible().getByText('Historial primero')).toBeInTheDocument();
  await act(async () => { resolveSecond(second); await pending; });
  expect(visible().queryByText('Historial segundo')).not.toBeInTheDocument();   // la respuesta llega a su propia pestaña, no a la que se mira
  fireEvent.click(screen.getByRole('tab', { name: 'Segunda' }));
  expect(await visible().findByText('Historial segundo')).toBeInTheDocument();
  expect(container.querySelector('.wt-pane:not(.off) .lab-chat-pane')).not.toHaveClass('empty');
  fireEvent.click(screen.getByRole('tab', { name: 'Proyectos' }));
  fireEvent.click(screen.getByRole('button', { name: 'Personal' }));
  fireEvent.click(screen.getAllByRole('button', { name: /^Nuevo chat$/ })[0]);
  expect(screen.getByRole('heading', { name: 'Tu espacio personal' })).toBeInTheDocument();
  expect(container.querySelector('.wt-pane:not(.off) .lab-chat-pane')).toHaveClass('empty');
});

test('una conversación que falla al cargar muestra el error sin bienvenida de chat nuevo', async () => {
  seedChat('personal', 'missing');
  const base = (labRequest as jest.Mock).getMockImplementation()!;
  (labRequest as jest.Mock).mockImplementation((path: string) => path === '/chats/missing' ? Promise.reject(new Error('offline')) : base(path));
  const { container } = render(<Lab onMonitor={() => {}} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo recuperar esta conversación.');
  expect(screen.queryByText('Cargando conversación…')).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Tu espacio personal' })).not.toBeInTheDocument();
  expect(container.querySelector('.wt-pane:not(.off) .lab-chat-pane')).not.toHaveClass('empty');
  expect(screen.getByRole('button', { name: 'Enviar mensaje' })).toBeDisabled();
});

test('con la lista oculta desde el riel la columna no se dibuja, sin segundo botón ni tirador; al mostrarla vuelve', async () => {
  const { container } = render(<Lab onMonitor={() => {}} />);
  await screen.findByRole('button', { name: 'Personal' });
  expect(screen.queryByRole('button', { name: 'Mostrar proyectos' })).not.toBeInTheDocument();
  expect(screen.getByRole('separator', { name: 'Ancho de proyectos' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Ocultar proyectos' }));   // el botón de la cabecera de la lista
  expect(useLabLayout.getState().listHidden).toBe(true);
  expect(container.querySelector('.lab-chat-workspace')).toHaveClass('sidebar-hidden');
  expect(container.querySelector('.lab-chat-workspace')).not.toHaveClass('sidebar-collapsed');
  expect(screen.queryByRole('separator', { name: 'Ancho de proyectos' })).not.toBeInTheDocument();
  act(() => useLabLayout.getState().toggleList());
  expect(container.querySelector('.lab-chat-workspace')).not.toHaveClass('sidebar-hidden');
  expect(screen.getByRole('separator', { name: 'Ancho de proyectos' })).toBeInTheDocument();
});

test('con la lista oculta, los favoritos aparecen en el hueco del riel y su menú flotante abre portada, chat y nuevo chat', async () => {
  const host = document.createElement('div'); host.id = 'workspace-rail-slot'; document.body.appendChild(host);
  const chats = ['uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis'].map((t, i) => ({ id: 'c' + i, project: 'spy', provider: 'codex', title: t, state: 'idle', createdAt: new Date(2026, 0, i + 1).toISOString(), messages: [] }));
  const metadata = { projects: [{ id: 'personal', label: 'Personal', type: 'personal' }, { id: 'spy', label: 'SPY GEX', type: 'workspace' }], chats, providers: [{ id: 'codex', installed: true }] };
  (labRequest as jest.Mock).mockImplementation((path: string) => Promise.resolve(path === '/workspaces' ? metadata : chats[0]));
  useLabOrganization.setState({ organization: { ...emptyOrganization(), favorites: ['p:spy', 'c:c1', 'p:nada'] } });
  const { unmount } = render(<Lab active onMonitor={() => {}} />);
  await screen.findByRole('button', { name: 'Personal' });
  expect(host.querySelector('.rail-fav-chip')).toBeNull();   // con la lista visible no hay favoritos en el riel
  act(() => useLabLayout.getState().toggleList());
  const chip = await within(host).findByRole('button', { name: 'SPY GEX' });
  expect(host).toContainElement(chip); expect(chip).toHaveTextContent('SG'); expect(host.querySelectorAll('.rail-fav-chip')).toHaveLength(1);
  expect(chip).not.toHaveAttribute('aria-current');   // el activo es Personal
  fireEvent.mouseEnter(chip.parentElement!);
  const menu = await screen.findByRole('menu', { name: 'Proyecto SPY GEX' });
  expect(within(menu).getAllByRole('menuitem').map(b => b.textContent)).toEqual(['Portada', 'seis', 'cinco', 'cuatro', 'tres', 'dos', 'Nuevo chat']);
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'Portada' }));
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  await waitFor(() => expect(chip).toHaveAttribute('aria-current', 'true'));   // abrir la portada lo vuelve el proyecto activo (barrita)
  fireEvent.focus(chip);
  fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Nuevo chat' }));
  expect(await screen.findByRole('tab', { name: 'Chat nuevo' })).toBeInTheDocument();
  fireEvent.focus(chip);
  fireEvent.keyDown(chip, { key: 'Escape' });
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  unmount(); host.remove();
});

test('clic derecho en el fondo de un panel abre el menú corto de la pestaña; en un campo de texto o con texto seleccionado queda el nativo', async () => {
  render(<Lab onMonitor={() => {}} />);
  await screen.findByRole('button', { name: 'Personal' });
  await newChat();
  const composer = await screen.findByRole('textbox', { name: 'Mensaje al proyecto' });
  expect(fireEvent.contextMenu(composer)).toBe(true);   // sin preventDefault: menú nativo
  expect(screen.queryByRole('menuitem', { name: 'Cerrar pestaña' })).not.toBeInTheDocument();
  const pane = document.querySelector('.wt-pane:not(.off)') as HTMLElement;
  expect(fireEvent.contextMenu(pane)).toBe(false);
  expect(screen.getAllByRole('menuitem').map(e => e.textContent)).toEqual(['Cerrar pestaña', 'Abrir a la derecha']);
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('menuitem', { name: 'Cerrar pestaña' })).not.toBeInTheDocument();
  fireEvent.contextMenu(pane); fireEvent.click(screen.getByRole('menuitem', { name: 'Cerrar pestaña' }));
  expect(screen.queryByRole('tab', { name: 'Chat nuevo' })).not.toBeInTheDocument();
});
