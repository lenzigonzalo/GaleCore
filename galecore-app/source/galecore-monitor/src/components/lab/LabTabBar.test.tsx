import React, { useRef, useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { LabTabBar } from './LabTabBar';
import { Workspace, WorkTab, activeProject, activeTab, colorOf, emptyWorkspace, makeTab, openTab } from './labTabs';
import { isTextField, workspaceActions } from './labActions';

beforeEach(() => { Element.prototype.scrollIntoView = jest.fn(); });

function Bar({ initial }: { initial: Workspace }) {
  const [ws, setWs] = useState(initial);
  const plus = useRef<HTMLButtonElement>(null), box = useRef<HTMLDivElement>(null);
  const label = (t: WorkTab) => t.alias || (t.type === 'home' ? 'Portada' : t.id);
  return <div ref={box} style={{ position: 'relative' }}><LabTabBar ws={ws} container={box} nameOf={id => ws.prefs[id]?.alias || 'Proyecto ' + id} projects={[{ id: 'a', name: 'Proyecto a' }, { id: 'b', name: 'Proyecto b' }]} labelOf={label} on={workspaceActions(setWs)}
    menuOpen={false} onToggleMenu={() => {}} menuButton={plus} expanded={false} onExpand={() => {}}/><output data-testid="active">{activeTab(ws).id}</output><output data-testid="project">{activeProject(ws)}</output><output data-testid="color">{colorOf(ws, 'a')}</output></div>;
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
  fireEvent.click(screen.getByRole('button', { name: 'Color #ed6666' }));
  expect(screen.getByTestId('color')).toHaveTextContent('#ed6666');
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
  expect(labels()).toEqual(['Portada', 'NVDA', 'ANT', 'Portada', 'SPY']);
  const dt = { data: {} as Record<string, string>, setData(k: string, v: string) { this.data[k] = v; }, getData(k: string) { return this.data[k]; }, effectAllowed: '' };
  const ant = screen.getByRole('tab', { name: 'ANT' }).parentElement!, nvda = screen.getByRole('tab', { name: 'NVDA' }).parentElement!;
  fireEvent.dragStart(ant, { dataTransfer: dt });
  fireEvent.dragOver(nvda, { dataTransfer: dt, clientX: 0 });
  expect(nvda.className).toContain('drop-before');                           // indicador de inserción
  fireEvent.drop(nvda, { dataTransfer: dt });
  expect(labels()).toEqual(['Portada', 'ANT', 'NVDA', 'Portada', 'SPY']);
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
