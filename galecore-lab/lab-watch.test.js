const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { createWatch } = require('./lab-watch');

function setup({ key = 'k', exit = 0 } = {}) {
  const calls = { exec: [], spawn: [] };
  const execute = (cmd, args, opts, cb) => { calls.exec.push(args.slice(-1)[0]); cb(null, JSON.stringify({ rules: [{ id: 'r1' }], sessions: [] })); };
  const procs = [];
  const spawnProcess = (bin, args) => {
    const proc = Object.assign(new EventEmitter(), { kill() {} });
    proc.stdout = new EventEmitter();
    proc.stdin = { end: input => { proc.input = input; } };
    calls.spawn.push(args.slice(4)); procs.push(proc);
    if (exit !== null) setImmediate(() => proc.emit('close', exit));
    return proc;
  };
  const watch = createWatch({ root: '.', environment: () => ({}), key, execute, spawnProcess, timeoutMs: 2000 });
  const req = (method, path, { ip = '127.0.0.1', header = 'k', body } = {}) => {
    const out = {};
    const res = {};
    const json = (_res, status, data) => { out.status = status; out.data = data; };
    const r = { method, headers: { 'x-watch-key': header }, socket: { remoteAddress: ip } };
    return watch.route(r, res, new URL(path, 'http://127.0.0.1'), json, async () => body).then(handled => ({ handled, ...out }));
  };
  return { watch, req, calls, procs };
}

test('sin la clave o desde afuera, /watch no existe', async () => {
  const { req } = setup();
  assert.equal((await req('GET', '/watch/rules', { header: 'otra' })).status, 404);
  assert.equal((await req('GET', '/watch/rules', { ip: '10.0.0.2' })).status, 404);
  assert.equal((await setup({ key: '' }).req('GET', '/watch/rules', { header: '' })).status, 404);
});

test('otras rutas no son de la vigilancia', async () => {
  const { req } = setup();
  assert.equal((await req('GET', '/state')).handled, false);
});

test('GET /watch/rules devuelve lo que da la CLI', async () => {
  const { req, calls } = setup();
  const r = await req('GET', '/watch/rules');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.rules, [{ id: 'r1' }]);
  assert.deepEqual(calls.exec, ['rules']);
});

test('POST /watch/event responde cuando la CLI terminó, de a una corrida por vez', async () => {
  const { req, calls, procs } = setup({ exit: null });
  const events = [{ kind: 'rule_met', ruleId: 'r1', value: 169.8 }];
  const first = req('POST', '/watch/event', { body: { events } });
  await new Promise(r => setImmediate(r));
  assert.deepEqual(calls.spawn, [['event']]);
  assert.deepEqual(JSON.parse(procs[0].input), { events });
  // otro llega mientras corre: espera su turno
  const second = req('POST', '/watch/event', { body: { events: [{ kind: 'shadow' }] } });
  await new Promise(r => setImmediate(r));
  assert.equal(calls.spawn.length, 1);
  procs[0].emit('close', 0);
  assert.equal((await first).status, 200);
  await new Promise(r => setImmediate(r));
  assert.equal(calls.spawn.length, 2);
  procs[1].emit('close', 0);
  assert.equal((await second).status, 200);
});

test('si la CLI falla, responde error para que GaleCore reintente', async () => {
  const { req } = setup({ exit: 1 });
  const r = await req('POST', '/watch/event', { body: { events: [{ kind: 'rule_met', ruleId: 'r1' }] } });
  assert.equal(r.status, 502);
});

test('POST /watch/event sin eventos es un error del que llama', async () => {
  const { req, calls } = setup();
  assert.equal((await req('POST', '/watch/event', { body: {} })).status, 400);
  assert.equal(calls.spawn.length, 0);
});
