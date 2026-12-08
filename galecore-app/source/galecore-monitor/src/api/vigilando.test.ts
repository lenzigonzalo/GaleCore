import { agentVigil, buildVigils, cloudAgentsAbout, lastText, nowRow, nowRows, ruleVigil, rulesOf } from './vigilando';
import { watchMarks } from '../components/chart/chartMarks';
import type { Watch } from './watches';
import type { SpaceItem } from './space';
import type { AgentRun } from './agents';

const rule = (o: Partial<Watch> = {}): Watch => ({ id: 'r1', symbol: 'NVDA', metric: 'price', condition: 'below', threshold: 170, words: '', created_at: '2026-12-01T14:00:00Z',
  label: 'precio de NVDA ≤ 170', status: 'active', strategy: 'NVDA rebote', ...o });
const piece = (key: string, c: Record<string, unknown>): SpaceItem => ({ kind: 'agent', key, title: key, content: JSON.stringify(c), format: 'json', visibility: 'private', version: 1, updatedAt: '', owner: '', isOwn: true });
const run = (o: Partial<AgentRun> = {}): AgentRun => ({ id: 'a', agent_key: 'noticias', origin: 'schedule', status: 'ok', created_at: '2026-12-03T15:00:00Z', finished_at: '2026-12-03T15:01:00Z', ...o });
// 04/12/2026 12:00 en Nueva York
const NOW = new Date('2026-12-04T17:00:00Z');

test('reglas: de cualquier estado, sin bajas pendientes; filtra por símbolo', () => {
  const content = { watches: [rule(), rule({ id: 'r2', status: 'met' }), rule({ id: 'r3', symbol: 'SPY' }), rule({ id: 'r4' })], unwatch: { r4: { at: 'x' } } };
  expect(rulesOf(content, 'nvda').map(w => w.id)).toEqual(['r1', 'r2']);
  expect(rulesOf(content).map(w => w.id)).toEqual(['r1', 'r2', 'r3']);
  expect(rulesOf(null, 'NVDA')).toEqual([]);
});

test('agentes: sólo en la nube, con `about` que incluya el símbolo', () => {
  const items = [
    piece('noticias', { id: 'Noticias NVDA', runs_on: 'cloud', about: ['nvda'], status: 'active', schedule: 'Cada 2 h', purpose: { kind: 'strategy', name: 'NVDA rebote' }, from_chat: 'c1' }),
    piece('sin-about', { id: 'x', runs_on: 'cloud', status: 'active' }),
    piece('otro', { id: 'y', runs_on: 'cloud', about: ['SPY'], status: 'active' }),
    piece('pc', { id: 'z', runs_on: 'pc', about: ['NVDA'], status: 'active' }),
    piece('baja', { id: 'w', runs_on: 'cloud', about: ['NVDA'], status: 'cancelled' }),
  ];
  expect(cloudAgentsAbout(items, 'NVDA').map(a => a.key)).toEqual(['noticias']);
  expect(cloudAgentsAbout(items).map(a => a.key)).toEqual(['noticias', 'otro']);
  expect(cloudAgentsAbout(items, 'NVDA')[0]).toMatchObject({ about: ['NVDA'], from_chat: 'c1', purpose: { name: 'NVDA rebote' } });
});

test('agente: modelo, costo de sus corridas y falla si la última terminó en error', () => {
  const [a] = cloudAgentsAbout([piece('noticias', { id: 'Noticias', runs_on: 'cloud', about: ['NVDA'], status: 'active', schedule: 'Cada 2 h', objective: 'Noticias que cambien la tesis' })]);
  const ok = agentVigil(a, [run({ cost_usd: 0.05 }), run({ id: 'b', cost_usd: 0.07, finished_at: '2026-12-02T15:00:00Z' })]);
  expect([ok.model, ok.health, ok.costUsd, ok.id]).toEqual([true, 'ok', 0.12000000000000001, 'agent:noticias']);
  const bad = agentVigil(a, [run({ status: 'error' })]);
  expect([bad.health, bad.outcome]).toEqual(['failed', 'failed']);
  expect(agentVigil(a, []).health).toBe('none');
});

test('las vigilancias con falla van primero', () => {
  const list = buildVigils({ watches: [rule(), rule({ id: 'r2', last: { at: '2026-12-04T15:00:00Z', outcome: 'failed', value: null } })] }, [], {});
  expect(list.map(v => v.id)).toEqual(['r2', 'r1']);
});

