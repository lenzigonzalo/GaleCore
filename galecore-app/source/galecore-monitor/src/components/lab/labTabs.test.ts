import { activeProject, activeTab, closeGroup, closeOthers, closeSplit, closeSub, closeTab, colorOf, createSub, dropMatching, dropProjects, emptyWorkspace, ensureProject, findTab, focusProject, focusTab, groupOf, loadPanel, makeTab, moveToProject, nudge, openSplit, openTab, ordered, renameSub, reorder, retarget, savePanel, setCollapsed, setPrefs, setRatio, setSubCollapsed, setTabAlias, setTabSub, shownTabs, togglePin, ungroupSub, visibleUids, Workspace } from './labTabs';

const ids = (ws: Workspace, project = activeProject(ws)) => ordered(groupOf(ws, project)!).map(t => t.type + ':' + t.id);
const uidOf = (ws: Workspace, type: string, id: string) => ws.groups.flatMap(g => g.tabs).find(t => t.type === type && t.id === id)!.uid;
const charts = (...symbols: string[]) => symbols.reduce((w, s) => openTab(w, makeTab('chart', s, 'p')), emptyWorkspace('p'));
beforeEach(() => localStorage.clear());

test('arranca con el proyecto y su Portada enfocada', () => {
  const ws = emptyWorkspace('p');
  expect(ws.groups.map(g => g.id)).toEqual(['p']);
  expect(ids(ws)).toEqual(['home:home']);
  expect(activeTab(ws).type).toBe('home');
  expect(ws.split).toBeNull();
});

test('abrir un recurso del proyecto lo enfoca sin duplicar; un chat nuevo siempre abre otra pestaña', () => {
  let ws = openTab(charts('nvda'), makeTab('chat', 'c1', 'p'));
  ws = openTab(ws, makeTab('chart', 'NVDA', 'p'));
  expect(ids(ws)).toEqual(['home:home', 'chart:NVDA', 'chat:c1']);
  expect(activeTab(ws).id).toBe('NVDA');
  ws = openTab(openTab(ws, makeTab('chat', '', 'p')), makeTab('chat', '', 'p'));
  expect(groupOf(ws, 'p')!.tabs.filter(t => t.type === 'chat' && t.id !== 'c1')).toHaveLength(2);
});

test('un recurso va al proyecto al que pertenece: el grupo se crea al final y se enfoca', () => {
  let ws = openTab(charts('SPY'), makeTab('chat', 'c9', 'otro'));
  expect(ws.groups.map(g => g.id)).toEqual(['p', 'otro']);
  expect(activeProject(ws)).toBe('otro');
  ws = openTab(ws, makeTab('chart', 'SPY', 'otro'));          // el mismo recurso en otro proyecto es otra pestaña
  expect(ids(ws, 'otro')).toEqual(['home:home', 'chat:c9', 'chart:SPY']);
  expect(ids(ws, 'p')).toEqual(['home:home', 'chart:SPY']);
});

test('elegir un proyecto lo agrega si no estaba y recupera su pestaña activa', () => {
  let ws = openTab(emptyWorkspace('a'), makeTab('chart', 'NVDA', 'a'));
  ws = focusProject(ws, 'b');
  expect(ws.groups.map(g => g.id)).toEqual(['a', 'b']);
  expect(activeTab(ws).project).toBe('b');
  ws = focusProject(ws, 'a');
  expect(activeTab(ws).id).toBe('NVDA');
  expect(focusProject(ws, 'a').groups).toHaveLength(2);
});

test('cerrar la enfocada pasa a la vecina; cerrar una anterior conserva la enfocada; sin pestañas queda la Portada', () => {
  let ws = charts('A', 'B', 'C', 'D');
  const b = uidOf(ws, 'chart', 'B');
  ws = closeTab(focusTab(ws, b), b);
  expect(activeTab(ws).id).toBe('C');
  ws = closeTab(ws, uidOf(ws, 'chart', 'D'));
  expect(activeTab(ws).id).toBe('C');
  ws = closeTab(ws, uidOf(ws, 'chart', 'C'));
  expect(activeTab(ws).id).toBe('A');
  ws = closeTab(closeTab(ws, uidOf(ws, 'chart', 'A')), groupOf(ws, 'p')!.tabs.find(t => t.type === 'home')!.uid);
  expect(ids(ws)).toEqual(['home:home']);
});

