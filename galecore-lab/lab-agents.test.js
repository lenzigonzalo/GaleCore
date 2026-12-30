const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { createAgents } = require('./lab-agents');

function setup(t, { pending = [{ key: 'resumen-diario', approved: true }], exit = 0, skill = true, stdout = '', stderr = '' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-lab-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const skillFile = path.join(root, 'SKILL.md');
  if (skill) fs.writeFileSync(skillFile, 'SKILL agentes-nube');
  const calls = { cli: [], spawn: [] };
  const execute = (cmd, args, opts, cb) => {
    calls.cli.push(args.join(' '));
    cb(null, JSON.stringify({ pending: typeof pending === 'function' ? pending(calls) : pending }));
  };
  const procs = [];
  const spawnProcess = (bin, args, opts) => {
    const proc = Object.assign(new EventEmitter(), { killed: false, kill() { this.killed = true; }, stdout: new EventEmitter(), stderr: new EventEmitter() });
    calls.spawn.push({ bin, args, opts }); procs.push(proc);
    if (exit !== null) setImmediate(() => {
      if (stdout) proc.stdout.emit('data', stdout);
      if (stderr) proc.stderr.emit('data', stderr);
      proc.emit('close', exit);
    });
    return proc;
  };
  const agents = createAgents({ root, environment: () => ({ X: '1', GALECORE_BASE_URL: 'http://127.0.0.1:1' }), binary: 'claude', execute, spawnProcess, timeoutMs: 50, skillFile, localAgents: false });
  return { agents, calls, procs };
}

test('sin pendientes no lanza nada', async t => {
  const { agents, calls } = setup(t, { pending: [] });
  assert.equal(await agents.applyOnce(), 'idle');
  assert.equal(calls.spawn.length, 0);
  assert.match(calls.cli[0], /agent pending$/);
});

test('con pendientes lanza Claude sin chat con la skill y sólo RemoteTrigger y el comando agent', async t => {
  const { agents, calls } = setup(t);
  assert.equal(await agents.applyOnce(), 'done');
  const { bin, args } = calls.spawn[0];
  assert.equal(bin, 'claude');
  assert.equal(args[0], '-p');
  assert.match(args[1], /SKILL agentes-nube/);
  assert.match(args[1], /resumen-diario/);
  assert.equal(args[1][0] !== '-', true, 'el argumento que sigue a -p no debe empezar con -');
  assert.deepEqual(args.slice(2, 6), ['--model', 'haiku', '--output-format', 'json']);
  assert.equal(args[6], '--mcp-config');
  assert.deepEqual(args.slice(8, 10), ['--permission-prompt-tool', 'mcp__galecore_aprobar__aprobar']);
  assert.deepEqual(args.slice(10), ['--allowedTools', 'Bash(python -m galecore_ai.adapters.cli agent:*)', 'PowerShell(python -m galecore_ai.adapters.cli agent:*)']);
});

test('WS-0133: lo no aprobado no lanza Claude ni queda con error; espera el clic en Agentes', async t => {
  const { agents, calls } = setup(t, { pending: [{ key: 'a', at: 'T1', approved: false }] });
  assert.equal(await agents.applyOnce(), 'idle');
  assert.equal(calls.spawn.length, 0);
  assert.equal(calls.cli.filter(c => / agent applied /.test(c)).length, 0);
});

test('WS-0133: la herramienta de permisos recibe sólo lo aprobado y el archivo se borra al terminar', async t => {
  let seen = null;
  const { agents, calls } = setup(t, { pending: [{ key: 'a', at: 'T1', approved: true, clicked: true }, { key: 'b', at: 'T1', approved: false }] });
  const spawnArgs = () => calls.spawn[0].args;
  const realSpawn = calls.spawn.push.bind(calls.spawn);
  calls.spawn.push = entry => {
    const mcp = JSON.parse(fs.readFileSync(entry.args[entry.args.indexOf('--mcp-config') + 1], 'utf8'));
    const server = mcp.mcpServers.galecore_aprobar;
    seen = { server, approvals: JSON.parse(fs.readFileSync(server.args[1], 'utf8')) };
    return realSpawn(entry);
  };
  assert.equal(await agents.applyOnce(), 'done');
  assert.equal(seen.server.command, process.execPath);
  assert.match(seen.server.args[0], /lab-approve\.js$/);
  assert.deepEqual(seen.approvals.map(i => i.key), ['a']);
  assert.match(spawnArgs()[1], /estos agentes, uno por uno: a\.$/);
  assert.equal(fs.existsSync(seen.server.args[1]), false);
});

test('WS-0133: la rutina que se dejó crear no se vuelve a crear en la pasada siguiente', async t => {
  const passes = [];
  const { agents, calls } = setup(t, { pending: [{ key: 'a', at: 'T1', approved: true, clicked: true, trigger_id: null }] });
  const realSpawn = calls.spawn.push.bind(calls.spawn);
  calls.spawn.push = entry => {
    const server = JSON.parse(fs.readFileSync(entry.args[entry.args.indexOf('--mcp-config') + 1], 'utf8')).mcpServers.galecore_aprobar;
    passes.push(JSON.parse(fs.readFileSync(server.args[1], 'utf8')));
    fs.writeFileSync(server.args[2], JSON.stringify(['a']));      // la herramienta dejó crear la rutina de «a»
    return realSpawn(entry);
  };
  await agents.applyOnce();
  await agents.applyOnce();
  assert.equal(passes[0][0].created_before, undefined);
  assert.equal(passes[1][0].created_before, true);
  assert.doesNotMatch(calls.spawn[0].args[1], /create anterior sin confirmar/i);
  assert.match(calls.spawn[1].args[1], /Create anterior sin confirmar \(buscá su rutina por nombre antes de crear\): a\./);
});

test('WS-0133: borrar el agente olvida el create anterior (otro con la misma clave se crea de cero)', async t => {
  const passes = [];
  let pass = 0;
  const byPass = [
    [{ key: 'a', at: 'T1', approved: true, clicked: true, trigger_id: null, requests: ['create'] }],
    [{ key: 'a', at: 'T2', approved: true, clicked: true, trigger_id: null, requests: ['delete'] }],
    [{ key: 'a', at: 'T3', approved: true, clicked: true, trigger_id: null, requests: ['create'] }],
  ];
  const { agents, calls } = setup(t, { pending: () => byPass[Math.min(pass, 2)] });
  const realSpawn = calls.spawn.push.bind(calls.spawn);
  calls.spawn.push = entry => {
    const server = JSON.parse(fs.readFileSync(entry.args[entry.args.indexOf('--mcp-config') + 1], 'utf8')).mcpServers.galecore_aprobar;
    passes.push(JSON.parse(fs.readFileSync(server.args[1], 'utf8')));
    if (pass === 0) fs.writeFileSync(server.args[2], JSON.stringify(['a']));
    pass += 1;
    return realSpawn(entry);
  };
  // Cada pasada deja el pedido siguiente (otro `at`): el Lab encadena las tres solo (BF-0036).
  await agents.applyOnce();
  for (let i = 0; i < 100 && (agents.isBusy() || passes.length < 3); i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(passes.length, 3);
  assert.equal(passes[2][0].created_before, undefined);
});

test('lo que sigue pendiente con el mismo pedido queda con error; si el pedido cambió, no se toca', async t => {
  const same = setup(t, { pending: [{ key: 'a', at: 'T1', approved: true }] });
  assert.equal(await same.agents.applyOnce(), 'done');
  const errors = same.calls.cli.filter(c => / agent applied /.test(c));
  assert.equal(errors.length, 1);
  assert.match(errors[0], /agent applied a --error El Lab no pudo aplicar el pedido/);
  const moved = setup(t, { pending: calls => [{ key: 'a', approved: true, at: calls.cli.length > 1 ? 'T2' : 'T1' }] });
  assert.equal(await moved.agents.applyOnce(), 'done');
  assert.equal(moved.calls.cli.filter(c => / agent applied /.test(c)).length, 0);
  const failed = setup(t, { pending: [{ key: 'a', at: 'T1', approved: true }], exit: 1 });
  assert.equal(await failed.agents.applyOnce(), 'failed');
  assert.equal(failed.calls.cli.filter(c => / agent applied /.test(c)).length, 1);
});

test('WS-0133: el error guarda la causa real (respuesta de Claude y permisos negados), no sólo el mensaje genérico', async t => {
  const stdout = JSON.stringify({ result: 'RemoteTrigger update rechazado:\n requiere aprobación', permission_denials: [{ tool_name: 'RemoteTrigger' }, { tool_name: 'RemoteTrigger' }] });
  const json = setup(t, { pending: [{ key: 'a', at: 'T1', approved: true }], stdout, stderr: 'Warning: no stdin data received' });
  assert.equal(await json.agents.applyOnce(), 'done');
  const error = json.calls.cli.find(c => / agent applied /.test(c));
  assert.match(error, /El Lab no pudo aplicar el pedido\. Detalle: permisos negados: RemoteTrigger · RemoteTrigger update rechazado: requiere aprobación$/);
  const leaked = setup(t, { pending: [{ key: 'a', at: 'T1', approved: true }], stdout: JSON.stringify({ result: 'export GALECORE_AGENT_KEY=gca_secreta123 y GALECORE_API_KEY=abc' }) });
  await leaked.agents.applyOnce();
  const masked = leaked.calls.cli.find(c => / agent applied /.test(c));
  assert.doesNotMatch(masked, /secreta123|=abc/);
  assert.match(masked, /GALECORE_AGENT_KEY=\*\*\* y GALECORE_API_KEY=\*\*\*/);
  const raw = setup(t, { pending: [{ key: 'a', at: 'T1', approved: true }], exit: 1, stderr: 'Not logged in' });
  assert.equal(await raw.agents.applyOnce(), 'failed');
  assert.match(raw.calls.cli.find(c => / agent applied /.test(c)), /Detalle: Not logged in$/);
});

test('si la skill no se puede leer no lanza nada y el pedido queda con error (nunca en silencio)', async t => {
  const { agents, calls } = setup(t, { pending: [{ key: 'a', at: 'T1', approved: true }], skill: false });
  assert.equal(await agents.applyOnce(), 'failed');
  assert.equal(calls.spawn.length, 0);
  assert.match(calls.cli.find(c => / agent applied /.test(c)), /agent applied a --error El Lab no pudo aplicar el pedido/);
});

test('la skill por defecto es la de esta carpeta (en el VPS el Lab no está en <root>/galecore-lab)', () => {
  assert.equal(fs.existsSync(path.join(__dirname, 'skills', 'agentes-nube', 'SKILL.md')), true);
});

test('una aplicación a la vez; al terminar se puede otra', async t => {
  const { agents, procs } = setup(t, { exit: null });
  const first = agents.applyOnce();
  for (let i = 0; i < 3; i++) await new Promise(r => setImmediate(r));
  assert.equal(agents.isBusy(), true);
  assert.equal(await agents.applyOnce(), 'busy');
  procs[0].emit('close', 0);
  assert.equal(await first, 'done');
});

test('BF-0023: un disparo durante una aplicación corre una vez más al terminar; sin disparo no hay segunda', async t => {
  const solo = setup(t, { exit: null });
  const only = solo.agents.applyOnce();
  for (let i = 0; i < 3; i++) await new Promise(r => setImmediate(r));
  solo.procs[0].emit('close', 0);
  assert.equal(await only, 'done');
  assert.equal(solo.agents.isBusy(), false);
  assert.equal(solo.procs.length, 1);
  const { agents, procs } = setup(t, { exit: null });
  const first = agents.applyOnce();
  for (let i = 0; i < 3; i++) await new Promise(r => setImmediate(r));
  assert.equal(await agents.applyOnce(), 'busy');   // llega durante la aplicación: se recuerda
  assert.equal(await agents.applyOnce(), 'busy');   // dos disparos seguidos son una sola vuelta más
  procs[0].emit('close', 0);
  assert.equal(await first, 'done');
  for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r));
  assert.equal(procs.length, 2, 'la vuelta extra lanzó otra aplicación');
  procs[1].emit('close', 0);
  for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r));
  assert.equal(procs.length, 2);
  assert.equal(agents.isBusy(), false);
});

