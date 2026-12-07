import { borradorDeFicha, carteraDe, eleccionPropuesta, fichasPendientes, hayAgentes, resumenVigilando, tituloDeEleccion } from './hoy';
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

test('propuesta de la mesa: qué elección adopta y va al borrador del chat', () => {
  const alts = [{ titulo: 'Cubrir' }, { titulo: 'Esperar' }];
  const prop = (opcion: number) => ({ opcion, por_que: 'pasa el tope', resigna: 'la suba', elegiria_otra_si: 'subís el tope' });
  expect(eleccionPropuesta({ id: 'a', estado: 'requiere_decision', alternativas: alts, propuesta: prop(2) })).toBe('2');
  expect(eleccionPropuesta({ id: 'a', estado: 'requiere_decision', alternativas: alts, propuesta: prop(0) })).toBe('no_tocar');
  expect(eleccionPropuesta({ id: 'a', estado: 'requiere_decision', alternativas: alts, propuesta: prop(3) })).toBeNull();
  expect(eleccionPropuesta({ id: 'a', estado: 'requiere_decision', alternativas: alts })).toBeNull();
  const p = fichasPendientes([piece('c', { name: 'Cartera', fichas: [ficha('a', { alternativas: alts, propuesta: prop(1) })] })])[0];
  expect(borradorDeFicha(p).split('\n').pop()).toBe('Propuesta de la mesa: Cubrir — pasa el tope');
});

test('carteraDe: suma los montos de la API y marca los brokers sin datos', () => {
  const c = carteraDe({ totalUsd: 1000, cash: [{ amountUsd: 100 }, { amountUsd: 150 }, { amountUsd: null }], brokers: [{ id: 'a', name: 'Tasty', status: 'ok' }, { id: 'b', name: 'IOL', status: 'error' }] });
  expect(c).toMatchObject({ totalUsd: 1000, cashUsd: 250, cashPct: 25, sinDatos: ['IOL'] });
  expect(carteraDe({})).toMatchObject({ totalUsd: null, cashUsd: null, cashPct: null, sinDatos: [], positions: [] });
});

test('resumenVigilando: cuenta y último pase', () => {
  const v = (o: Partial<Vigil>) => ({ id: 'x', kind: 'rule', lastAt: null, health: 'none', ...o }) as Vigil;
  const r = resumenVigilando([v({ kind: 'rule', lastAt: '2026-12-05T10:00:00Z', health: 'ok' }), v({ kind: 'agent', lastAt: '2026-12-05T12:00:00Z', health: 'failed' }), v({ kind: 'agent' })]);
  expect(r).toEqual({ reglas: 1, agentes: 2, ultimo: { at: '2026-12-05T12:00:00Z', ok: false } });
  expect(resumenVigilando([]).ultimo).toBeNull();
});