test('subgrupos: crear con una pestaña, nombre vacío no crea, repetido reutiliza; las sueltas quedan en el proyecto', () => {
  let ws = charts('NVDA', 'ANT', 'SPY');
  expect(createSub(ws, 'p', '  ')).toBe(ws);
  ws = createSub(ws, 'p', 'NVDA', uidOf(ws, 'chart', 'NVDA'));
  ws = createSub(ws, 'p', ' nvda ', uidOf(ws, 'chart', 'ANT'));
  const g = groupOf(ws, 'p')!;
  expect(g.subs).toHaveLength(1);
  expect(g.tabs.filter(t => t.sub === g.subs[0].id).map(t => t.id)).toEqual(['NVDA', 'ANT']);
  expect(ids(ws)).toEqual(['home:home', 'chart:SPY', 'chart:NVDA', 'chart:ANT']);   // sueltas primero, luego el subgrupo
  expect(renameSub(ws, 'p', g.subs[0].id, ' ')).toBe(ws);
  ws = ungroupSub(ws, 'p', g.subs[0].id);
  expect(groupOf(ws, 'p')!.subs).toEqual([]);
  expect(groupOf(ws, 'p')!.tabs.every(t => !t.sub)).toBe(true);
});

test('cerrar un subgrupo cierra sus pestañas; colapsarlo las esconde y mueve el foco a otra', () => {
  let ws = charts('A', 'B');
  ws = createSub(ws, 'p', 'Par', uidOf(ws, 'chart', 'A'));
  const sub = groupOf(ws, 'p')!.subs[0].id;
  ws = focusTab(ws, uidOf(ws, 'chart', 'A'));
  ws = setSubCollapsed(ws, 'p', sub, true);
  expect(shownTabs(groupOf(ws, 'p')!).map(t => t.id)).toEqual(['home', 'B']);
  expect(activeTab(ws).id).not.toBe('A');
  ws = setSubCollapsed(ws, 'p', sub, false);
  ws = closeSub(ws, 'p', sub);
  expect(ids(ws)).toEqual(['home:home', 'chart:B']);
  expect(groupOf(ws, 'p')!.subs).toEqual([]);
});

test('fijar: la pestaña pasa al principio del proyecto, sale de su subgrupo y «cerrar las demás» no la cierra', () => {
  let ws = charts('A', 'B', 'C');
  ws = createSub(ws, 'p', 'S', uidOf(ws, 'chart', 'C'));
  ws = togglePin(ws, uidOf(ws, 'chart', 'C'));
  expect(ids(ws)).toEqual(['chart:C', 'home:home', 'chart:A', 'chart:B']);
  expect(findTab(ws, uidOf(ws, 'chart', 'C'))!.tab.sub).toBeUndefined();
  ws = closeOthers(ws, uidOf(ws, 'chart', 'A'));
  expect(ids(ws)).toEqual(['chart:C', 'chart:A']);
  expect(togglePin(ws, uidOf(ws, 'chart', 'C')).groups[0].tabs.some(t => t.pinned)).toBe(false);
});

test('mover a un subgrupo y reordenar: la pestaña toma el subgrupo y el fijado del destino', () => {
  let ws = charts('A', 'B', 'C');
  ws = createSub(ws, 'p', 'S', uidOf(ws, 'chart', 'A'));
  const sub = groupOf(ws, 'p')!.subs[0].id;
  ws = setTabSub(ws, uidOf(ws, 'chart', 'B'), sub);
  ws = reorder(ws, uidOf(ws, 'chart', 'C'), uidOf(ws, 'chart', 'A'), false);
  expect(findTab(ws, uidOf(ws, 'chart', 'C'))!.tab.sub).toBe(sub);
  expect(ids(ws)).toEqual(['home:home', 'chart:C', 'chart:A', 'chart:B']);
  ws = reorder(ws, uidOf(ws, 'chart', 'C'), null, true);          // sin destino: suelta y al final
  expect(findTab(ws, uidOf(ws, 'chart', 'C'))!.tab.sub).toBeUndefined();
  expect(setTabSub(ws, uidOf(ws, 'chart', 'C'), 'inexistente')).toBe(ws);
});

