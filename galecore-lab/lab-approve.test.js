const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('stream');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { decide, serve } = require('./lab-approve');

const RT = (input) => ({ tool_name: 'RemoteTrigger', input });
const fresh = () => ({ created: 0, connectorUpdates: 0, createdKeys: [] });
const ITEMS = [
  { key: 'nuevo', approved: true, clicked: true, trigger_id: null, routine_name: 'GaleCore - Nuevo' },
  { key: 'editado', approved: true, clicked: true, trigger_id: 'trig_ok' },
  { key: 'pausa-chat', approved: true, clicked: false, trigger_id: 'trig_pausa' },
  { key: 'sin-aprobar', approved: false, clicked: false, trigger_id: 'trig_no' },
];

test('leer rutinas siempre pasa; otra herramienta, nunca', () => {
  assert.equal(decide(ITEMS, RT({ action: 'list' }), fresh()).behavior, 'allow');
  assert.equal(decide(ITEMS, RT({ action: 'get', trigger_id: 'x' }), fresh()).behavior, 'allow');
  assert.equal(decide(ITEMS, { tool_name: 'Bash', input: { command: 'rm -rf /' } }, fresh()).behavior, 'deny');
  assert.equal(decide(ITEMS, undefined, fresh()).behavior, 'deny');
});

test('crear sólo la rutina aprobada con su nombre', () => {
  assert.equal(decide(ITEMS, RT({ action: 'create', body: { name: 'GaleCore - Nuevo' } }), fresh()).behavior, 'allow');
  assert.equal(decide(ITEMS, RT({ action: 'create', body: { name: 'GaleCore - Otro' } }), fresh()).behavior, 'deny');
  const state = fresh();
  assert.equal(decide(ITEMS, RT({ action: 'create', body: { name: 'GaleCore - Nuevo' } }), state).behavior, 'allow');
  assert.equal(decide(ITEMS, RT({ action: 'create', body: { name: 'GaleCore - Nuevo' } }), state).behavior, 'deny');   // no se duplica
  // Creada en una pasada anterior sin que llegara el trigger_id: la herramienta no ve la lista (las lecturas no le
  // piden permiso); deja un solo create por pasada y la skill busca por nombre antes (BF-0036).
  const before = [{ ...ITEMS[0], created_before: true }];
  const once = fresh();
  assert.equal(decide(before, RT({ action: 'create', body: { name: 'GaleCore - Nuevo' } }), once).behavior, 'allow');
  assert.equal(decide(before, RT({ action: 'create', body: { name: 'GaleCore - Nuevo' } }), once).behavior, 'deny');
});

test('un create que no prosperó se puede reintentar después de mirar la lista (no queda trabado)', () => {
  const before = [{ ...ITEMS[0], created_before: true }];
  const state = fresh();
  assert.equal(decide(before, RT({ action: 'list' }), state).behavior, 'allow');
  assert.equal(decide(before, RT({ action: 'create', body: { name: 'GaleCore - Nuevo' } }), state).behavior, 'allow');
  assert.equal(decide(before, RT({ action: 'create', body: { name: 'GaleCore - Nuevo' } }), state).behavior, 'deny');  // una vez
});

test('cambiar o ejecutar sólo una rutina con clic; una pausa sin clic sólo deshabilita', () => {
  assert.equal(decide(ITEMS, RT({ action: 'update', trigger_id: 'trig_ok', body: { cron_expression: '0 9 * * *' } }), fresh()).behavior, 'allow');
  assert.equal(decide(ITEMS, RT({ action: 'run', trigger_id: 'trig_ok' }), fresh()).behavior, 'allow');
  assert.equal(decide(ITEMS, RT({ action: 'update', trigger_id: 'trig_pausa', body: { enabled: false } }), fresh()).behavior, 'allow');
  assert.equal(decide(ITEMS, RT({ action: 'update', trigger_id: 'trig_pausa', body: { enabled: true } }), fresh()).behavior, 'deny');
  assert.equal(decide(ITEMS, RT({ action: 'update', trigger_id: 'trig_pausa', body: { enabled: false, name: 'x' } }), fresh()).behavior, 'deny');
  assert.equal(decide(ITEMS, RT({ action: 'run', trigger_id: 'trig_pausa' }), fresh()).behavior, 'deny');
  assert.equal(decide(ITEMS, RT({ action: 'update', trigger_id: 'trig_no', body: { enabled: false } }), fresh()).behavior, 'deny');
  assert.equal(decide(ITEMS, RT({ action: 'delete', trigger_id: 'trig_ok' }), fresh()).behavior, 'deny');
});

