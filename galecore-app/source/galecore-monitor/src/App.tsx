import React, { useState, useEffect, useRef } from 'react';
import './index.css';
import { LoginScreen } from './components/LoginScreen';
import { supabase, getSession, signOut } from './auth/supabase';
import { LiveWatchlist } from './components/ticker/LiveWatchlist';
import { StatusBar } from './components/layout/StatusBar';
import type { Tab } from './components/layout/TabNav';
import { DESTINATIONS } from './components/layout/navigation';
import { Hoy } from './pages/Hoy';
import { Macro } from './pages/Macro';
import { Argentina } from './pages/Argentina';
import { WorkspaceNav } from './components/layout/WorkspaceNav';
import { WorkspaceHeader } from './components/layout/WorkspaceHeader';
import './components/layout/SingleWorkspace.css';
import { Lab, ProjectRequest } from './pages/Lab';
import { forgetMarketSymbol, marketReturnOn, rememberMarketSymbol } from './store/marketReturn';
import { useGexStore } from './store/useGexStore';
import { SettingsModal, needsSetup } from './components/settings/SettingsModal';
import { fetchSpace } from './api/space';
import { useApplyTextSizes } from './components/settings/TextSizeSettings';
import { fetchLabProviderAuth } from './api/lab';
import { Admin } from './pages/Admin';
import { Rpf } from './pages/Rpf';
import { Gex, MarketIndicator } from './pages/Gex';
import { Shadow } from './pages/Shadow';
import { Agentes } from './pages/Agentes';
import { Trade, TradeRequest } from './pages/Trade';
import { AskChat, ChatOrigin, Target, TRADE_SYMBOL, PROJECT } from './api/hilo';
import type { ChatRef } from './components/lab/chatRefs';
import { useMarketSocket, ConnectionStatus } from './socket/useMarketSocket';
import { useAppConfigStore } from './store/useAppConfigStore';
import { useAccountStore } from './store/useAccountStore';
import { useCurrentUserStore } from './store/useCurrentUserStore';
import { resetUserScopedStores } from './store/resetUserScoped';
import { fetchAppConfig } from './api/rules';
import { fetchBalances, fetchPositions, describeAccountError } from './api/account';

