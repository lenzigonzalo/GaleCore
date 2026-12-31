const { test } = require('node:test'); const assert = require('node:assert/strict');
const fs = require('fs'); const path = require('path'); const os = require('os'); const { EventEmitter } = require('events');
const { createWorkspaces } = require('./lab-workspaces');

// El CLI del harness se reemplaza por un doble que anota los argumentos y contesta lo que cada caso necesita.
function world(t, { answers = {}, autoSync = false, now, session, request } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-lab-test-')); t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const kb = path.join(base, 'knowledge'), local = path.join(base, 'local'); fs.mkdirSync(kb); fs.mkdirSync(local);
  fs.mkdirSync(path.join(base, 'galecore-ai')); fs.writeFileSync(path.join(base, 'galecore-ai', 'PRODUCT.md'), 'núcleo');
  const calls = [], procs = [];
  const execute = (cmd, args, opts, cb) => {
    const sub = args.slice(3); calls.push(sub);
    const key = sub.slice(0, 2).join(' '); const answer = typeof answers[key] === 'function' ? answers[key](sub) : answers[key];
    setImmediate(() => answer === undefined ? cb(new Error('x'), JSON.stringify({ error: 'sin respuesta' })) : Promise.resolve(answer).then(a=>cb(null, JSON.stringify(a))));
  };
  const spawnProcess = () => { const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.stdin = { write() {}, end() {} }; p.kill = () => {}; procs.push(p); return p; };
  const service = createWorkspaces({ root: base, kb, local, binaries: { claude: 'claude' }, environment: () => ({}), legacyProjects: () => [], legacySessions: () => [], execute, spawnProcess, autoSync, now,
    sessionFile: () => path.join(base, 'session.json'), request: request || (() => { throw new Error('sin red en los tests'); }) });
  if (session) fs.writeFileSync(path.join(base, 'session.json'), JSON.stringify(session));
  return { base, kb, service, calls, procs };
}
async function route(service, method, url, body) { let answer; await service.route({ method }, {}, new URL(url, 'http://localhost'), (res, status, value) => { answer = { status, value }; }, async () => body); return answer; }
const share = (kb, id, extra = {}) => fs.writeFileSync(path.join(kb, 'workspaces', id, '.sync.json'), JSON.stringify({ sharedProjectId: 'p1', lastSeq: 0, files: {}, subscribed: true, context: { user: 'demo', api: 'http://localhost:7001/' }, ...extra }));
// Deja el manifest de `.sync.json` como después de un sync: el sha256 de cada archivo de la carpeta (como hace el CLI).
const synced = (kb, id) => {
  const dir = path.join(kb, 'workspaces', id), files = {};
  (function walk(d, prefix) { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory()) walk(path.join(d, e.name), prefix + e.name + '/');
    else if (e.name !== '.sync.json') files[prefix + e.name] = require('crypto').createHash('sha256').update(fs.readFileSync(path.join(d, e.name))).digest('hex');
  } })(dir, '');
  const state = JSON.parse(fs.readFileSync(path.join(dir, '.sync.json'), 'utf8')); fs.writeFileSync(path.join(dir, '.sync.json'), JSON.stringify({ ...state, files }));
};
const members = [{ username: 'demo', role: 'owner' }, { username: 'socio-prueba', role: 'member' }];
const create = async (service, label) => (await route(service, 'POST', '/workspaces', { label, type: 'analysis' })).value;

test('compartir llama al CLI con el proyecto y el usuario, y devuelve los miembros', async t => {
  const { service, calls } = world(t, { answers: { 'project share': { status: 'SHARED', members, sync: { pulled: 0, pushed: 3, conflicts: [], skipped: [] } } } });
  const p = await create(service, 'Idea SPY');
  const out = await route(service, 'POST', '/workspaces/' + p.id + '/share', { username: ' socio-prueba ' });
  assert.equal(out.status, 200); assert.deepEqual(calls.at(-1), ['project', 'share', p.id, '--with', 'socio-prueba']);
  assert.deepEqual(out.value.members, members); assert.equal(out.value.owner, 'demo');
});

test('un usuario inválido se rechaza antes de llamar al CLI y Personal no se comparte', async t => {
  const { service, calls } = world(t);
  const p = await create(service, 'Idea');
  for (const bad of ['', 'ab', '-x --all', 'a b c', 'x'.repeat(40)]) await assert.rejects(route(service, 'POST', '/workspaces/' + p.id + '/share', { username: bad }), /usuario de GaleCore/);
  await assert.rejects(route(service, 'POST', '/workspaces/personal/share', { username: 'socio-prueba' }), /personal no se comparte/);
  assert.equal(calls.length, 0);
});

