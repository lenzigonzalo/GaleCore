import type { Paper, TradeChain, TradeState } from '../../api/trade';
import { alertsOf, needsRecovery } from './alerts';
import { nearestExit } from './dates';
import { classify, IdeaLeg, moveLeg, sameLegs, stepLeg, toggleLeg } from './ideas';
import { changed, FIRST, readSetups, saveSetups } from './setups';

const A = '2027-01-29', B = '2027-02-19', leg = (side: 'BUY' | 'SELL', type: 'C' | 'P', strike: number, expiration = A): IdeaLeg => ({ side, type, strike, expiration });
const CONDOR = [leg('SELL', 'P', 710), leg('BUY', 'P', 705), leg('SELL', 'C', 765), leg('BUY', 'C', 770)];
const chain = (strikes: number[], dead: number[] = []) => ({ rows: strikes.flatMap(strike => (['C', 'P'] as const).map(type => ({ strike, type, bid: dead.includes(strike) ? 0 : 1, ask: 1.1 }))) }) as unknown as TradeChain;

describe('las patas de una idea', () => {
  test('nunca se compra y se vende el mismo contrato: tocarlo de nuevo lo saca o lo da vuelta', () => {
    const one = toggleLeg([], leg('BUY', 'P', 740)); expect(toggleLeg(one, leg('SELL', 'P', 740))).toEqual([leg('SELL', 'P', 740)]); expect(toggleLeg(one, leg('BUY', 'P', 740))).toEqual([]);
    const calendar = toggleLeg(one, leg('SELL', 'P', 740, B)); expect(calendar).toHaveLength(2); expect(classify(calendar)).toBe('put_calendar');
  });
  test('más de cuatro patas no entran', () => { expect(toggleLeg(CONDOR, leg('BUY', 'C', 780))).toBe(CONDOR); });
  test('mover una pata va al strike cotizado más cercano, sin pisar otra ni cambiar la forma', () => {
    const c = chain([700, 705, 706, 708, 709, 710, 712, 765, 770], [708]);
    expect(moveLeg(CONDOR, 1, 708.2, c)[1].strike).toBe(709); expect(moveLeg(CONDOR, 1, 711, c).map(l => l.strike)).not.toContain(712); expect(new Set(moveLeg(CONDOR, 1, 710, c).slice(0, 2).map(l => l.strike)).size).toBe(2);
    expect(stepLeg(CONDOR, 1, 1, c)[1].strike).toBe(706); expect(stepLeg(CONDOR, 3, 1, c)).toBe(CONDOR);
  });
  test('el orden de las patas no hace otra idea; el vencimiento sí', () => { expect(sameLegs(CONDOR, [...CONDOR].reverse())).toBe(true); expect(sameLegs(CONDOR, CONDOR.map(l => ({ ...l, expiration: B })))).toBe(false); });
});

test('la salida cae siempre en una rueda, nunca en feriado ni fin de semana', () => {
  // 29/12: sábado 16 (18), domingo 17 (19) y feriado lunes 18 de enero (20).
  const sessions = [13, 14, 15, 16, 17, 21, 22]; expect([18, 19, 20].map(d => nearestExit(d, 25, sessions, '2026-12-29'))).toEqual([17, 17, 21]); expect(nearestExit(20, 20, sessions, '2026-12-29')).toBe(17);
  expect(nearestExit(18, 18, [], '2026-12-29')).toBe(17);
});