test('Ctrl+Mayús+flechas: nudge mueve un lugar en el orden que se ve y respeta los bordes', () => {
  let ws = charts('A', 'B', 'C');
  const b = uidOf(ws, 'chart', 'B');
  ws = nudge(ws, b, -1);
  expect(ids(ws)).toEqual(['home:home', 'chart:B', 'chart:A', 'chart:C']);
  ws = nudge(ws, b, -1);
  expect(ids(ws)).toEqual(['chart:B', 'home:home', 'chart:A', 'chart:C']);
  expect(nudge(ws, b, -1)).toBe(ws);
});

test('colapsar un proyecto lo esconde; si tenía el foco pasa a un grupo vecino; cerrar el grupo no borra nada más', () => {
  let ws = openTab(openTab(emptyWorkspace('a'), makeTab('chart', 'X', 'a')), makeTab('chart', 'Y', 'b'));
  ws = focusProject(ws, 'a');
  ws = setCollapsed(ws, 'a', true);
  expect(shownTabs(groupOf(ws, 'a')!)).toEqual([]);
  expect(activeProject(ws)).toBe('b');
  ws = focusTab(ws, uidOf(ws, 'chart', 'X'));                    // enfocar algo adentro lo expande
  expect(groupOf(ws, 'a')!.collapsed).toBe(false);
  ws = closeGroup(ws, 'a');
  expect(ws.groups.map(g => g.id)).toEqual(['b']);
  expect(activeProject(ws)).toBe('b');
  expect(closeGroup(ws, 'b').groups.map(g => g.id)).toEqual(['personal']);   // siempre queda uno
});

test('colores y alias del proyecto son locales; sin color elegido hay uno estable', () => {
  let ws = emptyWorkspace('p');
  const base = colorOf(ws, 'p');
  expect(colorOf(ws, 'p')).toBe(base);
  ws = setPrefs(ws, 'p', { color: '#ed6666', alias: 'Mi mesa' });
  expect(colorOf(ws, 'p')).toBe('#ed6666');
  expect(ws.prefs.p.alias).toBe('Mi mesa');
  ws = setPrefs(setPrefs(ws, 'p', { alias: ' ' }), 'p', { color: '' });
  expect(ws.prefs.p).toBeUndefined();
  const one = charts('A');
  expect(setTabAlias(one, uidOf(one, 'chart', 'A'), 'Mi gráfico').groups[0].tabs.find(t => t.type === 'chart')!.alias).toBe('Mi gráfico');
});

test('vista dividida: abrir a la derecha, foco por lado, reemplazo del lado enfocado y cierre de uno vuelve a una sola vista', () => {
  let ws = openTab(openTab(charts('A'), makeTab('chat', 'c1', 'p')), makeTab('chat', 'c2', 'p'));
  const a = uidOf(ws, 'chart', 'A'), c1 = uidOf(ws, 'chat', 'c1'), c2 = uidOf(ws, 'chat', 'c2');
  ws = focusTab(ws, c1);
  ws = openSplit(ws, a);
  expect(ws.split).toMatchObject({ left: c1, right: a, ratio: 0.5 });
  expect(activeTab(ws).uid).toBe(a);
  expect(visibleUids(ws)).toEqual([c1, a]);
  ws = focusTab(ws, c1);                                        // dentro de la división: sólo cambia el foco
  expect(ws.split).toMatchObject({ left: c1, right: a });
  ws = focusTab(ws, c2);                                        // de afuera: reemplaza el lado enfocado (izquierdo)
  expect(ws.split).toMatchObject({ left: c2, right: a });
  ws = closeTab(ws, a);
  expect(ws.split).toBeNull();
  expect(activeTab(ws).uid).toBe(c2);
  expect(setRatio(openSplit(ws, c1), 0.01).split!.ratio).toBeCloseTo(0.15);
  expect(closeSplit(openSplit(ws, c1)).split).toBeNull();
});