test('BF-0023: start() aplica una vez al arrancar y no deja ningún timer', async t => {
  const realSet = global.setInterval; let intervals = 0;
  global.setInterval = (...a) => { intervals++; return realSet(...a); };
  t.after(() => { global.setInterval = realSet; });
  const { agents, calls } = setup(t, { pending: [] });
  agents.start(); agents.start();
  for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r));
  assert.equal(intervals, 0);
  assert.equal(calls.cli.length, 1, 'un solo agent pending al arrancar (el segundo start no hace nada)');
  agents.stop();
});

test('un proceso que falla o se pasa del tiempo se corta y no deja el Lab ocupado', async t => {
  const failing = setup(t, { exit: 1 });
  assert.equal(await failing.agents.applyOnce(), 'failed');
  const hung = setup(t, { exit: null });
  assert.equal(await hung.agents.applyOnce(), 'failed');
  assert.equal(hung.procs[0].killed, true);
  assert.equal(hung.agents.isBusy(), false);
});

test('sin el motor Claude no hace nada', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-lab-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const agents = createAgents({ root, environment: () => ({}), binary: null, localAgents: false, execute: () => assert.fail('no corre nada') });
  assert.equal(await agents.applyOnce(), 'busy');
  agents.start();
  agents.stop();
});

test('WS-0119: sólo un botón del monitor aplica los agentes locales (sin modelo, antes de la nube, aunque falle); el fin de turno no lee Supabase', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-lab-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const calls = [];
  const execute = (cmd, args, opts, cb) => { calls.push({ args: args.join(' '), opts }); cb(new Error('systemctl no anda'), ''); };
  const sinMotor = createAgents({ root, environment: () => ({ X: '1' }), binary: null, execute, side: 'vps' });
  assert.equal(await sinMotor.applyOnce(), 'busy');      // fin de turno del chat: nada local
  assert.equal(calls.length, 0);
  assert.equal(await sinMotor.applyOnce({ fromMonitor: true }), 'busy');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args, '-B -m galecore_ai.adapters.cli space agents --side vps');
  assert.equal(calls[0].opts.timeout, 60000);
  assert.deepEqual(calls[0].opts.env, { X: '1' });
  calls.length = 0;
  const conMotor = createAgents({ root, environment: () => ({}), binary: 'claude', execute, side: 'pc' });
  assert.equal(await conMotor.applyOnce({ fromMonitor: true }), 'idle');       // el error local no frena lo de la nube: sigue con `agent pending`
  assert.deepEqual(calls.map(c => c.args), ['-B -m galecore_ai.adapters.cli space agents --side pc', '-B -m galecore_ai.adapters.cli agent pending']);
});