const PHONE = '(max-width: 600px)';
function usePhone(): boolean {
  const [phone, setPhone] = useState(() => !!window.matchMedia?.(PHONE).matches);
  useEffect(() => {
    const query = window.matchMedia?.(PHONE);
    if (!query) return;
    const change = () => setPhone(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  return phone;
}

/** La sección que nombra un texto (`trade`, `#trade`); null si no es una pantalla. */
function sectionOf(value: string | null): Tab | null {
  const id = (value ?? '').replace(/^#/, '');
  return id === 'admin' ? 'admin' : DESTINATIONS.find(item => item.id === id)?.id ?? null;
}

interface DashboardProps {
  onLogout: () => void;
  userId: string;
}

function Dashboard({ onLogout, userId }: DashboardProps) {
  // F5 conserva la pantalla en esta pestaña y para esta persona (owner 31/10).
  const screenKey = 'galecore:screen:' + userId;
  // Un enlace directo (`#trade`) manda sobre la pantalla recordada.
  const [tab, setCurrentTab] = useState<Tab>(() => {
    const linked = sectionOf(window.location.hash);
    if (linked) return linked;
    try { return sectionOf(sessionStorage.getItem(screenKey)) || 'inicio'; }
    catch { return 'inicio'; }
  });
  useEffect(() => { try { sessionStorage.setItem(screenKey, tab); } catch { /* sin almacenamiento */ } }, [screenKey, tab]);
  useEffect(() => { forgetMarketSymbol(); }, []);   // el retorno a Mercado es de esta sesión, nunca de la persona anterior
  useEffect(() => { if (window.location.search) window.history.replaceState(null, '', window.location.pathname + window.location.hash); }, []);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [setup, setSetup] = useState(false);
  const [settingsSection, setSettingsSection] = useState<'broker'>();
  const [strategiesVisited, setStrategiesVisited] = useState(tab === 'estrategias');
  const [labVisited, setLabVisited] = useState(tab === 'lab');
  const [selectedSpec, setSelectedSpec] = useState<string | null>(null);
  const [projectRequest, setProjectRequest] = useState<ProjectRequest>();
  const [chatDraftRequest, setChatDraftRequest] = useState<{ project?: string; text: string; refs?: ChatRef[]; sequence: number }>();
  // Una rueda de Trade pedida desde el chat, el calendario o la cartera. Entrar por el menú la olvida.
  const [tradeRequest, setTradeRequest] = useState<TradeRequest>(), tradeSequence = useRef(0);
  const [chartRequest, setChartRequest] = useState<{ symbol: string; sequence: number }>();
  const [marketIndicator, setMarketIndicator] = useState<MarketIndicator>('price');
  const setTab = (next: Tab) => {
    if (next === 'config') { setSetup(false); setSettingsSection(undefined); setSettingsOpen(true); return; }
    if (next === 'rpf') { setSelectedSpec('rpf'); next = 'estrategias'; }
    if (next === 'shadow') next = 'estrategias';
    // Cartera e Inicio son una sola pantalla desde el 15/10 (owner): los enlaces viejos llevan a Inicio.
    if (next === 'operativa' || next === 'monitor') next = 'inicio';
    if (next === 'estrategias') setStrategiesVisited(true);
    if (next === 'lab') setLabVisited(true);
    if (next !== 'gex') setMarketIndicator('price');
    setTradeRequest(undefined);
    marketReturnOn(next);
    setCurrentTab(next);
  };
  /** «Preguntar en el chat» de una ficha de Hoy: abre el Lab en un chat nuevo con el borrador escrito. */
  const askInChat: AskChat = (project, text, refs) => { setChatDraftRequest(previous => ({ project: project ?? undefined, text, refs, sequence: (previous?.sequence || 0) + 1 })); setTab('lab'); };
  const openProject = (id: string, open?: ProjectRequest['open']) => { setProjectRequest(previous => ({ id, open, sequence: (previous?.sequence || 0) + 1 })); setTab('lab'); };
  const openBrokers = () => { setSetup(false); setSettingsSection('broker'); setSettingsOpen(true); };
  /** «Cobré pesos» vive en el proyecto Argentina del Chat: se llega también desde Macro · Argentina y el buscador. */
  const openPesos = () => openProject(PROJECT.pesos, { type: 'home', id: '' });
  // Vínculos de Mercado (WS-0144): el proyecto en su portada, la estrategia y el agente en su ficha dentro del proyecto.
  const fromMarket = (id: string, open: NonNullable<ProjectRequest['open']>) => { rememberMarketSymbol(); openProject(id, open); };
  const marketLinks = { onProject: (id: string) => fromMarket(id, { type: 'home', id: '' }), onStrategy: (id: string, strategy: string) => fromMarket(id, { type: 'strat', id: strategy }), onAgent: (id: string, agent: string) => fromMarket(id, { type: 'agent', id: agent }), onTrade: () => openTrade() } as const;
  const openTrade = (date?: string, origin?: ChatOrigin) => { setTab('trade'); setTradeRequest({ sequence: ++tradeSequence.current, date, origin }); };
  /** Muestra un símbolo en Mercado; falla con un mensaje si no se puede. */
  const showInMarket = async (symbol: string) => {
    let store = useGexStore.getState();
    if (!store.rules) { await store.loadRules(); store = useGexStore.getState(); }
    if (store.rulesError) throw new Error('No se pudo cargar Mercado.');
    if (!store.tickers.includes(symbol) && !store.adHocSearch?.enabled) throw new Error('La búsqueda de nuevos símbolos no está habilitada.');
    const selected = store.pinAdHoc(symbol);
    if (!selected) throw new Error('No se pudo abrir el símbolo.');
    store.setSelectedSymbol(selected);
    forgetMarketSymbol();
    if (tab !== 'gex') setMarketIndicator('price');
    setTab('gex');
  };
  /** De la cartera al lugar donde se trabaja ese símbolo: el que se opera, a Trade; los demás, a Mercado. */
  const openSymbol = (symbol: string): Promise<void> => symbol === TRADE_SYMBOL ? (openTrade(), Promise.resolve()) : showInMarket(symbol);
  /** Del chat a la pantalla de la referencia, recordando la conversación. */
  const openFromChat = (target: Target, origin: ChatOrigin): void | Promise<void> => { if (target.to === 'trade') openTrade(target.date, origin); else if (target.to === 'cartera') setTab('inicio'); else return showInMarket(target.symbol); };
  /** Un chat sin primer mensaje todavía no tiene id: sigue abierto en el Lab tal como quedó. */
  const openChat = (o: ChatOrigin) => { if (o.chat) openProject(o.project, { type: 'chat', id: o.chat }); else setTab('lab'); };
  const followStrategy = (spec: string) => { setSelectedSpec(spec); setTab('estrategias'); };
  const isLabWorkspace = tab === 'lab';
  // «Atrás» vuelve a la sección anterior (WS-0157): cada sección es una entrada del historial del navegador, sin salir de la app.
  const listed = useRef(false);
  useEffect(() => {
    const url = window.location.pathname + '#' + tab;
    if (!listed.current) window.history.replaceState(null, '', url);
    else if (window.location.hash !== '#' + tab) window.history.pushState(null, '', url);
    listed.current = true;
  }, [tab]);
  const goBack = useRef<() => void>(() => {});
  goBack.current = () => {
    const section = sectionOf(window.location.hash);
    if (!section) return;
    setSettingsOpen(false);
    if (section !== tab) setTab(section);
  };
  useEffect(() => {
    const pop = () => goBack.current();
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);
  const [watchlistOpen,setWatchlistOpen] = useState(false);
  // Barra lateral: oculta o visible y su ancho, recordados en este navegador (preferencia de vista, 14/10).
  const readPref = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
  const [navHidden, setNavHidden] = useState(() => readPref('galecore:nav:hidden') === '1');
  const [navWidth, setNavWidth] = useState(() => Number(readPref('galecore:nav:width')) || 230);
  useEffect(() => { try { localStorage.setItem('galecore:nav:hidden', navHidden ? '1' : '0'); localStorage.setItem('galecore:nav:width', String(navWidth)); } catch { /* sin guardado */ } }, [navHidden, navWidth]);
  const [watchlistWidth,setWatchlistWidth] = useState(420);
  // Celular (WS-0157): la barra es un cajón que arranca plegado, se abre encima y no toca la preferencia de escritorio.
  const phone = usePhone();
  const [drawer, setDrawer] = useState(false);
  const drawerOpen = phone && drawer;
  // En la PC, Trade ocupa toda la pantalla: el menú de GaleCore queda en su propio botón.
  const terminal = tab === 'trade' && !phone;
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => { setDrawer(false); }, [tab, phone, settingsOpen]);
  useEffect(() => {
    if (!drawerOpen) return;
    const main = mainRef.current;
    main?.setAttribute('inert', '');
    const nav = document.getElementById('workspace-navigation');
    (nav?.querySelector<HTMLElement>('[aria-current="page"]') ?? nav?.querySelector<HTMLElement>('button'))?.focus();
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') setDrawer(false); };
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key);
      main?.removeAttribute('inert');
      document.querySelector<HTMLElement>('.workspace-nav-toggle')?.focus();
    };
  }, [drawerOpen]);
  const [socketStatus, setSocketStatus] = useState<ConnectionStatus>('disconnected');

  const { setConfig, setLoading: setConfigLoading, setError: setConfigError, tickers } = useAppConfigStore();
  const { setBalances, setPositions, setLoadingBalances, setLoadingPositions, setErrorBalances, failPositions, lastUpdate } = useAccountStore();
  const reloadCurrentUser = useCurrentUserStore((s) => s.reload);

  const refreshAccount = () => {
    // Balances
    setLoadingBalances(true);
    fetchBalances()
      .then(setBalances)
      .catch((e) => setErrorBalances(describeAccountError(e)))
      .finally(() => setLoadingBalances(false));

    // Positions. Si fallan se vacían: dejar las de la lectura anterior es mostrarle a este operador
    // las posiciones de otro.
    setLoadingPositions(true);
    fetchPositions()
      .then(setPositions)
      .catch(failPositions)
      .finally(() => setLoadingPositions(false));
  };

  useEffect(() => {
    // Quién está logueado y qué le deja hacer la plataforma. Va primero porque de acá sale qué
    // pestañas se muestran y si los switches se ven habilitados: sin esto, un no-admin clickearía
    // para cobrar un 403.
    //
    // `reload` y no `load`: el store es de módulo y sobrevive al logout, así que la versión
    // idempotente se iba sin preguntar cuando alguien salía y entraba con otra cuenta sin recargar
    // la página — el tablero del segundo mostraba los permisos del primero. Este efecto corre una
    // vez por login (el Dashboard se monta recién cuando hay sesión), así que no es un fetch de más.
    reloadCurrentUser();

    // Config de la app (universo, estrategias, monitor)
    setConfigLoading(true);
    fetchAppConfig()
      .then(setConfig)
      .catch((e) => setConfigError(e.message ?? 'Error cargando la configuración'))
      .finally(() => setConfigLoading(false));

    refreshAccount();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let active = true;
    Promise.all([fetchSpace('profile'), fetchLabProviderAuth()]).then(([space, auth]) => {
      if (active && needsSetup(space.items, auth.providers)) { setSetup(true); setSettingsOpen(true); }
    }).catch(() => { /* Una lectura fallida no equivale a una cuenta sin configurar. */ });
    return () => { active = false; };
  }, []);

  const { status, subscribeSymbol, unsubscribeSymbol, subscribeLeg, unsubscribeLeg, acceptSuggestion, dismissSuggestion } = useMarketSocket(tickers);
  useEffect(() => { setSocketStatus(status); }, [status]);
  useApplyTextSizes();

  return (
    <div className={'workspace-shell flex flex-col' + (terminal ? '' : ' has-watchlist-dock') + (watchlistOpen && !terminal ? ' watchlist-expanded' : '')} style={{ height: '100vh', backgroundColor: 'var(--bg-primary)', '--watchlist-width': `${watchlistWidth}px` } as React.CSSProperties}>
        {!terminal && <WorkspaceHeader status={<StatusBar connectionStatus={socketStatus} lastUpdate={lastUpdate}/>} active={tab} onChange={setTab} onLogout={onLogout}
          onSymbol={showInMarket} onPesos={openPesos} navHidden={phone ? !drawer : navHidden} onNavToggle={phone ? () => setDrawer(v => !v) : isLabWorkspace ? undefined : () => setNavHidden(v => !v)} />}
      <div className="workspace-body flex flex-1">
      {phone ? <WorkspaceNav active={tab} onChange={next => { setDrawer(false); setTab(next); }} onLogout={onLogout} drawer={drawer ? 'open' : 'closed'} />
        : !terminal && (!navHidden || isLabWorkspace) && <WorkspaceNav active={tab} onChange={setTab} onLogout={onLogout} width={navWidth} onResize={setNavWidth} />}
      {drawerOpen && <div className="workspace-nav-backdrop" aria-hidden="true" onClick={() => setDrawer(false)}/>}
      <div className="flex flex-col flex-1 min-w-0" style={{ position: 'relative' }}>




        <main ref={mainRef} className={"dashboard-main flex-1 " + (isLabWorkspace ? "lab-dashboard-main" : tab === 'trade' ? "trade-dashboard-main" : "overflow-auto")} style={{ position: 'relative' }}>
          <>
          {tab === 'inicio' && <Hoy onNavigate={setTab} onAskChat={askInChat} onSymbol={openSymbol} onTrade={() => openTrade()} onBrokers={openBrokers} />}

          {/* Se montan recién al entrar: leen la cuenta de bróker y la lista de usuarios — nada de
              eso tiene sentido traerlo en cada arranque del tablero. */}
          {tab === 'admin' && <Admin />}
          {/* GEX se monta recién al entrar: el barrido de la cadena completa es caro y no tiene
              sentido dispararlo si el operador nunca abre la pestaña. */}
          {tab === 'gex' && <Gex externalWatchlist links={marketLinks} indicator={marketIndicator} onIndicatorChange={setMarketIndicator} subscribeSymbol={subscribeSymbol} unsubscribeSymbol={unsubscribeSymbol} socketStatus={socketStatus} />}
          {/* SHADOW (GC-0004) se monta al entrar y se refresca solo mientras está abierta. */}
          {tab === 'trade' && <Trade subscribeSymbol={subscribeSymbol} unsubscribeSymbol={unsubscribeSymbol} onAskChat={askInChat} request={tradeRequest} onOpenChat={openChat} onNavigate={setTab} onSettings={() => setTab('config')} onLogout={onLogout} />}
          {tab === 'macro' && <Macro />}
          {tab === 'macro-ar' && <Argentina onPesos={openPesos} />}
          {strategiesVisited && <div hidden={tab !== 'estrategias'}><Shadow selectedSpec={selectedSpec} onSelectSpec={setSelectedSpec} onOpenChat={openProject} rpf={<Rpf acceptSuggestion={acceptSuggestion} dismissSuggestion={dismissSuggestion} subscribeLeg={subscribeLeg} unsubscribeLeg={unsubscribeLeg} socketStatus={socketStatus}/>} /></div>}
          {tab === 'agentes' && <Agentes onOpenProject={openProject} />}
          </>
          {labVisited && <div className="lab-page-host" hidden={!isLabWorkspace}><Lab active={isLabWorkspace} userId={userId} projectRequest={projectRequest} chatDraftRequest={chatDraftRequest} chartRequest={chartRequest} market={{ subscribeSymbol, unsubscribeSymbol, socketStatus }} onFollowStrategy={followStrategy} onMonitor={() => setTab('estrategias')} onNavigate={setTab} onOpenRef={openFromChat}/></div>}
        </main>
      </div>
      {!terminal && <LiveWatchlist open={watchlistOpen} enabled compact={isLabWorkspace} width={watchlistWidth} onWidthChange={setWatchlistWidth} onClose={() => setWatchlistOpen(false)} onToggle={() => setWatchlistOpen(v => !v)} onDay={date => openTrade(date)} onSelect={() => {
        // Con el Lab a la vista, el símbolo abre (o enfoca) su gráfico en el grupo activo del Lab en vez de saltar a Mercado.
        const symbol = useGexStore.getState().selectedSymbol;
        if (isLabWorkspace && symbol) { setChartRequest(previous => ({ symbol, sequence: (previous?.sequence || 0) + 1 })); return; }
        if (tab === 'trade' && symbol === TRADE_SYMBOL) { openTrade(); return; }
        forgetMarketSymbol(); if (tab !== 'gex') setMarketIndicator('price'); setTab('gex');
      }} socketStatus={socketStatus} subscribeSymbol={subscribeSymbol} unsubscribeSymbol={unsubscribeSymbol}/>}
      </div>
      {settingsOpen && <SettingsModal wizard={setup} section={settingsSection} onClose={() => setSettingsOpen(false)} />}
    </div>
  );
}

function App() {
  // null = todavía no sabemos. La sesión de Supabase vive en localStorage y leerla es asincrónico,
  // así que hay un instante inicial sin respuesta. Sin este tercer estado, ese instante se
  // renderizaría como "no autenticado" y mostraría el login por un parpadeo a quien YA tiene sesión.
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);
  // De quién es la sesión. Es la `key` del tablero: cambiar de persona lo REMONTA, y con eso vuelve
  // a correr su efecto de arranque (quién soy, config, balances, posiciones). Sin remontar no basta
  // con limpiar los stores — quedan vacíos y nadie los vuelve a llenar, que es peor que el arrastre
  // que se quería evitar: sin `canManagePlatform` los switches quedan deshabilitados para siempre y
  // clickearlos no hace nada.
  const [sessionUserId, setSessionUserId] = useState<string | null>(null);
  const sessionUserIdRef = useRef<string | null>(null);

  useEffect(() => {
    let alive = true;

    const aplicar = (id: string | null) => {
      sessionUserIdRef.current = id;
      setSessionUserId(id);
    };

    getSession().then((session) => {
      if (!alive) return;
      aplicar(session?.user.id ?? null);
      setAuthenticated(!!session);
    });

    // Mantiene el tablero en sincronía con la sesión real: cierre desde otra pestaña, token que no
    // se pudo renovar, logout. Sin esto, una sesión vencida dejaría la UI montada pidiendo datos
    // que la API ya rechaza.
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!alive) return;

      // La sesión se puede ir o CAMBIAR DE PERSONA sin pasar por el botón: cierre desde otra
      // pestaña, token vencido, o alguien que entra con otra cuenta en otra ventana del mismo
      // navegador —la sesión de Supabase es por origen, así que ese login se ve acá también—. En
      // los dos casos hay que olvidar al anterior, o el siguiente hereda sus permisos y sus datos.
      const nuevo = session?.user.id ?? null;
      if (nuevo !== sessionUserIdRef.current) resetUserScopedStores();

      aplicar(nuevo);
      setAuthenticated(!!session);
    });

    return () => {
      alive = false;
      sub.subscription.unsubscribe();
    };
  }, []);

  const handleLogout = async () => {
    await signOut();
    sessionStorage.removeItem('galecore:apiKey');
    // La sección de la dirección es del que se va: el próximo arranca con la suya.
    window.history.replaceState(null, '', window.location.pathname);
    // Que no quede NADA del que se va: los stores son de módulo y el logout solo desmonta el
    // tablero. Sin esto, el próximo en entrar hereda sus permisos, su número de cuenta y sus
    // posiciones hasta que cada fetch los pise — y los que fallen no los pisan nunca.
    resetUserScopedStores();
    setAuthenticated(false);
  };

  if (authenticated === null) {
    return (
      <div
        className="min-h-screen flex items-center justify-center"
        style={{ backgroundColor: 'var(--bg-primary)' }}
      >
        <span className="spinner" style={{ width: 20, height: 20 }} />
      </div>
    );
  }

  if (!authenticated) {
    return <LoginScreen onAuthenticated={() => setAuthenticated(true)} />;
  }

  // La `key` es la persona: si cambia, el tablero se remonta entero y se vuelve a preguntar todo
  // con la sesión nueva. No es una optimización — es lo que garantiza que nada del anterior quede
  // en pantalla y que lo del nuevo llegue.
  return <Dashboard key={sessionUserId ?? 'anon'} userId={sessionUserId ?? 'anon'} onLogout={handleLogout} />;
}


export default App;