test('un error del CLI llega al usuario con su mensaje', async t => {
  const { service } = world(t, { answers: { 'project share': { error: "no existe el usuario 'nadie'" } } });
  const p = await create(service, 'Idea');
  await assert.rejects(route(service, 'POST', '/workspaces/' + p.id + '/share', { username: 'nadie' }), /no existe el usuario/);
});

test('el estado de compartir sale del CLI, sólo del proyecto compartido de esta carpeta', async t => {
  const { kb, service, calls } = world(t, { answers: { 'project shared': { projects: [{ id: 'otro', members: [], mine: true }, { id: 'p1', members, owner: 'demo', mine: true }] } } });
  const p = await create(service, 'Idea');
  assert.deepEqual((await route(service, 'GET', '/workspaces/' + p.id + '/sharing')).value, { shared: false, access: 'restricted', members: [], notice: null }); assert.equal(calls.length, 0);
  share(kb, p.id);
  const on = (await route(service, 'GET', '/workspaces/' + p.id + '/sharing')).value;
  assert.deepEqual([on.shared, on.owner, on.mine, on.members.length], [true, 'demo', true, 2]);
});

test('la lista marca los compartidos; sincronizar avisa los conflictos hasta que se cierran', async t => {
  const conflicts = [{ path: 'README.md', with: 'socio-prueba', copy: 'README (conflicto socio-prueba 2026-10-28).md', kind: 'editado-en-ambos' }];
  const { kb, service, calls } = world(t, { answers: { 'project sync': { status: 'SYNCED', pulled: 1, pushed: 0, conflicts, skipped: [] } } });
  const p = await create(service, 'Idea');
  await assert.rejects(route(service, 'POST', '/workspaces/' + p.id + '/sync'), /no está compartido/); assert.equal(calls.length, 0);
  share(kb, p.id);
  const out = await route(service, 'POST', '/workspaces/' + p.id + '/sync');
  assert.deepEqual(calls.at(-1), ['project', 'sync', p.id]); assert.equal(out.value.notice.conflicts[0].with, 'socio-prueba');
  const listed = (await route(service, 'GET', '/workspaces')).value.projects;
  assert.equal(listed.find(x => x.id === p.id).shared, true); assert.equal(listed.find(x => x.id === p.id).syncNotice.conflicts.length, 1);
  assert.equal(listed.find(x => x.id === 'personal').shared, undefined);
  await route(service, 'POST', '/workspaces/' + p.id + '/notice');
  assert.equal((await route(service, 'GET', '/workspaces')).value.projects.find(x => x.id === p.id).syncNotice, null);
});

test('dos sincronizaciones del mismo proyecto comparten una sola corrida del CLI', async t => {
  const { kb, service, calls } = world(t, { answers: { 'project sync': { pulled: 0, pushed: 0, conflicts: [], skipped: [] } } });
  const p = await create(service, 'Idea'); share(kb, p.id);
  await Promise.all([route(service, 'POST', '/workspaces/' + p.id + '/sync'), route(service, 'POST', '/workspaces/' + p.id + '/sync')]);
  assert.equal(calls.filter(c => c[1] === 'sync').length, 1);
});

test('la pausa y el estado heredado nunca disparan sincronización', async t => {
  const {kb,service,calls}=world(t);
  const p=await create(service,'Pausado'); share(kb,p.id,{subscribed:false});
  assert.equal((await route(service,'POST','/workspaces/'+p.id+'/sync',{})).value.paused,true);
  share(kb,p.id,{subscribed:undefined});
  assert.equal((await route(service,'POST','/workspaces/'+p.id+'/sync',{})).value.paused,true);
  assert.equal(calls.length,0);
});

