import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { useLabLayout } from '../../store/useLabLayout';
import { WorkspaceNav } from './WorkspaceNav';
let mockAdmin = false;
jest.mock('../../store/useCurrentUserStore', () => ({ useCurrentUserStore: (select: any) => select({ user: { username: 'demo', isAdmin: mockAdmin } }) }));
beforeEach(() => { try { localStorage.clear(); } catch { /* sin guardado */ } useLabLayout.setState({ listHidden: false }); });
test('los destinos permanecen al entrar al chat, sin duplicados; en el chat la barra queda en íconos', () => {
  mockAdmin = false; const change = jest.fn();
  const { rerender } = render(<WorkspaceNav active="gex" onChange={change}/>);
  for (const name of ['Inicio','Mercado','Macro','Estrategias','Chat','Agentes']) expect(screen.getAllByRole('button',{ name })).toHaveLength(1);
  for (const name of ['Mesa de operación','Posiciones','Seguimiento RPF','Seguimiento SHADOW']) expect(screen.queryByRole('button',{ name })).not.toBeInTheDocument();
  expect(screen.queryByRole('button',{ name:'Cartera' })).not.toBeInTheDocument(); // la cartera vive en Inicio y se expande ahí (15/10; owner 07/12)
  rerender(<WorkspaceNav active="lab" onChange={change}/>);
  expect(screen.getByRole('button',{ name:'Chat' })).toHaveAttribute('aria-current','page');
  expect(document.querySelector('.workspace-navigation')).toHaveClass('compact');
  expect(screen.getByRole('button',{ name:'Estrategias' })).toBeInTheDocument();
});
test('administración sólo aparece en el menú de un admin; usuario puede salir', () => {
  mockAdmin = true; const change=jest.fn(), logout=jest.fn();
  const { rerender }=render(<WorkspaceNav active="inicio" onChange={change} onLogout={logout}/>);
  expect(screen.queryByRole('menuitem',{ name:'Administración' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{ name:'Menú de usuario' }));
  fireEvent.click(screen.getByRole('menuitem',{ name:'Administración' })); expect(change).toHaveBeenCalledWith('admin');
  mockAdmin=false; rerender(<WorkspaceNav active="inicio" onChange={change} onLogout={logout}/>);
  fireEvent.click(screen.getByRole('button',{ name:'Menú de usuario' }));
  expect(screen.queryByRole('menuitem',{ name:'Administración' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('menuitem',{ name:'Salir' })); expect(logout).toHaveBeenCalled();
});
test('Macro tiene su propia entrada y se despliega en Global y Argentina (WS-0095)',()=>{
 try{localStorage.removeItem('galecore:macro:last');}catch{}
 const change=jest.fn();
 const {rerender}=render(<WorkspaceNav active="gex" onChange={change}/>);
 expect(screen.queryByRole('button',{name:'Global'})).not.toBeInTheDocument();   // cerrado fuera de Macro
 fireEvent.click(screen.getByRole('button',{name:'Macro'}));expect(change).toHaveBeenLastCalledWith('macro');   // por defecto Global
 rerender(<WorkspaceNav active="macro" onChange={change}/>);
 expect(screen.getByRole('button',{name:'Macro'})).toHaveAttribute('aria-expanded','true');
 expect(screen.getByRole('button',{name:'Global'})).toHaveAttribute('aria-current','page');
 expect(screen.getByRole('button',{name:'Argentina'})).not.toHaveAttribute('aria-current');
 expect(screen.getByRole('button',{name:'Mercado'})).not.toHaveAttribute('aria-current');
 fireEvent.click(screen.getByRole('button',{name:'Argentina'}));expect(change).toHaveBeenLastCalledWith('macro-ar');
 rerender(<WorkspaceNav active="macro-ar" onChange={change}/>);
 expect(screen.getByRole('button',{name:'Argentina'})).toHaveAttribute('aria-current','page');
 rerender(<WorkspaceNav active="gex" onChange={change}/>);
 fireEvent.click(screen.getByRole('button',{name:'Macro'}));expect(change).toHaveBeenLastCalledWith('macro-ar');   // vuelve al último hijo usado
});


test('en el Chat la barra es un riel fijo de íconos, sin franja ni aparición; fuera del Chat sigue con textos y grupos', () => {
  const change=jest.fn();
  const {container,rerender}=render(<WorkspaceNav active="lab" onChange={change}/>);
  expect(container.querySelector('.workspace-nav-reveal')).toBeNull();
  expect(screen.queryByRole('button',{name:'Mostrar navegación'})).not.toBeInTheDocument();
  expect(container.querySelector('.workspace-navigation')).toHaveClass('compact');
  expect(container.querySelector('.workspace-group-label')).toBeNull();
  expect(container.querySelector('#workspace-rail-slot')).toBeInTheDocument();
  const chat=screen.getByRole('button',{name:'Chat'});
  expect(chat).toHaveAttribute('aria-current','page'); expect(chat).toHaveAttribute('title','Chat · clic para mostrar u ocultar los proyectos (Ctrl+B)');
  const nav=screen.getByRole('navigation').querySelectorAll('button'); expect(nav[nav.length-1]).toBe(chat);   // Chat es el último ícono de la navegación
  fireEvent.click(screen.getByRole('button',{name:'Mercado'}));expect(change).toHaveBeenCalledWith('gex');
  fireEvent.click(screen.getByRole('button',{name:'Configuración'}));expect(change).toHaveBeenCalledWith('config');
  fireEvent.click(screen.getByRole('button',{name:'Menú de usuario'}));
  expect(screen.getByRole('menu')).toBeInTheDocument();
  rerender(<WorkspaceNav active="gex" onChange={change}/>);
  expect(container.querySelector('.workspace-navigation')).not.toHaveClass('compact');
  expect(container.querySelector('.workspace-group-label')).toBeInTheDocument();
  expect(container.querySelector('#workspace-rail-slot')).toBeNull();
  expect(screen.queryByRole('button',{name:/proyectos/})).not.toBeInTheDocument();
});

test('en el Chat el clic en «Chat» y Ctrl+B alternan la lista de proyectos y lo recuerdan; fuera del Chat no hacen nada', () => {
  const change=jest.fn();
  const {rerender}=render(<WorkspaceNav active="lab" onChange={change}/>);
  expect(screen.queryByRole('button',{name:/proyectos$/})).not.toBeInTheDocument();   // el botón vive en la cabecera de la lista, no en el riel
  fireEvent.click(screen.getByRole('button',{name:'Chat'}));
  expect(useLabLayout.getState().listHidden).toBe(true); expect(localStorage.getItem('galecore:lab:list-hidden')).toBe('1');
  fireEvent.click(screen.getByRole('button',{name:'Chat'}));
  expect(useLabLayout.getState().listHidden).toBe(false); expect(change).not.toHaveBeenCalled();
  const box=document.createElement('textarea'); document.body.appendChild(box); box.focus();
  expect(fireEvent.keyDown(box,{key:'b',ctrlKey:true})).toBe(false);   // preventDefault
  expect(useLabLayout.getState().listHidden).toBe(true);
  fireEvent.keyDown(box,{key:'b',metaKey:true});
  expect(useLabLayout.getState().listHidden).toBe(false); expect(localStorage.getItem('galecore:lab:list-hidden')).toBe('0');
  rerender(<WorkspaceNav active="gex" onChange={change}/>);
  fireEvent.keyDown(box,{key:'b',ctrlKey:true}); expect(useLabLayout.getState().listHidden).toBe(false);
  box.remove();
});
