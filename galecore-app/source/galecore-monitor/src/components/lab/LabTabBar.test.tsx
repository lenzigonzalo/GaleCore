import React, { useRef, useState } from 'react';
import { createEvent, fireEvent, render, screen } from '@testing-library/react';
import { LabTabBar } from './LabTabBar';
import { Workspace, WorkTab, activeProject, activeTab, createSub, emptyWorkspace, focusProject, makeTab, openTab, openSplit, focusTab } from './labTabs';
import { projectColor } from './labColors';
import { resetLabOrganization, useLabOrganization } from '../../store/useLabOrganization';
import { isTextField, workspaceActions } from './labActions';

beforeEach(() => { Element.prototype.scrollIntoView = jest.fn(); localStorage.clear(); resetLabOrganization(); });

function Bar({ initial, onCreate = () => {} }: { initial: Workspace; onCreate?: () => void }) {
  const [ws, setWs] = useState(initial);
  const [added, setAdded] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const label = (t: WorkTab) => t.alias || (t.type === 'home' ? 'Portada' : t.id);
  const org = useLabOrganization(s => s.organization), organize = useLabOrganization(s => s.organize);
  const on = { ...workspaceActions(setWs), color: (project: string, c: string) => organize(o => ({ ...o, colors: { ...o.colors, ['p:' + project]: c as any } })) };
  return <div ref={box} style={{ position: 'relative' }}><LabTabBar ws={ws} container={box} nameOf={id => ws.prefs[id]?.alias || 'Proyecto ' + id} colorOf={id => projectColor(org, id)} projects={[{ id: 'a', name: 'Proyecto a' }, { id: 'b', name: 'Proyecto b' }, { id: 'c', name: 'Proyecto c' }, { id: 'd', name: 'Otro d' }]} labelOf={label} on={on}
    addOpen={added} onAdd={project => setAdded(project)} onOpenProject={id => setWs(w => focusProject(w, id))} onCreateProject={onCreate} expanded={false} onExpand={() => {}}/><output data-testid="added">{added}</output><output data-testid="active">{activeTab(ws).id}</output><output data-testid="project">{activeProject(ws)}</output><output data-testid="color">{projectColor(org, 'a')}</output></div>;
}
const start = () => openTab(['NVDA', 'ANT'].reduce((w, s) => openTab(w, makeTab('chart', s, 'a')), emptyWorkspace('a')), makeTab('chat', 'SPY', 'b'));

test('un grupo por proyecto abierto; clic en la etiqueta colapsa y expande; las pestañas se enfocan con clic y se cierran con el clic medio', () => {
  render(<Bar initial={start()}/>);
  expect(screen.getByRole('group', { name: 'Proyecto Proyecto a' })).toBeInTheDocument();
  expect(screen.getByRole('group', { name: 'Proyecto Proyecto b' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'SPY', selected: true })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'NVDA' }));
  expect(screen.getByTestId('active')).toHaveTextContent('NVDA');
  fireEvent.click(screen.getByRole('button', { name: /^Grupo Proyecto a/ }));          // colapsa a: sólo la etiqueta; el foco pasa al vecino
  expect(screen.queryByRole('tab', { name: 'NVDA' })).not.toBeInTheDocument();
  expect(screen.getByTestId('project')).toHaveTextContent('b');
  fireEvent.click(screen.getByRole('button', { name: /^Grupo Proyecto a/ }));
  expect(screen.getByRole('tab', { name: 'NVDA' })).toBeInTheDocument();
  fireEvent(screen.getByRole('tab', { name: 'NVDA' }).parentElement!, new MouseEvent('auxclick', { bubbles: true, button: 1 }));
  expect(screen.queryByRole('tab', { name: 'NVDA' })).not.toBeInTheDocument();
});

