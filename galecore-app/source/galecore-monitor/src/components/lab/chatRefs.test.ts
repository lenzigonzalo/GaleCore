import { offeredFor, recentFor, useChatRefs } from './chatRefs';
import { receivedLayers } from './LabReceived';
import { pieceRef, BoardPiece } from './LabBoard';

const ref = (id: string, kind = 'cartera') => ({ id, kind, label: id });

beforeEach(() => useChatRefs.getState().reset());

test('lo que una vista deja de mostrar pasa a «visto antes»; los datos de tablero van después, con su propio tope', () => {
  const s = () => useChatRefs.getState();
  s().offer('inicio', [ref('cartera:todas')]);
  s().offer('tablero', [ref('tablero:p/t', 'tablero'), ref('dato:p/t/a', 'dato')]);
  s().offer('inicio', []);
  s().offer('tablero', []);
  expect(s().recent.map(r => r.id)).toEqual(['tablero:p/t', 'cartera:todas', 'dato:p/t/a']);
  s().offer('grande', Array.from({ length: 20 }, (_, i) => ref('dato:g/' + i, 'dato'))); s().offer('grande', []);
  expect(s().recent.filter(r => r.kind !== 'dato').map(r => r.id)).toEqual(['tablero:p/t', 'cartera:todas']);
  expect(s().recent.filter(r => r.kind === 'dato')).toHaveLength(8);
  // Lo que ya está en pantalla o en la conversación no se repite.
  expect(recentFor(s().recent, [ref('cartera:todas')], []).map(r => r.id)).not.toContain('cartera:todas');
  expect(recentFor(s().recent, [], [ref('tablero:p/t')]).map(r => r.id)).not.toContain('tablero:p/t');
});

test('el «+» no repite lo que ya tiene la conversación', () => {
  expect(offeredFor({ a: [ref('x'), ref('y')], b: [ref('x')] }, [ref('y')]).map(r => r.id)).toEqual(['x']);
});

test('qué recibió el modelo: cada bloque de los hechos en su capa y lo fijo por nombre y tamaño', () => {
  const layers = receivedLayers({ id: 'm', role: 'user', text: 'hola', at: '',
    refs: [{ id: 'cartera:todas', kind: 'cartera', label: 'Tu cartera', tools: ['galecore get account.portfolio'] }], refsText: '[Referencias…]\n- Tu cartera',
    context: { facts: '[reloj] Ahora\r\n[mercado] SPY 700\r\n[mapa de GaleCore] Lo que sirve\r\n- market_data: quote\r\n[espacio] demo\r\n  nombre: Gonza', asked: '[capacidades] ninguna',
      fixed: { product: 15360, project: 'personal', projectSize: 1600 } } });
  const by = Object.fromEntries(layers.map(l => [l.title, l.text]));
  expect(Object.keys(by)).toEqual(['Referencias', 'Del momento', 'Tu perfil', 'Puede buscar', 'Siempre']);
  expect(by['Del momento']).toBe('[reloj] Ahora\n[mercado] SPY 700');
  expect(by['Tu perfil']).toContain('nombre: Gonza');
  expect(by['Puede buscar']).toContain('Tu cartera: galecore get account.portfolio');
  expect(by['Puede buscar']).toContain('- market_data: quote');
  expect(by['Siempre']).toContain('PRODUCT.md, 15 KB');
  expect(by['Siempre']).toContain('Proyecto personal');
  expect(by['Puede buscar']).toContain('carpeta del proyecto personal');
  expect(layers[0].line).toBe('Tu cartera');   // la línea cerrada nombra lo que viajó, no el encabezado
});

test('qué recibió el modelo: el pedido tal cual, lo que suma el adaptador y el espacio fallido en el perfil', () => {
  const layers = receivedLayers({ id: 'm', role: 'user', text: '/demo', at: '',
    context: { preface: 'aplicá la skill «Demo»', facts: '[reloj] Ahora\n[espacio del trader] consulta fallida', asked: '',
      fixed: { product: 2048, project: 'personal', adapter: [{ name: 'instrucciones de los brókers conectados', size: 3072 }] } } });
  const by = Object.fromEntries(layers.map(l => [l.title, l.text]));
  expect(by['Con tu pedido']).toBe('aplicá la skill «Demo»');
  expect(by['Tu perfil']).toContain('consulta fallida');
  expect(by['Del momento']).toBe('[reloj] Ahora');
  expect(by['Siempre']).toContain('Instrucciones de los brókers conectados (3 KB)');
});

test('un dato de tablero dice fuente, si está en vivo, cuándo se leyó y dónde está cómo se calcula', () => {
  const p: BoardPiece = { id: 'dolares', title: 'Dólares', shape: 'table', refresh: '15m', capability: 'argentina.dolares', request: { path: '/x' },
    info: { what: 'Dólares y brecha' } };
  const r = pieceRef('arg', 'tablero', 'Argentina', p, { sig: '', status: 'ok', at: Date.parse('2026-12-09T13:05:00Z'), attempt: 0 });
  expect(r.id).toBe('dato:arg/tablero/dolares');
  expect(r.summary).toContain('fuente: GaleCore argentina.dolares');
  expect(r.summary).toContain('se actualiza cada 15 min');
  expect(r.summary).toContain('la fuente no da su hora, leído');
  expect(pieceRef('arg', 'tablero', 'Argentina', p, { sig: '', status: 'ok', at: 1, attempt: 0, data: { asOf: '2026-12-09' } }).summary).toContain('dato al ');
  expect(r.summary).toContain('«returns» de argentina.dolares');
  expect(r.tools).toEqual(['galecore get argentina.dolares', 'galecore list']);
  const sinFuente = pieceRef('arg', 'tablero', 'Argentina', { ...p, capability: undefined, info: undefined });
  expect(sinFuente.summary).toContain('el tablero no lo declara');
  expect(sinFuente.summary).toContain('todavía sin leer');
});
