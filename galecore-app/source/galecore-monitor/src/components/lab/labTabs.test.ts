import { activeTab, closeGroup, closeTab, createGroup, dropMatching, emptyWorkspace, findGroupByName, groupOf, loadLastProject, loadWorkspace, makeTab, moveTab, openTab, renameGroup, retarget, saveLastProject, saveWorkspace, setActiveGroup, Workspace } from './labTabs';

const tabsOf = (ws: Workspace, id = ws.activeGroup) => groupOf(ws, id).tabs.map(t => t.type + ':' + t.id);
beforeEach(() => localStorage.clear());

test('arranca con el grupo General y la Portada', () => {
  const ws = emptyWorkspace();
  expect(ws.groups).toHaveLength(1);
  expect(ws.groups[0].name).toBe('General');
  expect(tabsOf(ws)).toEqual(['home:home']);
  expect(activeTab(ws).type).toBe('home');
});

test('abrir un recurso que ya está en el grupo activo lo enfoca, no lo duplica', () => {
  let ws = openTab(emptyWorkspace(), makeTab('chart', 'nvda'));
  ws = openTab(ws, makeTab('chat', 'c1'));
  ws = openTab(ws, makeTab('chart', 'NVDA'));
  expect(tabsOf(ws)).toEqual(['home:home', 'chart:NVDA', 'chat:c1']);
  expect(activeTab(ws).id).toBe('NVDA');
});

test('un chat nuevo siempre abre otra pestaña; el mismo recurso puede estar en dos grupos', () => {
  let ws = openTab(openTab(emptyWorkspace(), makeTab('chat')), makeTab('chat'));
  expect(groupOf(ws).tabs.filter(t => t.type === 'chat')).toHaveLength(2);
  ws = openTab(ws, makeTab('chart', 'SPY'));
  ws = createGroup(ws, 'Comparables');
  ws = openTab(ws, makeTab('chart', 'SPY'));
  expect(tabsOf(ws)).toEqual(['home:home', 'chart:SPY']);
  expect(findGroupByName(ws, 'General')!.tabs.some(t => t.id === 'SPY')).toBe(true);
});

test('cerrar la activa enfoca la vecina; cerrar una anterior conserva la activa', () => {
  let ws = emptyWorkspace();
  ['A', 'B', 'C', 'D'].forEach(s => { ws = openTab(ws, makeTab('chart', s)); });
  const uid = (id: string) => groupOf(ws).tabs.find(t => t.id === id)!.uid;
  ws = closeTab(focus(ws, uid('B')), uid('B'));
  expect(activeTab(ws).id).toBe('C');                      // la de la derecha
  ws = closeTab(ws, uid('D'));                             // D no es la activa
  expect(activeTab(ws).id).toBe('C');
  ws = closeTab(ws, uid('C'));                             // última de la fila: queda la anterior
  expect(activeTab(ws).id).toBe('A');
  ws = closeTab(ws, uid('A'));
  expect(activeTab(ws).type).toBe('home');
});

function focus(ws: Workspace, uid: string): Workspace { const g = groupOf(ws); return { ...ws, groups: ws.groups.map(x => x.id === g.id ? { ...x, active: uid } : x) }; }

test('cerrar una pestaña anterior a la activa conserva la activa', () => {
  let ws = emptyWorkspace();
  ['A', 'B', 'C'].forEach(s => { ws = openTab(ws, makeTab('chart', s)); });
  const a = groupOf(ws).tabs.find(t => t.id === 'A')!;
  ws = closeTab(ws, a.uid);
  expect(activeTab(ws).id).toBe('C');
});

test('cerrar la última pestaña deja la Portada', () => {
  let ws = openTab(emptyWorkspace(), makeTab('chat', 'c1'));
  ws = closeTab(ws, groupOf(ws).tabs[0].uid);
  ws = closeTab(ws, groupOf(ws).tabs[0].uid);
  expect(tabsOf(ws)).toEqual(['home:home']);
  expect(activeTab(ws).type).toBe('home');
});

test('crear grupo: nombre vacío no crea, repetido va al existente', () => {
  let ws = emptyWorkspace();
  expect(createGroup(ws, '   ')).toBe(ws);
  ws = createGroup(ws, 'Comparables');
  expect(ws.groups.map(g => g.name)).toEqual(['General', 'Comparables']);
  expect(groupOf(ws).name).toBe('Comparables');
  ws = setActiveGroup(ws, 'general');
  ws = createGroup(ws, ' comparables ');
  expect(ws.groups).toHaveLength(2);
  expect(groupOf(ws).name).toBe('Comparables');
});

test('mover a otro grupo; si el destino ya lo tiene, se enfoca ahí la existente', () => {
  let ws = openTab(emptyWorkspace(), makeTab('chart', 'NVDA'));
  ws = openTab(ws, makeTab('chart', 'ANT'));
  ws = createGroup(ws, 'ANT');
  const annt = findGroupByName(ws, 'ANT')!;
  ws = setActiveGroup(ws, 'general');
  const ant = groupOf(ws).tabs.find(t => t.id === 'ANT')!;
  ws = moveTab(ws, ant.uid, annt.id);
  expect(tabsOf(ws, 'general')).toEqual(['home:home', 'chart:NVDA']);
  expect(tabsOf(ws, annt.id)).toEqual(['home:home', 'chart:ANT']);
  expect(groupOf(ws, annt.id).active).toBe(ant.uid);
  expect(ws.activeGroup).toBe('general');                  // moverla no cambia de grupo
  // otra ANT en General, movida a un destino que ya la tiene
  ws = openTab(ws, makeTab('chart', 'ANT'));
  const second = groupOf(ws).tabs.find(t => t.id === 'ANT')!;
  ws = moveTab(ws, second.uid, annt.id);
  expect(tabsOf(ws, annt.id)).toEqual(['home:home', 'chart:ANT']);
  expect(ws.activeGroup).toBe(annt.id);
  expect(activeTab(ws).uid).toBe(ant.uid);
  expect(tabsOf(ws, 'general')).toEqual(['home:home', 'chart:NVDA']);
});