test('vista dividida: sólo un gráfico a la vez (el segundo reemplaza al primero) y la enfocada puede ir a la derecha', () => {
  let ws = charts('A', 'B');
  const a = uidOf(ws, 'chart', 'A'), b = uidOf(ws, 'chart', 'B');
  ws = openSplit(focusTab(ws, a), b);
  expect(ws.split).toBeNull();
  expect(activeTab(ws).uid).toBe(b);
  ws = openTab(ws, makeTab('chat', 'c1', 'p'));
  const c1 = uidOf(ws, 'chat', 'c1');
  ws = openSplit(ws, c1);                                       // la enfocada: queda a la derecha, a su izquierda la vecina
  expect(ws.split!.right).toBe(c1);
  expect(ws.split!.left).not.toBe(c1);
});

test('un chat que cambia de proyecto pasa al grupo del destino, suelto y enfocado', () => {
  let ws = openTab(charts('A'), makeTab('chat', 'c1', 'p'));
  const c1 = uidOf(ws, 'chat', 'c1');
  ws = createSub(ws, 'p', 'S', c1);
  ws = moveToProject(ws, c1, 'q');
  expect(ws.groups.map(g => g.id)).toEqual(['p', 'q']);
  expect(ids(ws, 'p')).toEqual(['home:home', 'chart:A']);
  expect(ids(ws, 'q')).toEqual(['home:home', 'chat:c1']);
  expect(findTab(ws, c1)).toMatchObject({ tab: { project: 'q' }, group: { id: 'q' } });
  expect(findTab(ws, c1)!.tab.sub).toBeUndefined();
  expect(activeTab(ws).uid).toBe(c1);
});

test('retarget cambia la referencia sin cambiar el uid; dropMatching cierra en todos los proyectos', () => {
  let ws = openTab(emptyWorkspace('p'), makeTab('chat', '', 'p'));
  const uid = activeTab(ws).uid;
  ws = retarget(ws, uid, 'c9');
  expect(activeTab(ws)).toMatchObject({ uid, id: 'c9' });
  ws = openTab(ws, makeTab('chat', 'c9', 'q'));
  ws = dropMatching(ws, t => t.type === 'chat' && t.id === 'c9');
  expect(ws.groups.flatMap(g => g.tabs).some(t => t.type === 'chat')).toBe(false);
});

test('los proyectos que ya no existen se sacan de la barra; si no queda ninguno abre el de reemplazo', () => {
  const ws = ensureProject(emptyWorkspace('a'), 'b');
  expect(dropProjects(ws, id => id === 'b').groups.map(g => g.id)).toEqual(['b']);
  expect(dropProjects(ws, () => false, 'z').groups.map(g => g.id)).toEqual(['z']);
  expect(dropProjects(ws, () => true)).toBe(ws);
});

test('persistencia por usuario: proyectos, orden, colapsados, color, alias, subgrupos, fijadas, división y foco vuelven al recargar', () => {
  let ws = openTab(openTab(charts('A', 'B'), makeTab('chat', 'c1', 'q')), makeTab('chart', 'Z', 'q'));
  ws = createSub(ws, 'p', 'Par', uidOf(ws, 'chart', 'A'));
  ws = togglePin(ws, uidOf(ws, 'chart', 'B'));
  ws = setPrefs(setTabAlias(ws, uidOf(ws, 'chart', 'Z'), 'Zeta'), 'q', { color: '#a78bfa', alias: 'Quince' });
  ws = setCollapsed(ws, 'p', true);
  ws = openSplit(focusTab(ws, uidOf(ws, 'chat', 'c1')), uidOf(ws, 'chart', 'Z'));
  ws = setRatio(ws, 0.4);
  savePanel('u1', ws);
  expect(loadPanel('u1')).toEqual(ws);
  expect(loadPanel('u2').groups).toHaveLength(1);
  expect(loadPanel('u2').groups[0].id).toBe('personal');
});

