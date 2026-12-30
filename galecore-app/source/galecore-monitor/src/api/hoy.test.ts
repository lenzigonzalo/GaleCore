import { borradorDeFicha, carteraDe, fichasPendientes, hayAgentes, resumenVigilando, tituloDeEleccion, estadoVigilancia } from './hoy';
import type { SpaceItem } from './space';
import type { Vigil } from './vigilando';

const piece = (key: string, c: Record<string, unknown>): SpaceItem => ({ kind: 'agent', key, title: key, content: JSON.stringify(c), format: 'json', visibility: 'private', version: 1, updatedAt: '', owner: '', isOwn: true });
const ficha = (id: string, o: Record<string, unknown> = {}) => ({ id, estado: 'requiere_decision', decision: '¿Cubrimos?', actualizada: '2026-12-05T10:00:00Z', ...o });

test('fichasPendientes: sólo requiere_decision, de cualquier agente, las más nuevas primero', () => {
  const items = [
    piece('cartera', { name: 'Cartera', project: 'p1', fichas: [ficha('a'), ficha('b', { estado: 'ok' }), ficha('c', { actualizada: '2026-12-05T12:00:00Z' })] }),
    piece('otro', { fichas: [ficha('d', { actualizada: '2026-12-05T11:00:00Z' })] }),
    piece('sin-fichas', { runs_on: 'cloud' }),
    { ...piece('x', { fichas: [ficha('z')] }), kind: 'skill' } as SpaceItem,
  ];
  const out = fichasPendientes(items);
  expect(out.map(p => p.ficha.id)).toEqual(['c', 'd', 'a']);
  expect(out[0]).toMatchObject({ agent: 'Cartera', project: 'p1' });
  expect(out[1]).toMatchObject({ agent: 'otro', project: null });
});

test('fichasPendientes: un agente borrado (cancelled) no pide decisiones (BF-0036)', () => {
  expect(fichasPendientes([piece('borrado', { status: 'cancelled', fichas: [ficha('a')] })])).toEqual([]);
});

test('hayAgentes: con fichas o en la nube', () => {
  expect(hayAgentes([])).toBe(false);
  expect(hayAgentes([piece('a', { runs_on: 'pc' })])).toBe(false);
  expect(hayAgentes([piece('a', { fichas: [] })])).toBe(true);
  expect(hayAgentes([piece('a', { runs_on: 'cloud' })])).toBe(true);
});

test('título de la elección y borrador del chat', () => {
  const p = fichasPendientes([piece('c', { name: 'Cartera', fichas: [ficha('a', { sabe: ['x', 'y'], no_mide: ['z'], alternativas: [{ titulo: 'Cubrir' }, { titulo: 'Esperar' }] })] })])[0];
  expect(tituloDeEleccion(p.ficha, '2')).toBe('Esperar');
  expect(tituloDeEleccion(p.ficha, 'no_tocar')).toBe('No tocar');
  expect(tituloDeEleccion(p.ficha, 'no_por_ahora')).toBe('No por ahora');
  expect(borradorDeFicha(p)).toBe('Sobre la ficha de Cartera: ¿Cubrimos?\nSabe: x · y\nNo mide: z\nAlternativas: 1) Cubrir 2) Esperar');
});

test('carteraDe: suma los montos de la API y marca los brokers sin datos', () => {
  const c = carteraDe({ totalUsd: 1000, cash: [{ amountUsd: 100 }, { amountUsd: 150 }, { amountUsd: null }], brokers: [{ id: 'a', name: 'Tasty', status: 'ok' }, { id: 'b', name: 'IOL', status: 'error' }] });
  expect(c).toEqual({ totalUsd: 1000, cashUsd: 250, cashPct: 25, sinDatos: ['IOL'] });
  expect(carteraDe({})).toEqual({ totalUsd: null, cashUsd: null, cashPct: null, sinDatos: [] });
});

const enRueda = new Date('2026-12-07T15:10:00Z');
test('resumenVigilando: cuenta y último pase', () => {
  const v = (o: Partial<Vigil>) => ({ id: 'x', kind: 'rule', lastAt: null, health: 'none', ...o }) as Vigil;
  const r = resumenVigilando([v({ kind: 'rule', status: 'active', lastAt: '2026-12-05T10:00:00Z', health: 'ok' }), v({ kind: 'agent', status: 'active', lastAt: '2026-12-05T12:00:00Z', health: 'failed' }), v({ kind: 'agent', status: 'active' }),
    v({ kind: 'agent', status: 'paused', lastAt: '2026-12-06T12:00:00Z' }), v({ kind: 'rule', status: 'expired' })], enRueda);
  expect(r).toEqual({ reglas: 1, agentes: 2, inactivas: 2, ultimo: { at: '2026-12-05T12:00:00Z', ok: false, vieja: expect.any(Boolean) }, fallaron: 1, sinRevisar: { n: 1, desde: '2026-12-05T10:00:00Z' } });
  expect(resumenVigilando([]).ultimo).toBeNull();
});

test('ninguna regla queda en verde con más de una rueda de atraso', () => {
  const v = (o: Partial<Vigil>) => ({ id: 'x', kind: 'rule', status: 'active', lastAt: null, health: 'ok', ...o }) as Vigil;
  expect(estadoVigilancia(v({ lastAt: '2026-12-14T19:00:00Z' }), new Date('2026-12-28T18:00:00Z'))).toEqual({ tone: 'warning', text: 'Sin revisar desde el 14/12' });
  expect(estadoVigilancia(v({}), enRueda)).toEqual({ tone: 'off', text: 'Todavía no revisó' });
  expect(estadoVigilancia(v({ lastAt: '2026-12-07T15:05:00Z' }), enRueda).tone).toBe('ok');
  expect(estadoVigilancia(v({ kind: 'agent', lastAt: '2026-12-01T15:05:00Z' }), enRueda)).toEqual({ tone: 'off', text: 'Encendido' });
  // Un fin de semana largo no es atraso: la última rueda fue la del jueves 24.
  expect(estadoVigilancia(v({ lastAt: '2026-12-24T17:55:00Z' }), new Date('2026-12-27T18:00:00Z')).tone).toBe('ok');
});

test('carteraDe: un total con MEP dudoso lo dice con sus motivos y el total al último MEP sano', () => {
  expect(carteraDe({ totalUsd: 1000, totalIsDoubtful: true, totalAtLastGoodFxUsd: 950, fx: { reasons: ['Saltó 12 %.'] } }).mepDudoso).toEqual({ motivo: 'Saltó 12 %.', totalSano: 950 });
  expect(carteraDe({ totalUsd: 1000, fx: { reasons: [] } }).mepDudoso).toBeUndefined();
});

test('carteraDe: un broker que nunca se conectó o se dejó afuera no es un dato que falta; uno que sumaba y se desconectó, sí', () => {
  const brokers = [{ id: 't', name: 'Tastytrade', status: 'ok' }, { id: 'i', name: 'IBKR', status: 'missing' }, { id: 'o', name: 'IOL', status: 'excluded' }, { id: 's', name: 'Otro', status: 'soon' }];
  expect(carteraDe({ totalUsd: 10, brokers }).sinDatos).toEqual([]);
  expect(carteraDe({ totalUsd: 10, brokers, gaps: [{ name: 'IBKR', kind: 'disconnected' }] }).sinDatos).toEqual(['IBKR']);
});