test('una sincronización en curso bloquea motor, archivos y apertura de Shell', async t => {
  let finish;
  const pending=new Promise(resolve=>{finish=resolve;});
  const {kb,service,calls}=world(t,{answers:{'project sync':pending}});
  const p=await create(service,'En uso'); share(kb,p.id);
  const run=route(service,'POST','/workspaces/'+p.id+'/sync',{});
  const chat=(await route(service,'POST','/chats',{project:p.id,provider:'claude'})).value;
  await assert.rejects(route(service,'POST','/workspaces/'+p.id+'/files/write',{path:'README.md',text:'no'}),/sincronizando/);
  assert.throws(()=>service.reserveShell(p),/sincronizando/);
  finish({pulled:0,conflicts:[],skipped:[]}); await run;
  assert.equal(calls.length,1);
  const release=service.reserveShell(p);
  assert.equal((await route(service,'POST','/workspaces/'+p.id+'/sync',{})).value.busy,true);
  release();release();
});

test('mandar un mensaje durante un sync espera a que termine y sale solo', async t => {
  let finish; const pending = new Promise(resolve => { finish = resolve; });
  const { kb, service, procs } = world(t, { answers: { 'project sync': pending } });
  const p = await create(service, 'En uso'); share(kb, p.id);
  const run = route(service, 'POST', '/workspaces/' + p.id + '/sync', {});
  const chat = (await route(service, 'POST', '/chats', { project: p.id, provider: 'claude' })).value;
  const sent = route(service, 'POST', '/chats/' + chat.id + '/messages', { text: 'hola' });
  await new Promise(r => setTimeout(r, 30)); assert.equal(procs.length, 0);
  finish({ pulled: 0, conflicts: [], skipped: [] }); await run;
  assert.equal((await sent).status < 300, true);
  await new Promise(r => setTimeout(r, 30)); assert.equal(procs.length >= 1, true);
});

test('al terminar un turno no sincroniza; la sincronización manual no tiene límite', async t => {
  const { kb, service, calls, procs } = world(t, { answers: { 'project sync': { pulled: 0, pushed: 0, conflicts: [], skipped: [] } } });
  const p = await create(service, 'Idea'); share(kb, p.id);
  const chat = (await route(service, 'POST', '/chats', { project: p.id, provider: 'claude' })).value;
  await route(service, 'POST', '/chats/' + chat.id + '/messages', { text: 'hola' });
  while (!procs.length) await new Promise(r => setImmediate(r));
  procs.pop().emit('close', 0); await new Promise(r => setTimeout(r, 30));
  assert.equal(calls.filter(c => c[1] === 'sync').length, 0);
  await route(service, 'POST', '/workspaces/' + p.id + '/sync', {}); await route(service, 'POST', '/workspaces/' + p.id + '/sync', {});
  assert.equal(calls.filter(c => c[1] === 'sync').length, 2);
});

test('el catálogo y la suscripción son rutas distintas; rechaza IDs no autorizados',async t=>{
  const {service,calls}=world(t,{answers:{'project shared':{user:'demo',projects:[{id:'p1',name:'Banco',owner:'dueno-demo',local:null,subscribed:false}]}}});
  assert.equal((await route(service,'GET','/workspaces/shared')).value.projects[0].owner,'dueno-demo');
  await assert.rejects(route(service,'POST','/shared-projects/p2/subscribe',{}),/no está disponible/);
  assert.equal(calls.some(c=>c[1]==='sync'||c[1]==='subscribe'),false);
});

test('editar/reintentar durante sync conserva todo el transcript',async t=>{
  let finish;
  const {base,kb,service}=world(t,{answers:{'project sync':new Promise(resolve=>{finish=resolve;})}});
  const p=await create(service,'Con historia'); share(kb,p.id);
  const chat=(await route(service,'POST','/chats',{project:p.id,provider:'claude'})).value;
  const file=path.join(base,'local','chats',chat.id+'.json');
  const saved=JSON.parse(fs.readFileSync(file,'utf8'));
  saved.messages=[{role:'user',text:'original'},{role:'assistant',text:'respuesta'}];fs.writeFileSync(file,JSON.stringify(saved));
  const before=fs.readFileSync(file,'utf8');
  const run=route(service,'POST','/workspaces/'+p.id+'/sync',{});
  const sent=route(service,'POST','/chats/'+chat.id+'/messages',{text:'nuevo',replace:true,retry:true});   // espera al sync
  await new Promise(r=>setTimeout(r,30));assert.equal(fs.readFileSync(file,'utf8'),before);
  finish({pulled:0,conflicts:[],skipped:[]});await run;await sent;
});