const position = { position: { positionId: 'p', structure: 'iron_condor', legs: CONDOR, entryAt: '2026-12-28T15:00:00Z', exitAt: null, realizedPnl: null } }, book = (b: object, more: object = {}) => ({ brokers: [], events: [], limits: {}, book: { broker: 'ibkr-paper', open: null, pending: null, ticket: null, closed: [], ...b }, ...more }) as unknown as Paper;
const base = { state: null, stateError: '', paper: book({}), error: '', syncError: '', blind: false, broker: undefined, name: 'IBKR Paper', info: null, infoError: '' }, ids = (more: object) => alertsOf({ ...base, ...more } as never).map(a => a.id);
describe('lo que hay que saber antes de operar está siempre a la vista', () => {
  test.each<[string, object]>([
    ['sin-libro', { paper: null, syncError: 'Sin respuesta.' }], ['ajena', { paper: book({}, { access: { mine: false, text: 'Es de otra persona.' }, readOnly: 'Es de otra persona.' }) }], ['corte', { paper: book({ open: position }), blind: true }], ['fallo', { error: 'La API rechazó la orden.' }],
    ['sin-actualizar', { syncError: 'x' }], ['lectura', { paper: book({}, { readOnly: 'Otra ventana escribe.' }) }], ['lectura', { paper: book({ open: { ...position, broker: 'simulado' } }) }], ['orden', { paper: book({ pending: { ref: 'r', kind: 'open', state: 'unknown' } }) }], ['bloqueo', { paper: book({ blocked: { detail: 'x', at: '' } }) }],
    ['liquidacion', { paper: book({ open: { ...position, settlement: { state: 'pendiente_de_verificacion', detail: 'x' } } }) }], ['afuera', { paper: book({ open: position }, { account: { state: 'cerrada_afuera' } }) }], ['entrada', { paper: book({ open: { ...position, estimatedEntry: true } }) }], ['sin-precio', { paper: book({ closed: [position] }) }],
    ['tardia', { paper: book({ open: { ...position, late: { seenAt: '', cancelled: true, ackAt: null } } }) }], ['vencida', { paper: book({ open: { ...position, exitDueSince: '2027-01-08' } }) }], ['aviso-stop', { paper: book({ open: { ...position, alerts: [{ id: 'stop', severity: 'alta', text: 'Tocó el stop' }] } }) }],
    ['no-salio', { paper: book({ lastUnfilled: { text: 'No se ejecutó.' } }) }], ['revisar', { paper: book({ closed: [{ ...position, position: { ...position.position, realizedPnl: -5 }, late: { cancelled: true } }] }) }],
    ['mercado', { stateError: 'x' }], ['dato', { state: { health: [{ name: 'VIX', state: 'missing' }] } as unknown as TradeState }], ['fechas', { state: { health: [], datesMissing: 'Faltan las fechas de la Fed.' } as unknown as TradeState }], ['capital', { infoError: 'x' }],
  ])('%s', (id, more) => { expect(ids(more)).toContain(id); });
  test('sin nada pendiente no hay avisos, y la cuenta ajena no se repite como sólo lectura', () => { expect(ids({})).toEqual([]); expect(ids({ paper: book({}, { access: { mine: false, text: 'x' }, readOnly: 'x' }) })).toEqual(['ajena']); });
  test('una orden cancelada sigue avisando hasta que IBKR lo confirme', () => { const p = book({ pending: { ref: 'r', kind: 'open', state: 'working', cancelAskedAt: '2026-12-28T15:00:00Z' } }); expect(needsRecovery(p)).toBe(true); expect(alertsOf({ ...base, paper: p } as never)[0].text).toMatch(/falta que IBKR la confirme/); });
});

test('un set up guardado vuelve igual, es de cada persona y uno roto no rompe la pantalla', () => {
  localStorage.clear(); const mine = { ...FIRST, name: 'Corto', range: [7, 14] as [number, number] }; saveSetups('a', { setups: [FIRST, mine], current: 'Corto' });
  expect(readSetups('a')).toEqual({ setups: [FIRST, mine], current: 'Corto' }); expect(readSetups('b').setups).toEqual([FIRST]); expect(changed(mine, FIRST)).toBe(true); expect(changed(mine, { ...mine, layers: [...mine.layers].reverse() })).toBe(false);
  localStorage.setItem('galecore:trade:setups:a', '{"setups":[{"name":1}]}'); expect(readSetups('a').setups).toEqual([FIRST]);
});