test('marcas: se cumplió, falló y lo más cerca (sólo si no se cumplió); las pasadas sin novedad no se dibujan', () => {
  const met = ruleVigil(rule({ id: 'm', met_at: { at: '2026-12-03T15:30:00Z', value: 169.8 }, nearest: { at: '2026-12-02T15:00:00Z', value: 171 }, last: { at: '2026-12-03T15:30:00Z', outcome: 'met', value: 169.8 } }));
  const near = ruleVigil(rule({ id: 'n', nearest: { at: '2026-12-03T16:30:00Z', value: 172.4, distance_pct: 1.41 }, last: { at: '2026-12-03T20:00:00Z', outcome: 'not_met', value: 175 } }));
  const fail = ruleVigil(rule({ id: 'f', failures: { count: 3, last_at: '2026-12-03T15:00:00Z', last_reason: 'sin dato' }, last: { at: '2026-12-03T15:00:00Z', outcome: 'failed', value: null, reason: 'sin dato' } }));
  const marks = watchMarks([met, near, fail]);
  expect(marks.map(m => m.id)).toEqual(['wm:m', 'wn:n', 'wf:f']);
  expect(marks.map(m => m.color)).toEqual(['#34d399', '#f59e0b', '#f87171']);
  expect(marks.every(m => m.kind === 'watch' && !!m.vigilId)).toBe(true);
  expect(marks[1].note).toMatch(/^172,40 · 0?3\/12 11:30$/);
  expect(marks[2].note).toContain('sin dato');
});

test('marcas de agentes: sólo corridas con error', () => {
  const [a] = cloudAgentsAbout([piece('noticias', { id: 'Noticias', runs_on: 'cloud', about: ['NVDA'], status: 'active' })]);
  const v = agentVigil(a, [run({ id: 'ok' }), run({ id: 'mal', status: 'error', summary: 'sin sesión' })]);
  const marks = watchMarks([v]);
  expect(marks.map(m => m.id)).toEqual(['wa:agent:noticias:mal']);
  expect(marks[0].vigilId).toBe('agent:noticias');
});

test('renglón «Ahora»: no se cumplió con lo más cerca', () => {
  const v = ruleVigil(rule({ last: { at: '2026-12-03T21:00:00Z', outcome: 'not_met', value: 175 }, nearest: { at: '2026-12-03T16:30:00Z', value: 172.4 },
    days: [{ day: '2026-12-03', passes: 78, met: false, failed: 0, nearest: { at: '2026-12-03T16:30:00Z', value: 172.4 } }] }));
  expect(nowRow(v, 0, NOW)?.text).toBe('NVDA rebote: 78 pasadas ayer, no se cumplió; lo más cerca 172,40 a las 11:30');
  expect(nowRow(v, Date.parse('2026-12-04T00:00:00Z'), NOW)).toBeNull();
});

test('renglón «Ahora»: se cumplió; falla en otro texto y primero', () => {
  const met = ruleVigil(rule({ id: 'm', met_at: { at: '2026-12-04T15:00:00Z', value: 169.8 }, last: { at: '2026-12-04T15:00:00Z', outcome: 'met', value: 169.8 } }));
  const bad = ruleVigil(rule({ id: 'f', strategy: null, label: 'precio de NVDA ≥ 200', failures: { count: 2, last_at: '2026-12-04T15:00:00Z' }, last: { at: '2026-12-04T15:05:00Z', outcome: 'failed', value: null } }));
  expect(nowRow(met, 0, NOW)?.text).toBe('NVDA rebote: se cumplió en 169,80 a las 10:00');
  const rows = nowRows([met, bad], 0, NOW);
  expect(rows.map(r => [r.id, r.failed])).toEqual([['f', true], ['m', false]]);
  expect(rows[0].text).toBe('precio de NVDA ≥ 200: sin dato desde 10:00');
  expect(nowRow(ruleVigil(rule({ status: 'cancelled', last: { at: '2026-12-04T15:00:00Z', outcome: 'not_met', value: 1 } })), 0, NOW)).toBeNull();
});

test('última pasada para el panel: la falla del sistema se dice aparte', () => {
  expect(lastText(ruleVigil(rule()), NOW)).toBe('Sin pasadas');
  expect(lastText(ruleVigil(rule({ last: { at: '2026-12-04T16:30:00Z', outcome: 'not_met', value: 1 } })), NOW)).toBe('No se cumplió · 11:30');
  expect(lastText(ruleVigil(rule({ last: { at: '2026-12-04T16:30:00Z', outcome: 'failed', value: null } })), NOW)).toBe('Falló · 11:30');
});