test('BF-0036: lo aprobado que deja una pasada (rutina borrada en claude.ai) se aplica enseguida, con tope', async t => {
  // Cada «agent pending» devuelve un pedido aprobado con otro `at`: como si cada pasada dejara uno nuevo.
  let n = 0;
  const { agents, calls } = setup(t, { pending: c => {
    if (!/ agent pending$/.test(c.cli[c.cli.length - 1])) return [];
    n += 1;
    return [{ key: 'a', at: `T${n}`, approved: true, clicked: true, trigger_id: null }];
  } });
  await agents.applyOnce();
  for (let i = 0; i < 50 && agents.isBusy(); i++) await new Promise(r => setTimeout(r, 10));
  for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
  for (let i = 0; i < 50 && agents.isBusy(); i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(calls.spawn.length, 3);                                    // la pasada original y dos seguidas, no más
  assert.equal(calls.cli.filter(c => / agent applied /.test(c)).length, 0);  // lo nuevo no se marca con error
});

test('BF-0036: sin nada nuevo al terminar, no hay pasada extra', async t => {
  const { agents, calls } = setup(t, { pending: [{ key: 'a', at: 'T1', approved: true, clicked: true }] });
  await agents.applyOnce();
  for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
  assert.equal(calls.spawn.length, 1);
});

test('BF-0036: ejecutar con la rutina borrada: se recrea y se ejecuta en el mismo clic, sin error', async t => {
  // Lo que devuelve cada «agent pending», pasada por pasada (antes y después de cada una).
  const states = [
    [{ key: 'a', at: 'T1', approved: true, clicked: true, trigger_id: 'trig_1', requests: ['run'] }],
    [{ key: 'a', at: 'T2', approved: true, clicked: true, trigger_id: null, recreate: true, requests: ['settings', 'run'] }],
    [{ key: 'a', at: 'T3', approved: true, clicked: true, trigger_id: 'trig_2', requests: ['run'] }],
    [],
  ];
  let reads = 0;
  const seen = [];
  const { agents, calls } = setup(t, { pending: c => {
    if (!/ agent pending$/.test(c.cli[c.cli.length - 1])) return [];
    const i = [0, 1, 1, 2, 2, 3][reads] ?? 3;
    reads += 1;
    return states[i];
  } });
  const realSpawn = calls.spawn.push.bind(calls.spawn);
  calls.spawn.push = entry => {
    const server = JSON.parse(fs.readFileSync(entry.args[entry.args.indexOf('--mcp-config') + 1], 'utf8')).mcpServers.galecore_aprobar;
    seen.push({ items: JSON.parse(fs.readFileSync(server.args[1], 'utf8')), prompt: entry.args[1] });
    return realSpawn(entry);
  };
  await agents.applyOnce();
  for (let i = 0; i < 100 && (agents.isBusy() || seen.length < 3); i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(seen.length, 3);
  assert.match(seen[1].prompt, /Rutina borrada en claude\.ai \(mirá la lista antes de crearla de nuevo\): a\./);
  assert.equal(seen[2].items[0].trigger_id, 'trig_2');                                // la pasada 3 ejecuta la nueva
  assert.equal(calls.cli.filter(c => / agent applied /.test(c)).length, 0);           // nada quedó como error
});

test('BF-0036: Claude recibe la lista de lo aprobado (con su `at`) para que `agent applied` no dé por hecho un pedido nuevo', async t => {
  const { agents, calls } = setup(t, { pending: [{ key: 'a', at: 'T1', approved: true }] });
  let seen = null;
  const origPush = calls.spawn.push.bind(calls.spawn);
  calls.spawn.push = s => { seen = JSON.parse(fs.readFileSync(s.opts.env.GALECORE_AGENT_APPROVALS, 'utf8')); return origPush(s); };
  assert.equal(await agents.applyOnce(), 'done');
  assert.equal(calls.spawn[0].opts.env.GALECORE_BASE_URL, 'http://127.0.0.1:1');   // sigue lo que el motor usa
  assert.equal(calls.spawn[0].opts.env.X, undefined);                 // y nada más (WS-0157, B9)
  assert.deepEqual(seen.map(i => [i.key, i.at]), [['a', 'T1']]);
  assert.equal(fs.existsSync(calls.spawn[0].opts.env.GALECORE_AGENT_APPROVALS), false);   // se borra al terminar
});