test('un descriptor compartido no lee una estrategia externa con el mismo nombre',async t=>{
  const {kb,service,calls}=world(t);
  const p=await create(service,'Tesis');
  share(kb,p.id,{context:{user:'demo'},owner:'dueno-demo'});
  const descriptor=path.join(kb,'workspaces',p.id,'workspace.json');
  const meta=JSON.parse(fs.readFileSync(descriptor,'utf8'));delete meta.strategies;meta.type='strategy';meta.strategyName='spy';fs.writeFileSync(descriptor,JSON.stringify(meta));
  const listed=(await route(service,'GET','/workspaces')).value.projects.find(x=>x.id===p.id);
  assert.deepEqual(listed.strategies,['spy']);assert.equal(listed.externalStrategy,true);   // el panel Proyecto la muestra como «No incluida en esta copia»
  assert.equal((await route(service,'GET','/workspaces/'+p.id+'/strategy?view=design')).value.missing,true);
  assert.equal(calls.length,0);
});

test('al arrancar sincroniza una vez los proyectos seguidos, sin descargar los nuevos; sin autoSync no llama al CLI', async t => {
  let local;
  const { kb, service, calls } = world(t, { autoSync: true, answers: { 'project shared': () => new Promise(r => setTimeout(() => r({ projects: [{ id: 'p1', name: 'A', owner: 'x', local, subscribed: true }, { id: 'p2', name: 'B', owner: 'x', local: null, subscribed: false }] }), 10)),
    'project sync': { pulled: 0, pushed: 0, conflicts: [], skipped: [] } } });
  const p = await create(service, 'Seguido'); share(kb, p.id); local = p.id;   // el catálogo contesta en el próximo tick
  await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(calls.map(c => c.join(' ')), ['project shared', 'project sync ' + p.id]);
  const off = world(t); await new Promise(r => setTimeout(r, 30)); assert.deepEqual(off.calls, []);
});

test('al abrir el Lab sincroniza en segundo plano sólo si el último automático fue hace más de 12 h', async t => {
  let clock = 1e12; const H = 3600e3;
  const { kb, service, calls } = world(t, { autoSync: true, now: () => clock, answers: { 'project shared': { projects: [] }, 'project sync': { pulled: 0, pushed: 0, conflicts: [], skipped: [] } } });
  const p = await create(service, 'Seguido'); share(kb, p.id);
  const syncs = async () => { await new Promise(r => setTimeout(r, 30)); return calls.filter(c => c[1] === 'shared').length; };
  assert.equal(await syncs(), 1);                                         // el de arranque
  clock += 11 * H; await route(service, 'GET', '/workspaces'); assert.equal(await syncs(), 1);   // antes de 12 h: no
  clock += 2 * H; await route(service, 'GET', '/workspaces'); await route(service, 'GET', '/workspaces'); assert.equal(await syncs(), 2);   // después: uno solo
});

test('el archivo de estado no aparece en Archivos', async t => {
  const { kb, service } = world(t);
  const p = await create(service, 'Idea'); share(kb, p.id);
  fs.mkdirSync(path.join(kb, 'workspaces', p.id, '.scratch'));
  const names = (await route(service, 'GET', '/workspaces/' + p.id + '/files')).value.tree.map(n => n.name);
  assert.ok(names.includes('README.md') && !names.some(n => n.startsWith('.')));
});

test('un sync que falla deja un aviso de una línea con el motivo y el siguiente que sale bien lo limpia', async t => {
  let fail = 'GaleCore did not answer at http://x: ConnectError';
  const { kb, service } = world(t, { answers: { 'project sync': () => fail ? { error: fail } : { pulled: 0, pushed: 0, conflicts: [], skipped: [] } } });
  const p = await create(service, 'Idea'); share(kb, p.id);
  const noticeOf = async () => (await route(service, 'GET', '/workspaces')).value.projects.find(x => x.id === p.id).syncNotice;
  await assert.rejects(route(service, 'POST', '/workspaces/' + p.id + '/sync'), /did not answer/);
  assert.equal((await noticeOf()).error, 'sin conexión con GaleCore');
  fail = 'no credentials: set GALECORE_USERNAME and GALECORE_PASSWORD';
  await assert.rejects(route(service, 'POST', '/workspaces/' + p.id + '/sync'));
  assert.equal((await noticeOf()).error, 'faltan las credenciales de GaleCore');
  fail = null;
  await route(service, 'POST', '/workspaces/' + p.id + '/sync');
  assert.equal(await noticeOf(), null);
});

