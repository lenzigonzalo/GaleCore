const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFichas } = require('./lab-fichas');

function setup(stdout, err = null) {
  const calls = [];
  const execute = (cmd, args, opts, cb) => { calls.push({ cmd, args, opts }); cb(err, stdout, ''); };
  return { calls, fichas: createFichas({ root: '/raiz', environment: () => ({ X: '1' }), execute }) };
}

test('decide corre la CLI con los argumentos como lista y devuelve su JSON', async () => {
  const { fichas, calls } = setup(JSON.stringify({ status: 'DECIDED', id: 'f1' }));
  const r = await fichas.decide({ id: 'f1', choice: '2', text: 'Cubrir' });
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'DECIDED');
  assert.deepEqual(calls[0].args, ['-B', '-m', 'galecore_ai.adapters.cli', 'ficha', 'decide', 'f1', '--choice', '2', '--text', 'Cubrir']);
  assert.equal(calls[0].opts.cwd, '/raiz');
  assert.deepEqual(calls[0].opts.env, { X: '1' });
});

test('acepta no_tocar y no_por_ahora', async () => {
  for (const choice of ['no_tocar', 'no_por_ahora']) {
    const { fichas } = setup(JSON.stringify({ status: 'DECIDED' }));
    assert.equal((await fichas.decide({ id: 'f1', choice, text: 'x' })).status, 200);
  }
});

test('valida id, elección y largo del texto sin correr la CLI', async () => {
  const { fichas, calls } = setup('{}');
  await assert.rejects(fichas.decide({ id: ' ', choice: '1', text: 'x' }), { status: 400 });
  await assert.rejects(fichas.decide({ id: 'f1', choice: '1; rm', text: 'x' }), { status: 400 });
  await assert.rejects(fichas.decide({ id: 'f1', choice: '1', text: 'x'.repeat(501) }), { status: 400 });
  await assert.rejects(fichas.decide({ id: 'f1', choice: '1' }), { status: 400 });
  assert.equal(calls.length, 0);
});

test('si la CLI no devuelve DECIDED, 400 con el mensaje', async () => {
  const { fichas } = setup(JSON.stringify({ status: 'ERROR', error: 'Ficha desconocida.' }), new Error('exit 1'));
  const r = await fichas.decide({ id: 'f1', choice: '1', text: 'x' });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'Ficha desconocida.');
});

test('salida que no es JSON: 400 con mensaje genérico', async () => {
  const { fichas } = setup('boom', new Error('exit 1'));
  const r = await fichas.decide({ id: 'f1', choice: '1', text: 'x' });
  assert.equal(r.status, 400);
  assert.ok(r.body.error);
});