test('al cargar descarta lo inválido sin romper', () => {
  const store = (v: unknown) => localStorage.setItem('galecore:lab:panel:u', typeof v === 'string' ? v : JSON.stringify(v));
  store('{no es json');
  expect(loadPanel('u').groups).toHaveLength(1);
  store({ groups: 'nada' });
  expect(loadPanel('u').groups).toHaveLength(1);
  store({
    groups: [
      { id: 'g1', active: 'zzz', collapsed: true, subs: [{ id: 's1', name: 'Uno' }, { id: 's1', name: 'Repetido' }, { id: 's2', name: ' ' }], tabs: [
        { type: 'chart', id: 'NVDA', uid: 'a', sub: 's1' }, { type: 'inventado', id: 'x', uid: 'b' }, { type: 'chart', id: 'NVDA', uid: 'c' }, { type: 'file', id: '', uid: 'd' },
        { type: 'chat', id: 'nuevoq', uid: 'e' }, { type: 'chat', id: 'c1', uid: 'a' }, { type: 'chart', id: 'SPY', uid: 'f', sub: 'no-existe', pinned: true }, null] },
      { id: 'g1', tabs: [] },
      { id: 'g3', active: 'q', tabs: [] },
      null,
    ],
    focus: 'nope', prefs: { g1: { color: 'rojo', alias: ' Mía ' }, g3: { color: '#ed6666' } }, split: { left: 'a', right: 'a', ratio: 3 },
  });
  const ws = loadPanel('u');
  expect(ws.groups.map(g => g.id)).toEqual(['g1', 'g3']);
  expect(ids(ws, 'g1')).toEqual(['chart:SPY', 'chart:NVDA']);
  expect(groupOf(ws, 'g1')!.subs.map(s => s.name)).toEqual(['Uno']);
  expect(groupOf(ws, 'g1')!.active).toBe('a');
  expect(groupOf(ws, 'g1')!.collapsed).toBe(true);
  expect(ids(ws, 'g3')).toEqual(['home:home']);
  expect(ws.prefs).toEqual({ g1: { alias: 'Mía' }, g3: { color: '#ed6666' } });
  expect(ws.split).toBeNull();
  expect(ws.focus).toBe('a');
});

test('migra la disposición de la versión anterior: «General» queda suelta y los otros grupos pasan a subgrupos', () => {
  localStorage.setItem('galecore:lab:work:u:p1', JSON.stringify({ groups: [
    { id: 'general', name: 'General', active: 'x', tabs: [{ type: 'home', id: 'home', uid: 'h' }, { type: 'chart', id: 'NVDA', uid: 'x' }] },
    { id: 'g2', name: 'Comparables', active: 'y', tabs: [{ type: 'home', id: 'home', uid: 'h2' }, { type: 'chart', id: 'AMD', uid: 'y' }] },
  ], activeGroup: 'general' }));
  localStorage.setItem('galecore:lab:work:u:p2', JSON.stringify({ groups: [{ id: 'general', name: 'General', active: 'z', tabs: [{ type: 'home', id: 'home', uid: 'h3' }, { type: 'chat', id: 'c1', uid: 'z' }] }], activeGroup: 'general' }));
  localStorage.setItem('galecore:lab:last-project:u', 'p2');
  const ws = loadPanel('u');
  expect(ws.groups.map(g => g.id)).toEqual(['p2', 'p1']);        // el último proyecto primero
  const g1 = groupOf(ws, 'p1')!;
  expect(g1.subs.map(s => s.name)).toEqual(['Comparables']);
  expect(g1.tabs.find(t => t.id === 'NVDA')!.sub).toBeUndefined();
  expect(g1.tabs.find(t => t.id === 'AMD')!.sub).toBe(g1.subs[0].id);
  expect(g1.tabs.filter(t => t.type === 'home')).toHaveLength(1);
  expect(activeProject(ws)).toBe('p2');
});

test('mover un chat que no es parte de la vista dividida conserva la división', () => {
  let ws = openTab(openTab(charts('A'), makeTab('chat', 'c1', 'p')), makeTab('chat', 'c2', 'p'));
  const a = uidOf(ws, 'chart', 'A'), c1 = uidOf(ws, 'chat', 'c1'), c2 = uidOf(ws, 'chat', 'c2');
  ws = openSplit(focusTab(ws, c1), a);
  ws = moveToProject(ws, c2, 'q');
  expect(ws.split).toMatchObject({ left: c1, right: a });
  expect(activeTab(ws).uid).toBe(a);
  expect(moveToProject(ws, a, 'q').split).toBeNull();            // si era parte de ella, vuelve a una sola vista
});