test('el coordinador sólo sincroniza los suscritos y conserva errores de descubrimiento', async t => {
  const { createSharing } = require('./lab-sharing');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-lab-test-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, '.sync.json'), JSON.stringify({sharedProjectId:'p1',subscribed:true,context:{user:'demo',api:'http://localhost:7001'}}));
  const projects = [{ id: 'a', dir }, { id: 'b', dir: path.join(dir, 'nada') }];
  let answer = { error: 'no credentials: set GALECORE_USERNAME' };
  const calls=[];
  const execute = (c, a, o, cb) => { calls.push(a.slice(3)); setImmediate(() => cb(null, JSON.stringify(a.includes('shared') ? answer : {pulled:1,conflicts:[],skipped:[]}))); };
  const sharing = createSharing({ root: dir, kb: dir, environment: () => ({}), execute });
  await assert.rejects(sharing.syncAll(() => projects));
  assert.equal(sharing.notice(projects[0]).error, 'faltan las credenciales de GaleCore'); assert.equal(sharing.notice(projects[1]), null);
  answer = { projects: [{id:'p1',local:'a',subscribed:true},{id:'p2',local:'b',subscribed:false}] };
  await sharing.syncAll(() => projects);
  assert.equal(sharing.notice(projects[0]), null);
  assert.deepEqual(calls.filter(c=>c[1]==='sync'),[['project','sync','a']]);
});

test('el motor predeterminado sale de GALECORE_LAB_PROVIDER (claude) y sin la variable sigue siendo codex', async t => {
  const original = process.env.GALECORE_LAB_PROVIDER; t.after(() => { if (original === undefined) delete process.env.GALECORE_LAB_PROVIDER; else process.env.GALECORE_LAB_PROVIDER = original; });
  const { service } = world(t);
  delete process.env.GALECORE_LAB_PROVIDER; assert.equal((await route(service, 'GET', '/workspaces')).value.defaultProvider, 'codex');
  process.env.GALECORE_LAB_PROVIDER = 'claude'; assert.equal((await route(service, 'GET', '/workspaces')).value.defaultProvider, 'claude');
  process.env.GALECORE_LAB_PROVIDER = 'otro'; assert.equal((await route(service, 'GET', '/workspaces')).value.defaultProvider, 'codex');
});

test('las sugerencias de usuarios salen del CLI, sólo con 2+ letras y sin más campos que usuario y nombre', async t => {
  const { service, calls } = world(t, { answers: { 'users search': { users: [{ username: 'ejemplo-b', displayName: 'dueno-demo Ficticia', email: 'fixture@example.invalid' }] } } });
  assert.deepEqual((await route(service, 'GET', '/workspaces/users?q=e')).value, { users: [] }); assert.equal(calls.length, 0);
  const out = await route(service, 'GET', '/workspaces/users?q=%20ejem%20');
  assert.deepEqual(out.value, { users: [{ username: 'ejemplo-b', displayName: 'dueno-demo Ficticia' }] });
  assert.deepEqual(calls.at(-1), ['users', 'search', 'ejem']);
});

test('si la búsqueda de usuarios falla, el error llega al modal', async t => {
  const { service } = world(t, { answers: { 'users search': { error: 'sin conexión' } } });
  await assert.rejects(route(service, 'GET', '/workspaces/users?q=ejem'), /sin conexión/);
});

test('con token vigente en la cache del CLI, las sugerencias van directo a la API y se recuerdan un minuto', async t => {
  const asked = [];
  const request = async (url, opts) => { asked.push([url, opts.headers.Authorization]); return { ok: true, json: async () => ({ users: [{ username: 'ejemplo-b', displayName: 'dueno-demo Ficticia', email: 'fixture@example.invalid' }] }) }; };
  const session = { 'demo@http://localhost:7001': { token: 'tok', exp: Date.now() / 1000 + 3600 } };
  const { service, calls } = world(t, { session, request });
  const out = await route(service, 'GET', '/workspaces/users?q=ejem');
  assert.deepEqual(out.value, { users: [{ username: 'ejemplo-b', displayName: 'dueno-demo Ficticia' }] });
  assert.deepEqual(asked, [['http://localhost:7001/App/GaleCore/Users/Search?q=ejem', 'Bearer tok']]); assert.equal(calls.length, 0);
  await route(service, 'GET', '/workspaces/users?q=ejem'); assert.equal(asked.length, 1);
});