test('clic derecho en una pestaña: Mover a › Nuevo subgrupo… pide el nombre y la pastilla del subgrupo aparece con la pestaña', () => {
  render(<Bar initial={start()}/>);
  fireEvent.contextMenu(screen.getByRole('tab', { name: 'ANT' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Nuevo subgrupo…' }));
  const name = screen.getByRole('textbox', { name: 'Nombre del subgrupo' });
  expect(screen.getByRole('button', { name: 'Crear' })).toBeDisabled();   // nombre vacío: no se crea
  fireEvent.change(name, { target: { value: 'Pares' } });
  fireEvent.click(screen.getByRole('button', { name: 'Crear' }));
  expect(screen.getByRole('button', { name: 'Pares', expanded: true })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Pares' }));          // colapsar el subgrupo esconde sus pestañas
  expect(screen.queryByRole('tab', { name: 'ANT' })).not.toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'NVDA' })).toBeInTheDocument();
});

test('clic derecho en la etiqueta: renombra (alias local), cambia el color y cierra el grupo', () => {
  render(<Bar initial={start()}/>);
  fireEvent.contextMenu(screen.getByRole('button', { name: /^Grupo Proyecto a/ }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Renombrar' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Nuevo nombre del grupo' }), { target: { value: 'Mesa' } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
  expect(screen.getByRole('button', { name: /^Grupo Mesa/ })).toBeInTheDocument();
  fireEvent.contextMenu(screen.getByRole('button', { name: /^Grupo Mesa/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Color Rosa' }));
  expect(screen.getByTestId('color')).toHaveTextContent('#f2abc6');
  expect(useLabOrganization.getState().organization.colors['p:a']).toBe('rose');   // el mismo color que ve la lista de la izquierda
  fireEvent.contextMenu(screen.getByRole('button', { name: /^Grupo Mesa/ }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Cerrar grupo' }));
  expect(screen.queryByRole('button', { name: /^Grupo Mesa/ })).not.toBeInTheDocument();
});

test('fijar deja la pestaña compacta, sin ×, con su nombre en el tooltip', () => {
  render(<Bar initial={start()}/>);
  fireEvent.contextMenu(screen.getByRole('tab', { name: 'NVDA' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Fijar' }));
  const tab = screen.getByRole('tab', { name: 'NVDA' });
  expect(tab).toHaveAttribute('title', 'NVDA');
  expect(tab.textContent).toBe('');                                          // sólo ícono
  expect(screen.queryByRole('button', { name: 'Cerrar NVDA' })).not.toBeInTheDocument();
});

test('arrastrar una pestaña antes de otra la reordena; Abrir a la derecha marca las dos pestañas visibles', () => {
  render(<Bar initial={start()}/>);
  const labels = () => screen.getAllByRole('tab').map(t => t.getAttribute('title'));
  expect(labels()).toEqual(['NVDA', 'ANT', 'SPY']);                          // la Portada no es una pestaña: es la casita del grupo
  const dt = { data: {} as Record<string, string>, setData(k: string, v: string) { this.data[k] = v; }, getData(k: string) { return this.data[k]; }, effectAllowed: '' };
  const ant = screen.getByRole('tab', { name: 'ANT' }).parentElement!, nvda = screen.getByRole('tab', { name: 'NVDA' }).parentElement!;
  fireEvent.dragStart(ant, { dataTransfer: dt });
  fireEvent.dragOver(nvda, { dataTransfer: dt, clientX: 0 });
  expect(nvda.className).toContain('drop-before');                           // indicador de inserción
  fireEvent.drop(nvda, { dataTransfer: dt });
  expect(labels()).toEqual(['ANT', 'NVDA', 'SPY']);
  fireEvent.contextMenu(screen.getByRole('tab', { name: 'NVDA' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Abrir a la derecha' }));
  expect(screen.getByRole('tab', { name: 'NVDA', selected: true })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'SPY' }).parentElement!.className).toContain('vis');   // la otra mitad también se marca
});

test('Ctrl+Mayús+flechas no pisa la selección de texto: inputs, textareas y contenteditable cuentan como campos', () => {
  const div = document.createElement('div'), ce = document.createElement('div'), inner = document.createElement('span');
  ce.setAttribute('contenteditable', 'true'); ce.appendChild(inner);
  expect(isTextField(document.createElement('textarea'))).toBe(true);
  expect(isTextField(document.createElement('input'))).toBe(true);
  expect(isTextField(inner)).toBe(true);
  expect(isTextField(div)).toBe(false);
  expect(isTextField(null)).toBe(false);
});

test('la casita del grupo enfoca la Portada del proyecto y se marca cuando es la vista enfocada', () => {
  render(<Bar initial={start()}/>);
  expect(screen.queryByRole('tab', { name: 'Portada' })).not.toBeInTheDocument();
  const home = screen.getByRole('button', { name: 'Portada de Proyecto a' });
  expect(home).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(home);
  expect(screen.getByTestId('project')).toHaveTextContent('a');
  expect(screen.getByTestId('active')).toHaveTextContent('home');
  expect(screen.getByRole('button', { name: 'Portada de Proyecto a' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button', { name: 'Portada de Proyecto a' })).toHaveClass('on');
  fireEvent.click(screen.getByRole('tab', { name: 'ANT' }));                // enfocar otra pestaña suelta la marca
  expect(screen.getByRole('button', { name: 'Portada de Proyecto a' })).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(screen.getByRole('button', { name: 'Portada de Proyecto b' }));
  expect(screen.getByTestId('project')).toHaveTextContent('b');
});

test('las fijadas de todos los proyectos van juntas al principio, sólo ícono, con un punto del color de su proyecto, y se ven con el proyecto colapsado', () => {
  render(<Bar initial={start()}/>);
  for (const name of ['SPY', 'NVDA']) { fireEvent.contextMenu(screen.getByRole('tab', { name })); fireEvent.click(screen.getByRole('menuitem', { name: 'Fijar' })); }
  const pins = screen.getByRole('group', { name: 'Pestañas fijadas' });
  expect(Array.from(pins.querySelectorAll('[role=tab]')).map(t => t.getAttribute('title'))).toEqual(['NVDA', 'SPY']);   // en el orden de los grupos
  expect(pins.querySelectorAll('.wt-dot')).toHaveLength(2);
  expect(screen.queryByRole('button', { name: 'Cerrar NVDA' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /^Grupo Proyecto a/ }));
  expect(screen.getByRole('tab', { name: 'NVDA' })).toBeInTheDocument();     // el proyecto está colapsado y la fijada sigue a la vista
  fireEvent.contextMenu(screen.getByRole('tab', { name: 'NVDA' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Desfijar' }));
  expect(screen.queryByRole('group', { name: 'Pestañas fijadas' })!.querySelectorAll('[role=tab]')).toHaveLength(1);
});

test('la × de cada pestaña está siempre en el DOM y cierra', () => {
  render(<Bar initial={start()}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar ANT' }));
  expect(screen.queryByRole('tab', { name: 'ANT' })).not.toBeInTheDocument();
});

test('sin botón «Una sola vista»: con la división, el clic derecho de cualquiera de las dos pestañas ofrece «Quitar de la vista»', () => {
  const base = start(), nvda = base.groups[0].tabs[1], spy = base.groups[1].tabs[1];   // un gráfico y un chat (dos gráficos no caben)
  const ws = openSplit(focusTab(base, nvda.uid), spy.uid);
  render(<Bar initial={ws}/>);
  expect(screen.queryByText('Una sola vista')).not.toBeInTheDocument();
  fireEvent.contextMenu(screen.getAllByRole('tab').find(t => t.getAttribute('title') === 'NVDA')!);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Quitar de la vista' }));
  expect(screen.getByTestId('active')).toHaveTextContent('SPY');                // la otra queda como vista única enfocada
  fireEvent.contextMenu(screen.getByRole('tab', { name: 'SPY' }));
  expect(screen.queryByRole('menuitem', { name: 'Quitar de la vista' })).not.toBeInTheDocument();   // ya no hay división
});

const dnd = () => ({ data: {} as Record<string, string>, setData(k: string, v: string) { this.data[k] = v; }, getData(k: string) { return this.data[k]; }, effectAllowed: '', types: [] as string[] });

test('arrastrar la píldora de un proyecto sobre otra reordena los grupos (antes o después), con el mismo indicador que las pestañas', () => {
  render(<Bar initial={start()}/>);
  const names = () => screen.getAllByRole('button', { name: /^Grupo / }).map(b => b.getAttribute('aria-label'));
  expect(names()).toEqual(['Grupo Proyecto a', 'Grupo Proyecto b']);
  const dt = dnd(), a = screen.getByRole('button', { name: 'Grupo Proyecto a' }).parentElement!, b = screen.getByRole('button', { name: 'Grupo Proyecto b' }).parentElement!;
  fireEvent.dragStart(b, { dataTransfer: dt });
  fireEvent.dragOver(a, { dataTransfer: dt, clientX: 0 });
  expect(a.className).toContain('drop-before');
  fireEvent.drop(a, { dataTransfer: dt });
  expect(names()).toEqual(['Grupo Proyecto b', 'Grupo Proyecto a']);
  fireEvent.dragStart(a, { dataTransfer: dt });
  const over = createEvent.dragOver(b, { dataTransfer: dt }); Object.defineProperty(over, 'clientX', { value: 9999 });   // jsdom no copia clientX al evento de arrastre
  fireEvent(b, over);
  expect(b.className).toContain('drop-after');
  fireEvent.drop(b, { dataTransfer: dt });
  expect(names()).toEqual(['Grupo Proyecto b', 'Grupo Proyecto a']);          // a ya estaba después de b
});

test('arrastrar la píldora de un subgrupo sobre otra del mismo proyecto reordena los subgrupos', () => {
  let ws = start();
  const [, nvda, ant] = ws.groups[0].tabs;
  ws = createSub(createSub(ws, 'a', 'Uno', nvda.uid), 'a', 'Dos', ant.uid);
  render(<Bar initial={ws}/>);
  const pills = () => Array.from(document.querySelectorAll('.wt-sub')).map(b => b.textContent);
  expect(pills()).toEqual(['Uno', 'Dos']);
  const dt = dnd();
  fireEvent.dragStart(screen.getByRole('button', { name: 'Dos' }), { dataTransfer: dt });
  fireEvent.dragOver(screen.getByRole('button', { name: 'Uno' }), { dataTransfer: dt, clientX: 0 });
  expect(screen.getByRole('button', { name: 'Uno' }).className).toContain('drop-before');
  fireEvent.drop(screen.getByRole('button', { name: 'Uno' }), { dataTransfer: dt });
  expect(pills()).toEqual(['Dos', 'Uno']);
});

test('＋ por proyecto: cada grupo expandido trae el suyo, con «Agregar a <nombre>»; el colapsado no', () => {
  render(<Bar initial={start()}/>);
  expect(screen.getByRole('button', { name: 'Agregar a Proyecto a' })).toHaveAttribute('title', 'Agregar a Proyecto a');
  expect(screen.getByRole('button', { name: 'Agregar a Proyecto b' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Abrir' })).not.toBeInTheDocument();
  // va justo después de la última pestaña del grupo
  const a = screen.getByRole('group', { name: 'Proyecto Proyecto a' });
  expect(a.lastElementChild).toBe(screen.getByRole('button', { name: 'Agregar a Proyecto a' }));
  fireEvent.click(screen.getByRole('button', { name: 'Agregar a Proyecto b' }));
  expect(screen.getByTestId('added')).toHaveTextContent('b');
  fireEvent.click(screen.getByRole('button', { name: /^Grupo Proyecto a/ }));
  expect(screen.queryByRole('button', { name: 'Agregar a Proyecto a' })).not.toBeInTheDocument();
});

test('Abrir proyecto: lista sólo los proyectos que no están en la barra, filtra, abre uno como grupo nuevo y ofrece «Proyecto nuevo»', () => {
  const create = jest.fn();
  render(<Bar initial={start()} onCreate={create}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Abrir proyecto' }));
  const list = screen.getByRole('listbox', { name: 'Proyectos' });
  expect(Array.from(list.querySelectorAll('li')).map(li => li.textContent)).toEqual(['Proyecto c', 'Otro d', 'Proyecto nuevo']);   // a y b ya están abiertos
  fireEvent.change(screen.getByRole('combobox', { name: 'Buscar proyecto' }), { target: { value: 'otro' } });
  expect(Array.from(list.querySelectorAll('li')).map(li => li.textContent)).toEqual(['Otro d', 'Proyecto nuevo']);
  fireEvent.click(screen.getByRole('option', { name: 'Otro d' }));
  expect(screen.queryByRole('dialog', { name: 'Abrir proyecto' })).not.toBeInTheDocument();
  expect(screen.getByTestId('project')).toHaveTextContent('d');
  fireEvent.click(screen.getByRole('button', { name: 'Abrir proyecto' }));
  fireEvent.click(screen.getByRole('option', { name: 'Proyecto nuevo' }));
  expect(create).toHaveBeenCalledTimes(1);
});