test('después de crear, un solo update de conectores sobre una rutina desconocida; nada de la rutina en sí', () => {
  const state = fresh();
  const connectors = RT({ action: 'update', trigger_id: 'trig_recien', body: { mcp_connections: [] } });
  assert.equal(decide(ITEMS, connectors, state).behavior, 'deny');                        // sin crear antes, no
  decide(ITEMS, RT({ action: 'create', body: { name: 'GaleCore - Nuevo' } }), state);
  assert.equal(decide(ITEMS, RT({ action: 'update', trigger_id: 'trig_recien', body: { enabled: true } }), state).behavior, 'deny');
  assert.equal(decide(ITEMS, RT({ action: 'update', trigger_id: 'trig_recien', body: { mcp_connections: [], schedule: 'x' } }), state).behavior, 'deny');
  assert.equal(decide(ITEMS, RT({ action: 'update', trigger_id: 'trig_recien', body: {} }), state).behavior, 'deny');
  assert.equal(decide(ITEMS, connectors, state).behavior, 'allow');
  assert.equal(decide(ITEMS, connectors, state).behavior, 'deny');                        // uno por rutina creada
  assert.equal(decide(ITEMS, RT({ action: 'update', trigger_id: 'trig_no', body: { mcp_connections: [] } }), fresh()).behavior, 'deny');
});

test('habla MCP por stdio y lee los aprobados del archivo', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-approve-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'aprobados.json');
  fs.writeFileSync(file, JSON.stringify(ITEMS));
  const input = new PassThrough(), output = new PassThrough();
  const lines = [];
  output.on('data', c => lines.push(...String(c).trim().split('\n').map(l => JSON.parse(l))));
  const created = path.join(dir, 'creados.json');
  const rl = serve(file, input, output, created);
  t.after(() => rl.close());
  input.write('﻿' + JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }) + '\n');
  input.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'aprobar', arguments: RT({ action: 'run', trigger_id: 'trig_ok' }) } }) + '\n');
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'aprobar', arguments: RT({ action: 'run', trigger_id: 'trig_no' }) } }) + '\n');
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'aprobar', arguments: RT({ action: 'create', body: { name: 'GaleCore - Nuevo' } }) } }) + '\n');
  for (let i = 0; i < 20 && lines.length < 5; i++) await new Promise(r => setImmediate(r));
  assert.deepEqual(lines.map(l => l.id), [1, 2, 3, 4, 5]);
  assert.deepEqual(JSON.parse(fs.readFileSync(created, 'utf8')), ['nuevo']);      // el Lab lo recuerda para la próxima pasada
  assert.equal(lines[0].result.protocolVersion, '2025-06-18');
  assert.equal(lines[1].result.tools[0].name, 'aprobar');
  assert.equal(JSON.parse(lines[2].result.content[0].text).behavior, 'allow');
  assert.match(JSON.parse(lines[3].result.content[0].text).message, /se aprueba en la pestaña Agentes/);
});

test('BF-0036: una rutina dada por borrada se recrea una sola vez por pasada', () => {
  const lost = [{ key: 'nuevo', approved: true, clicked: true, trigger_id: null, recreate: true, routine_name: 'GaleCore - Nuevo' }];
  const state = fresh();
  assert.equal(decide(lost, RT({ action: 'list' }), state).behavior, 'allow');
  assert.equal(decide(lost, RT({ action: 'create', body: { name: 'GaleCore - Nuevo' } }), state).behavior, 'allow');
  assert.equal(decide(lost, RT({ action: 'create', body: { name: 'GaleCore - Nuevo' } }), state).behavior, 'deny');
  const unclicked = [{ ...lost[0], clicked: false }];                       // sin el clic del trader, nunca
  assert.equal(decide(unclicked, RT({ action: 'create', body: { name: 'GaleCore - Nuevo' } }), fresh()).behavior, 'deny');
});