test('con el token vencido o si la API falla, las sugerencias vuelven al CLI', async t => {
  const answers = { 'users search': { users: [{ username: 'demo2', displayName: null }] } };
  const vencido = world(t, { answers, session: { 'demo@http://localhost:7001': { token: 'tok', exp: Date.now() / 1000 + 30 } } });
  assert.deepEqual((await route(vencido.service, 'GET', '/workspaces/users?q=de')).value.users[0].username, 'demo2'); assert.equal(vencido.calls.length, 1);
  const caida = world(t, { answers, session: { 'demo@http://localhost:7001': { token: 'tok', exp: Date.now() / 1000 + 3600 } }, request: async () => ({ ok: false, status: 401 }) });
  assert.equal((await route(caida.service, 'GET', '/workspaces/users?q=de')).value.users[0].username, 'demo2'); assert.equal(caida.calls.length, 1);
});

test('un .sync.json de otro entorno no se muestra compartido ni dispara el CLI', async t => {
  const { kb, service, calls } = world(t);
  const p = await create(service, 'Idea'); share(kb, p.id, { context: { user: 'demo', api: 'http://dev.test:7001' } });
  assert.equal((await route(service, 'GET', '/workspaces')).value.projects.find(x => x.id === p.id).shared, undefined);
  assert.equal((await route(service, 'GET', '/workspaces/' + p.id + '/sharing')).value.shared, false);
  assert.equal((await route(service, 'POST', '/workspaces/' + p.id + '/sync')).value.otherEnvironment, true);
  assert.equal(calls.length, 0);
});

test('acceso general: llama a project access, valida el valor y devuelve el acceso con los miembros', async t => {
  const { service, calls } = world(t, { answers: { 'project access': { status: 'ACCESS', access: 'everyone', shared: true, members: [members[0]], sync: { pulled: 0, pushed: 2, conflicts: [], skipped: [] } } } });
  const p = await create(service, 'Idea');
  await assert.rejects(route(service, 'POST', '/workspaces/' + p.id + '/access', { access: 'todos' }), /restringido o para todos/);
  await assert.rejects(route(service, 'POST', '/workspaces/personal/access', { access: 'everyone' }), /personal no se comparte/);
  assert.equal(calls.length, 0);
  const out = await route(service, 'POST', '/workspaces/' + p.id + '/access', { access: 'everyone' });
  assert.deepEqual(calls.at(-1), ['project', 'access', p.id, 'everyone']);
  assert.deepEqual(out.value, { shared: true, access: 'everyone', members: [members[0]], owner: 'demo', mine: true });
});

test('el estado de compartir trae el acceso', async t => {
  const { kb, service } = world(t, { answers: { 'project shared': { projects: [{ id: 'p1', members, owner: 'demo', mine: true, access: 'everyone' }] } } });
  const p = await create(service, 'Idea'); share(kb, p.id);
  assert.equal((await route(service, 'GET', '/workspaces/' + p.id + '/sharing')).value.access, 'everyone');
});

test('Agregar a mi Lab: un solo pedido que se suma, sigue y sincroniza, y devuelve el proyecto local', async t => {
  let local = null;
  const { kb, service, calls } = world(t, { answers: {
    'project shared': { projects: [{ id: 'p9', name: 'Argentina', owner: 'socio-prueba', access: 'everyone', member: false, local: null, subscribed: false, members: [] }] },
    'project subscribe': () => { local = 'argentina'; fs.mkdirSync(path.join(kb, 'workspaces', local), { recursive: true });
      fs.writeFileSync(path.join(kb, 'workspaces', local, '.sync.json'), JSON.stringify({ sharedProjectId: 'p9', projectName: 'Argentina', kind: 'workspace', subscribed: true, context: { user: 'demo', api: 'http://localhost:7001' } }));
      return { project: local, subscribed: true }; },
    'project sync': { pulled: 4, pushed: 0, conflicts: [], skipped: [] } } });
  const listed = (await route(service, 'GET', '/workspaces/shared')).value.projects[0];
  assert.deepEqual([listed.access, listed.member, listed.syncState], ['everyone', false, null]);
  const out = await route(service, 'POST', '/shared-projects/p9/add');
  assert.equal(out.status, 200); assert.equal(out.value.project, 'argentina'); assert.equal(out.value.sync.pulled, 4);
  assert.deepEqual(calls.filter(c => c[1] !== 'shared').map(c => c.slice(0, 3)), [['project', 'subscribe', 'p9'], ['project', 'sync', 'argentina']]);
});

