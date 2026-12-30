import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import App from './App';

// WS-0157: la barra lateral en celular (8.7) y «Atrás» dentro de la app (8.2), con la barra y la cabecera reales.
jest.mock('./auth/supabase', () => ({getSession:async()=>({user:{id:'test'}}),signOut:async()=>{},supabase:{auth:{onAuthStateChange:()=>({data:{subscription:{unsubscribe:()=>{}}}})}}}));
jest.mock('./components/LoginScreen', () => ({LoginScreen:()=> <h1>Ingresar</h1>}));
jest.mock('./store/resetUserScoped', () => ({resetUserScopedStores:()=>{}}));
jest.mock('./api/rules', () => ({fetchAppConfig:async()=>({})}));
jest.mock('./api/account', () => ({fetchBalances:async()=>[],fetchPositions:async()=>[],describeAccountError:()=>''}));
jest.mock('./api/space', () => ({fetchSpace:async()=>({items:[]})}));
jest.mock('./api/lab', () => ({...jest.requireActual('./api/lab'),fetchLabProviderAuth:async()=>({providers:[]})}));
jest.mock('./store/useCurrentUserStore', () => ({useCurrentUserStore:(select:any)=>select({reload:()=>{}})}));
jest.mock('./store/useAppConfigStore', () => ({useAppConfigStore:()=>({setConfig:()=>{},setLoading:()=>{},setError:()=>{},tickers:[]})}));
jest.mock('./socket/useMarketSocket', () => ({useMarketSocket:()=>({status:'disconnected'})}));
jest.mock('./components/settings/SettingsModal', () => ({SettingsModal:({section}:any)=> <p>Configuración abierta en {section ?? 'usuario'}</p>,needsSetup:()=>false}));
jest.mock('./components/layout/StatusBar', () => ({StatusBar:()=>null}));
jest.mock('./components/layout/WorkspaceSearch', () => ({WorkspaceSearch:()=>null}));
jest.mock('./pages/Hoy', () => ({Hoy:({onBrokers}:any)=> <><h1>Inicio del usuario</h1><button onClick={onBrokers}>A brokers</button></>}));
jest.mock('./pages/Macro', () => ({Macro:()=>null}));
jest.mock('./pages/Lab', () => ({Lab:({chartRequest}:any)=> <h1>Chat del usuario{chartRequest ? ' · gráfico ' + chartRequest.symbol : ''}</h1>}));
jest.mock('./pages/Admin', () => ({Admin:()=>null}));
jest.mock('./pages/Rpf', () => ({Rpf:()=>null}));
jest.mock('./pages/Shadow', () => ({Shadow:()=> <h1>Estrategias del usuario</h1>}));
jest.mock('./pages/Agentes', () => ({Agentes:()=>null}));
jest.mock('./components/ticker/LiveWatchlist', () => ({LiveWatchlist:()=>null}));
jest.mock('./pages/Gex', () => ({Gex:()=><h1>Mercado del usuario</h1>}));

const celular = (on: boolean) => { window.matchMedia = ((query: string) => ({ matches: on, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as any; };
beforeEach(() => { sessionStorage.clear(); localStorage.clear(); celular(false); window.history.replaceState(null, '', '/'); });
const nav = () => document.querySelector('.workspace-navigation') as HTMLElement | null;

test('en celular la barra arranca plegada; abierta deja el contenido inerte y se cierra con Escape, afuera o al elegir', async () => {
  celular(true);
  render(<App/>);
  await screen.findByText('Inicio del usuario');
  expect(nav()).toHaveClass('drawer'); expect(nav()).not.toHaveClass('open');
  const toggle = () => screen.getByRole('button', { name: /barra lateral/ });
  expect(toggle()).toHaveAccessibleName('Mostrar barra lateral');
  const open = () => { toggle().focus(); fireEvent.click(toggle()); expect(nav()).toHaveClass('open'); };
  open();
  expect(document.querySelector('main')).toHaveAttribute('inert');
  expect(nav()).toContainElement(document.activeElement as HTMLElement);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(nav()).not.toHaveClass('open'); expect(toggle()).toHaveFocus();
  expect(document.querySelector('main')).not.toHaveAttribute('inert');
  open();
  fireEvent.click(document.querySelector('.workspace-nav-backdrop')!);
  expect(nav()).not.toHaveClass('open');
  open();
  fireEvent.click(within(nav()!).getByRole('button', { name: 'Mercado' }));
  expect(await screen.findByText('Mercado del usuario')).toBeVisible();
  expect(nav()).not.toHaveClass('open');
  expect(localStorage.getItem('galecore:nav:hidden')).toBe('0');   // la preferencia de escritorio no se toca
});

test('en pantalla ancha la barra sigue como estaba', async () => {
  render(<App/>);
  await screen.findByText('Inicio del usuario');
  expect(nav()).not.toHaveClass('drawer');
  fireEvent.click(screen.getByRole('button', { name: 'Ocultar barra lateral' }));
  expect(nav()).toBeNull();
});

test('cada sección queda en el historial y «Atrás» vuelve a la anterior sin salir', async () => {
  render(<App/>);
  await screen.findByText('Inicio del usuario');
  const go = (name: string) => fireEvent.click(within(nav()!).getByRole('button', { name }));
  const atStart = window.history.length;
  expect(window.location.hash).toBe('#inicio');
  go('Mercado'); go('Estrategias');
  expect(window.location.hash).toBe('#estrategias');
  expect(window.history.length).toBe(atStart + 2);
  window.history.back();
  expect(await screen.findByText('Mercado del usuario')).toBeVisible();
  window.history.back();
  expect(await screen.findByText('Inicio del usuario')).toBeVisible();
  expect(window.history.length).toBe(atStart + 2);   // volver no agrega entradas
  window.history.forward();
  expect(await screen.findByText('Mercado del usuario')).toBeVisible();
});

test('un enlace directo abre su sección aunque haya otra recordada; uno raro no rompe nada', async () => {
  sessionStorage.setItem('galecore:screen:test', 'lab');
  window.history.replaceState(null, '', '/#estrategias');
  const first = render(<App/>);
  expect(await screen.findByText('Estrategias del usuario')).toBeVisible();
  first.unmount();
  window.history.replaceState(null, '', '/#cualquiera');
  sessionStorage.clear();
  render(<App/>);
  expect(await screen.findByText('Inicio del usuario')).toBeVisible();
});

test('al salir de la sesión la sección se quita de la dirección', async () => {
  render(<App/>);
  await screen.findByText('Inicio del usuario');
  fireEvent.click(within(nav()!).getByRole('button', { name: 'Mercado' }));
  expect(window.location.hash).toBe('#gex');
  fireEvent.click(document.querySelector('.workspace-navigation [aria-haspopup]')!);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Salir' }));
  expect(await screen.findByText('Ingresar')).toBeVisible();
  expect(window.location.hash).toBe('');
});

test('desde Inicio se abre Configuración en Brokers, sin salir de la sección', async () => {
  render(<App/>);
  fireEvent.click(await screen.findByRole('button', { name: 'A brokers' }));
  expect(screen.getByText('Configuración abierta en broker')).toBeInTheDocument();
  expect(window.location.hash).toBe('#inicio');
});