test('cada grupo recuerda su pestaña activa', () => {
  let ws = openTab(emptyWorkspace(), makeTab('chart', 'NVDA'));
  ws = createGroup(ws, 'ANT');
  ws = openTab(ws, makeTab('chart', 'ANT'));
  ws = setActiveGroup(ws, 'general');
  expect(activeTab(ws).id).toBe('NVDA');
  ws = setActiveGroup(ws, findGroupByName(ws, 'ANT')!.id);
  expect(activeTab(ws).id).toBe('ANT');
});

test('renombrar: vacío o repetido no cambia; cerrar el grupo cierra sus pestañas', () => {
  let ws = createGroup(createGroup(emptyWorkspace(), 'A'), 'B');
  const a = findGroupByName(ws, 'A')!, b = findGroupByName(ws, 'B')!;
  expect(renameGroup(ws, a.id, ' ')).toBe(ws);
  expect(renameGroup(ws, a.id, 'b')).toBe(ws);
  ws = renameGroup(ws, a.id, 'Comparables');
  expect(ws.groups.map(g => g.name)).toEqual(['General', 'Comparables', 'B']);
  ws = closeGroup(setActiveGroup(ws, b.id), b.id);
  expect(ws.groups.map(g => g.name)).toEqual(['General', 'Comparables']);
  expect(groupOf(ws).name).toBe('Comparables');
  ws = closeGroup(closeGroup(ws, 'general'), a.id);
  expect(ws.groups.map(g => g.name)).toEqual(['General']);          // siempre queda uno
  expect(tabsOf(ws)).toEqual(['home:home']);
});

test('retarget cambia la referencia sin cambiar el uid; dropMatching cierra en todos los grupos', () => {
  let ws = openTab(emptyWorkspace(), makeTab('chat'));
  const uid = activeTab(ws).uid;
  ws = retarget(ws, uid, 'c9');
  expect(activeTab(ws)).toMatchObject({ uid, id: 'c9' });
  ws = createGroup(ws, 'X');
  ws = openTab(ws, makeTab('chat', 'c9'));
  ws = dropMatching(ws, t => t.type === 'chat' && t.id === 'c9');
  expect(ws.groups.flatMap(g => g.tabs).some(t => t.type === 'chat')).toBe(false);
});

test('se guarda por usuario y proyecto, y también el último proyecto', () => {
  let ws = openTab(emptyWorkspace(), makeTab('chart', 'NVDA'));
  ws = createGroup(ws, 'ANT');
  saveWorkspace('u1', 'p1', ws);
  expect(loadWorkspace('u1', 'p1')).toEqual(ws);
  expect(loadWorkspace('u2', 'p1').groups).toHaveLength(1);
  expect(tabsOf(loadWorkspace('u2', 'p1'))).toEqual(['home:home']);
  expect(loadWorkspace('u1', 'otro').groups).toHaveLength(1);
  expect(loadLastProject('u1')).toBeNull();
  saveLastProject('u1', 'p1');
  expect(loadLastProject('u1')).toBe('p1');
  expect(loadLastProject('u2')).toBeNull();
});

test('al cargar descarta lo inválido sin romper', () => {
  const store = (v: unknown) => localStorage.setItem('galecore:lab:work:u:p', typeof v === 'string' ? v : JSON.stringify(v));
  store('{no es json');
  expect(loadWorkspace('u', 'p').groups).toHaveLength(1);
  store({ groups: 'nada' });
  expect(loadWorkspace('u', 'p').groups).toHaveLength(1);
  store({
    groups: [
      { id: 'g1', name: 'General', active: 'zzz', tabs: [{ type: 'chart', id: 'NVDA', uid: 'a' }, { type: 'inventado', id: 'x', uid: 'b' }, { type: 'chart', id: 'NVDA', uid: 'c' }, { type: 'file', id: '', uid: 'd' }, { type: 'chat', id: 'nuevoq', uid: 'e' }, { type: 'chat', id: 'c1', uid: 'a' }, null] },
      { id: 'g1', name: 'Repetido por id', tabs: [] },
      { id: 'g2', name: 'general', tabs: [] },
      { id: 'g3', name: 'Vacío', active: 'q', tabs: [] },
      null,
    ],
    activeGroup: 'nope',
  });
  const ws = loadWorkspace('u', 'p');
  expect(ws.groups.map(g => g.name)).toEqual(['General', 'Vacío']);
  expect(tabsOf(ws, 'g1')).toEqual(['chart:NVDA']);
  expect(groupOf(ws, 'g1').active).toBe('a');
  expect(tabsOf(ws, 'g3')).toEqual(['home:home']);
  expect(ws.activeGroup).toBe('g1');
});