test('estado por proyecto: conflicto, error con su acción (sin acceso, otro entorno, reintentar) y sin mensajes que manden a otra pantalla', async t => {
  let answer;
  const { kb, service } = world(t, { answers: { 'project sync': () => answer } });
  const p = await create(service, 'Idea'); share(kb, p.id); synced(kb, p.id);
  const row = async () => (await route(service, 'GET', '/workspaces')).value.projects.find(x => x.id === p.id);
  assert.deepEqual([(await row()).syncState, (await row()).notice], ['ok', null]);
  answer = { pulled: 1, pushed: 0, skipped: [], conflicts: [{ path: 'README.md', with: 'socio-prueba', copy: 'x', kind: 'editado-en-ambos' }] };
  await route(service, 'POST', '/workspaces/' + p.id + '/sync');
  assert.deepEqual([(await row()).syncState, (await row()).notice], ['conflict', 'Conflicto en README.md']);
  answer = { error: 'ya no tenés acceso a idea: el dueño dejó de compartirlo o lo borró. Tu copia local queda como está.' };
  await assert.rejects(route(service, 'POST', '/workspaces/' + p.id + '/sync'));
  assert.deepEqual([(await row()).syncState, (await row()).action], ['error', 'remove']);
  answer = { error: 'Confirmá Agregar a esta PC en Proyectos compartidos para este usuario y entorno.' };
  await assert.rejects(route(service, 'POST', '/workspaces/' + p.id + '/sync'));
  const r = await row(); assert.equal(r.action, 'reshare'); assert.doesNotMatch(r.notice, /Proyectos compartidos/);
  answer = { error: 'GaleCore did not answer at http://x' };
  await assert.rejects(route(service, 'POST', '/workspaces/' + p.id + '/sync'));
  assert.deepEqual([(await row()).action, (await row()).notice], ['retry', 'sin conexión con GaleCore']);
  answer = { otherEnvironment: true, pulled: 0, pushed: 0, conflicts: [], skipped: [] };
  await route(service, 'POST', '/workspaces/' + p.id + '/sync');
  assert.equal((await row()).action, 'reshare');
});

test('los errores del sync nunca salen crudos: se traducen, con la acción que corresponde', async t => {
  let answer;
  const { kb, service } = world(t, { answers: { 'project sync': () => answer } });
  const p = await create(service, 'Idea'); share(kb, p.id); synced(kb, p.id);
  const row = async () => (await route(service, 'GET', '/workspaces')).value.projects.find(x => x.id === p.id);
  const casos = [
    ['idea/.sync.json is unreadable; not overwritten', /registro de sincronización.*dañado/, 'reshare'],
    ['idea/.sync.json has no sharedProjectId', /perdió el vínculo/, 'reshare'],
    ['idea is not shared (no .sync.json)', /perdió el vínculo/, 'reshare'],
    ['El proyecto está sincronizando; volvé a intentar.', /ya se está sincronizando/, 'retry'],
    ['No se pudo aplicar notas.md; queda pendiente para reintentar.', /^No se pudo aplicar notas\.md/, 'retry'],
    ['Traceback: KeyError xyz', /^no se pudo sincronizar$/, 'retry'],
    ['No se pudo aplicar /home/x/secreto; token sk-abcdefgh12345 y más', /^no se pudo sincronizar$/, 'retry'],
    ['HTTP 500 {"error":"boom"} https://api.x.com/y?key=SECRET', /^no se pudo sincronizar$/, 'retry'],
  ];
  const consola = console.error; console.error = () => {}; t.after(() => { console.error = consola; });
  for (const [raw, expected, action] of casos) {
    answer = { error: raw };
    await assert.rejects(route(service, 'POST', '/workspaces/' + p.id + '/sync'));
    const r = await row();
    assert.match(r.notice, expected, raw); assert.equal(r.action, action, raw);
    assert.doesNotMatch(r.notice, /unreadable|sharedProjectId|Traceback|KeyError|SECRET|sk-abc/);
  }
});

test('/workspaces/sync devuelve los errores por proyecto con un motivo legible', async t => {
  const { kb, service } = world(t, { answers: {
    'project shared': { projects: [{ id: 'p1', local: 'idea', subscribed: true }] },
    'project sync': { error: 'Confirmá Agregar a esta PC en Proyectos compartidos para este usuario y entorno.' } } });
  const p = await create(service, 'Idea'); share(kb, p.id);
  const out = (await route(service, 'POST', '/workspaces/sync')).value;
  assert.match(out.errors[p.id], /otro usuario o entorno/); assert.doesNotMatch(out.errors[p.id], /Proyectos compartidos/);
});

test('«Cambios sin compartir»: el contenido local contra el manifest del último sync, sin pegarle a la API', async t => {
  const { kb, service, calls } = world(t);
  const p = await create(service, 'Idea'); share(kb, p.id);
  const dir = path.join(kb, 'workspaces', p.id);
  const row = async () => (await route(service, 'GET', '/workspaces')).value.projects.find(x => x.id === p.id);
  const state = async () => { const r = await row(); return [r.syncState, r.notice, r.action]; };
  assert.deepEqual(await state(), ['pending', 'Cambios sin compartir', 'sync']);   // el manifest vacío no conoce los archivos de la carpeta
  synced(kb, p.id);
  assert.deepEqual(await state(), ['ok', null, undefined]);
  fs.writeFileSync(path.join(dir, 'nota.md'), 'a');                                // archivo nuevo
  assert.equal((await row()).syncState, 'pending'); assert.equal((await row()).pending, 1);
  synced(kb, p.id); assert.equal((await row()).syncState, 'ok');
  await new Promise(r => setTimeout(r, 15)); fs.writeFileSync(path.join(dir, 'nota.md'), 'bb');   // editado (otro tamaño)
  assert.equal((await row()).syncState, 'pending'); synced(kb, p.id);
  fs.unlinkSync(path.join(dir, 'nota.md'));                                        // borrado
  assert.equal((await row()).syncState, 'pending'); synced(kb, p.id); assert.equal((await row()).syncState, 'ok');
  // Lo que el sync nunca toca no cuenta: .scratch, .git, node_modules, privado/ (en la raíz), archivos de sync, y lo mayor a 2 MB
  for (const d of ['.scratch', '.git', 'node_modules', 'privado', 'Privado']) { fs.mkdirSync(path.join(dir, d), { recursive: true }); fs.writeFileSync(path.join(dir, d, 'x'), 'x'); }
  fs.writeFileSync(path.join(dir, '.sync.lock'), 'x'); fs.writeFileSync(path.join(dir, 'grande.bin'), Buffer.alloc(2 * 1024 * 1024 + 1));
  assert.equal((await row()).syncState, 'ok');
  assert.equal(calls.filter(x => x[1] === 'sync').length, 0);                      // nada de esto llamó al sync del CLI
});

test('el catálogo marca «Cambios sin compartir» y un proyecto pausado no los muestra', async t => {
  let remote;
  const { kb, service } = world(t, { answers: { 'project shared': () => remote } });
  const p = await create(service, 'Idea'); share(kb, p.id); synced(kb, p.id);
  remote = { projects: [{ id: 'p1', name: 'Idea', owner: 'demo', local: p.id, subscribed: true }] };
  const catalog = async () => (await route(service, 'GET', '/workspaces/shared')).value.projects[0];
  assert.equal((await catalog()).syncState, 'ok');
  fs.writeFileSync(path.join(kb, 'workspaces', p.id, 'nueva.md'), 'x');
  const c = await catalog(); assert.deepEqual([c.syncState, c.notice, c.action], ['pending', 'Cambios sin compartir', 'sync']);
  remote = { projects: [{ id: 'p1', name: 'Idea', owner: 'demo', local: p.id, subscribed: false }] };
  assert.equal((await catalog()).syncState, 'ok');
});

test('un archivo que el último sync saltó no deja el proyecto en «Cambios sin compartir» para siempre', async t => {
  const skipped = [{ path: 'rechazado.md', reason: 'GaleCore lo rechazó' }];
  const { kb, service } = world(t, { answers: { 'project sync': { pulled: 0, pushed: 1, conflicts: [], skipped } } });
  const p = await create(service, 'Idea'); share(kb, p.id); synced(kb, p.id);
  fs.writeFileSync(path.join(kb, 'workspaces', p.id, 'rechazado.md'), 'x');
  const row = async () => (await route(service, 'GET', '/workspaces')).value.projects.find(x => x.id === p.id);
  assert.equal((await row()).syncState, 'pending');
  await route(service, 'POST', '/workspaces/' + p.id + '/sync');
  assert.equal((await row()).syncState, 'ok');
});
