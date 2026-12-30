import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { deskApi } from '../../api/desk';
import { exploreApi } from '../../api/explore';
import * as links from '../../api/instrumentLinks';
import * as api from '../../api/trade';
import { Trade } from '../../pages/Trade';
import { GUARD_MS } from '../trade/TwoStep';
import { useMarketStore } from '../../store/useMarketStore';

jest.mock('../../api/explore', () => { const wait = () => new Promise(() => undefined); return { exploreApi: { radar: jest.fn(wait), reading: jest.fn(wait), search: jest.fn(wait), scenarios: jest.fn(wait), stress: jest.fn(wait), closing: jest.fn(wait) } }; });
const none = () => undefined, never = () => new Promise<never>(none), inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const EXP = inDays(39), LEGS = [['SELL', 'P', 710], ['BUY', 'P', 705], ['SELL', 'C', 765], ['BUY', 'C', 770]] as const, allow = { can: true, why: null };
const expiry = { label: EXP, dte: 39, atmStrike: 738, straddle: 24, straddlePct: 3.2 }, rows = [700, 705, 706, 710, 711, 738, 764, 765, 770, 775].flatMap(strike => ['C', 'P'].map(type => ({ strike, type, bid: 1, ask: 1.1, iv: .14, delta: .2, openInterest: 100 })));
const state = { mode: 'live', session: inDays(0), marketPhase: 'abierto', generatedAt: new Date().toISOString(), spot: 738, prices: Array.from({ length: 80 }, (_, i) => ({ t: inDays(i - 80), o: 735, h: 740, l: 730, c: 736, v: 1 })), averages: {}, levels: [], metrics: [], relations: [], markets: [], situations: [], extremeChanges: 0, measuredChanges: 0, term: [expiry], move: { label: EXP }, events: [], health: [], missing: [] };
const view = (more: object = {}) => ({ structure: 'iron_condor', expiration: EXP, dte: 39, legs: LEGS.map(([side, type, strike]) => ({ side, type: type === 'P' ? 'PUT' : 'CALL', strike, bid: 1, ask: 1.1, delta: .1 })), credit: 1.4, midCredit: 1.5, maxLoss: 360, maxGain: 140, costs: 5.28, breakevens: [708.6, 766.4], greeks: null, payoff: [{ price: 700, atExpiry: -360, today: 0 }, { price: 738, atExpiry: 140, today: 0 }], problem: null, cost: { state: 'vigente', operable: true, reason: null, limitCredit: 1.4, naturalCredit: 1.4, executableNow: true, closeNow: 1.6, totalUsd: 25.28, warnings: [] }, ...more });
const paper = (book: object = {}, more: object = {}) => ({ brokers: [{ id: 'ibkr-paper', name: 'IBKR Paper', ready: true, detail: '' }], events: [], realized: 0, phase: 'abierto', nextRun: null, limits: { maxLossUsd: 500, maxOpen: 1, entriesPerDay: 1, monthlyLossUsd: 1000, exitDte: 21, takeProfitPct: 50, stopLossPct: 100, debitStopPct: 50 },
  capabilities: { monitor: allow, cancel: allow, open: allow, close: allow, value: allow }, book: { enabled: false, lastRunAt: null, open: null, pending: null, ticket: null, broker: 'ibkr-paper', closed: [], ...book }, ...more }) as unknown as api.Paper;
const ticket = { id: 't1', kind: 'open', broker: 'ibkr-paper', expiresAt: new Date(Date.now() + 9e5).toISOString(), checks: [], thesis: { author: 'trader', structure: 'iron_condor', summary: 'Rango', for: [], against: [], invalidIf: 'Sale' }, structure: view() };
const held = { orderRef: 'GCT-1', marks: [], broker: 'ibkr-paper', thesis: ticket.thesis, exitPlan: { chosen: null, ruleDate: inDays(18), effective: inDays(18), byTrader: false }, position: { positionId: 'p1', structure: 'iron_condor', status: 'OPEN', legs: view().legs.map(l => ({ ...l, expiration: EXP, entryPrice: 1, exitPrice: null })), entryCredit: 1.4, maxRisk: 365, entryAt: new Date().toISOString(), exitAt: null, exitDebit: null, exitReason: null, realizedPnl: null, unrealizedPnl: -20, lastSpreadValue: 1.55, currentDte: 39, entryDte: 39, lastValuedAt: new Date().toISOString(), valuationProblems: null } };
const idea = (legs: readonly (readonly [string, string, number])[] = LEGS) => sessionStorage.setItem('galecore:trade:ideas', JSON.stringify({ who: null, ideas: [{ id: 'i1', legs: legs.map(([side, type, strike]) => ({ side, type, strike, expiration: EXP })), exitOn: null, from: 'prueba', trace: null, draft: null }], front: 'i1' }));
const bar = () => screen.findByRole('region', { name: 'Idea al frente' }), win = (name: string) => screen.findByRole('region', { name });

let book: api.Paper, structure: jest.SpyInstance, confirm: jest.SpyInstance;
beforeEach(() => {
  useMarketStore.setState({ tickers: {} });
  Object.values(exploreApi).forEach(f => (f as jest.Mock).mockImplementation(never));
  sessionStorage.clear(); localStorage.clear(); book = paper(); HTMLCanvasElement.prototype.getContext = (() => null) as never;
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 1300 }); Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 740 });
  window.ResizeObserver = class { constructor(private cb: () => void) {} observe() { this.cb(); } disconnect() {} unobserve() {} } as never;
  jest.spyOn(api, 'fetchTradeState').mockResolvedValue(state as never); jest.spyOn(api.paperApi, 'get').mockImplementation(async () => book); jest.spyOn(deskApi, 'get').mockImplementation(never); jest.spyOn(links, 'fetchInstrumentExposure').mockImplementation(never); jest.spyOn(deskApi, 'history').mockImplementation(never);
  jest.spyOn(deskApi, 'layers').mockResolvedValue({ layers: [], pastEvents: [], missing: [], sessions: [1, 2, 15, 16, 17, 21, 39] } as never); jest.spyOn(api.liveSource, 'chain').mockImplementation(async e => ({ expiry: e, spot: 738, asOf: new Date().toISOString(), rows, notes: [] }) as never);
  structure = jest.spyOn(api.liveSource, 'structure').mockResolvedValue(view() as never); jest.spyOn(api.liveSource, 'exit' as never).mockImplementation(never as never); confirm = jest.spyOn(api.paperApi, 'confirm').mockImplementation(never);
});
afterEach(() => { jest.restoreAllMocks(); });
const start = async () => { const r = render(<Trade subscribeSymbol={none} unsubscribeSymbol={none}/>); await screen.findByText('738,00'); return r; };

test('abre con el gráfico, sin nada armado y sin ofrecer órdenes', async () => {
  await start(); expect(screen.getByRole('img', { name: /Flechas para mover el cursor/ })).toBeTruthy(); expect(screen.queryByRole('button', { name: /Revisar orden|Enviar/ })).toBeNull();
});

const sleep = (ms: number) => act(async () => { await new Promise(r => setTimeout(r, ms)); });
const region = (name: string) => screen.findByRole('region', { name });
const btn = (w: HTMLElement, name: string | RegExp) => within(w).getByRole('button', { name }) as HTMLButtonElement;
const ready = async (w: HTMLElement, name: string | RegExp) => { await waitFor(() => expect(btn(w, name).disabled).toBe(false)); return btn(w, name); };
const open = { canConfirm: true, blocked: null, expired: false };
const info = { riskUsd: 365, priceSource: 'x', valuedAgeSeconds: 5, valuationStale: false, canClose: true, closeBlocked: null };
const pending = (state: string, more: object = {}) => ({ ref: 'GCT-9', kind: 'open', state, sentAt: new Date(Date.now() - 32_000).toISOString(), structure: view(), ...more });
const closeTicket = { ...ticket, id: 'c1', kind: 'close', positionId: 'p1', reason: 'MANUAL', structure: view({ credit: -1.71 }) };

test('armada: los números son los de la API, con comisiones, y la salida no cae en un día sin rueda', async () => {
  idea(); await start(); const b = await bar(); await waitFor(() => expect(b.textContent).toContain('−365')); expect(b.textContent).toContain('Cantidad1'); expect(b.textContent).toContain('Cobrás1,40'); expect(b.textContent).toContain('135'); expect(b.textContent).not.toMatch(/Tesis|Plan de salida/);
  // La regla cae a 18 días, que no es rueda: se usa la anterior.
  await waitFor(() => expect((api.liveSource.exit as unknown as jest.Mock).mock.calls.some(([q]) => q.exitDays === 17)).toBe(true));
});

test('una pata suelta muestra la pérdida que da la API y no se puede enviar', async () => {
  structure.mockResolvedValue(view({ structure: 'custom', credit: 10.47, maxLoss: 72953, maxGain: 1047, costs: 1.32 })); idea([['SELL', 'P', 738]]); await start(); const b = await bar();
  await waitFor(() => expect(b.textContent).toContain('−72.954')); expect(b.textContent).toContain('tope 500'); expect(btn(b, 'Revisar orden').disabled).toBe(true);
});

test('lo que el stop no protege se dice en la barra y no se puede enviar', async () => {
  structure.mockResolvedValue(view({ cost: { ...view().cost, stopProblem: 'el stop queda más lejos que la pérdida máxima' } })); idea(); await start(); const b = await bar();
  expect(await within(b).findByText('No se puede abrir: el stop queda más lejos que la pérdida máxima.')).toBeTruthy(); expect(btn(b, 'Revisar orden').disabled).toBe(true);
});

test('− y + cambian el precio y la cuenta se vuelve a pedir a la API', async () => {
  idea(); await start(); const b = await bar(); await waitFor(() => expect(b.textContent).toContain('−365')); structure.mockImplementation(async (q: api.StructureBody) => view({ credit: q.limitCredit ?? 1.4 }) as never);
  fireEvent.click(btn(b, 'Subir el precio')); await waitFor(() => expect(b.textContent).toContain('1,41')); expect(structure).toHaveBeenCalledWith(expect.objectContaining({ limitCredit: 1.41 }));
});

test('enviar prepara sin tesis, confirma en la misma barra, y un doble clic no envía', async () => {
  const prepare = jest.spyOn(api.paperApi, 'prepare').mockImplementation(async () => { book = paper({ ticket }, { ticketState: open }); return book; });
  idea(); await start(); const send = await ready(await bar(), 'Revisar orden'); fireEvent.click(send); fireEvent.click(send);
  const c = await region('Confirmar orden'); expect(prepare).toHaveBeenCalledTimes(1); expect(Object.keys(prepare.mock.calls[0][0])).not.toEqual(expect.arrayContaining(['summary', 'invalidIf']));
  expect(c.textContent).toMatch(/Vender 1 · crédito 1,40 · riesgo 365 USD · IBKR Paper/);
  const go = btn(c, 'Enviar a 1,40'); expect(go.disabled).toBe(true); fireEvent.click(go); expect(confirm).not.toHaveBeenCalled();
  await sleep(GUARD_MS + 50); fireEvent.click(btn(c, 'Enviar a 1,40')); expect(confirm).toHaveBeenCalledWith('t1', { width: false, stale: false });
});

test('Escape en la confirmación descarta la preparada y vuelve a la barra armada', async () => {
  const discard = jest.spyOn(api.paperApi, 'discard').mockImplementation(async () => { book = paper(); return book; }); book = paper({ ticket }, { ticketState: open }); await start(); await region('Confirmar orden');
  fireEvent.keyDown(document, { key: 'Escape' }); expect(await bar()).toBeTruthy(); expect(discard).toHaveBeenCalledWith('t1'); expect(confirm).not.toHaveBeenCalled();
});

test('si cambia el precio de la orden preparada hay que confirmar otra vez', async () => {
  book = paper({ ticket }, { ticketState: open }); await start(); const c = await region('Confirmar orden'); await sleep(GUARD_MS + 50); expect(btn(c, 'Enviar a 1,40').disabled).toBe(false);
  book = paper({ ticket: { ...ticket, structure: view({ credit: 1.35 }) } }, { ticketState: { ...open } }); jest.spyOn(api.paperApi, 'limit').mockImplementation(never);
  // El libro se relee y trae otro precio.
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); }); await waitFor(() => expect(within(c).queryByRole('button', { name: 'Enviar a 1,35' })).toBeTruthy(), { timeout: 12_000 });
  expect(btn(c, 'Enviar a 1,35').disabled).toBe(true); fireEvent.click(btn(c, 'Enviar a 1,35')); expect(confirm).not.toHaveBeenCalled();
}, 20_000);

test('stop fuera de riesgo exige revisión y deja disponible el cierre manual', async () => {
  book = paper({ open: held }, { openState: { ...info, stopReviewRequired: true } });
  await start();
  const p = await region('Posición abierta');
  expect(within(p).getByRole('alert').textContent).toContain('El stop no protege');
  expect(within(p).getByText('Revisar')).toBeTruthy();
  expect(btn(p, 'Preparar cierre').disabled).toBe(false);
  expect(confirm).not.toHaveBeenCalled();
});

test('sin almacén configurado queda la terminal de análisis sin órdenes', async () => {
  idea();
  jest.spyOn(api.paperApi, 'get').mockRejectedValue({ response: { status: 503, data: { code: 'trade_store_unconfigured' } } });
  await start();
  expect(await screen.findByText('Solo análisis')).toBeTruthy();
  const b = await bar();
  expect(within(b).getByText('Ver resultado')).toBeTruthy();
  expect(screen.queryByText('Revisar orden')).toBeNull();
  expect(screen.queryByText('Libro')).toBeNull();
  expect(screen.queryByText('Leyendo el libro de Paper.')).toBeNull();
  expect(screen.getByText('Jugadas')).toBeTruthy();
  expect(screen.getByRole('img', { name: /Flechas para mover el cursor/ })).toBeTruthy();
  expect(confirm).not.toHaveBeenCalled();
});

test('con precio viejo se dice y se acepta aparte', async () => {
  book = paper({ open: held, ticket: closeTicket }, { openState: info, ticketState: { ...open, needsStaleOk: true, warning: 'Hay patas con precio viejo.', closeResultUsd: -31 } }); await start(); const c = await region('Confirmar cierre');
  expect(c.textContent).toContain('Hay patas con precio viejo.'); await sleep(GUARD_MS + 50); fireEvent.click(btn(c, 'Cerrar a 1,71 igualmente')); expect(confirm).toHaveBeenCalledWith('c1', { width: false, stale: true });
});

test('esperando: precio, hace cuánto y cancelar en dos pasos', async () => {
  const cancel = jest.spyOn(api.paperApi, 'repair').mockImplementation(never); book = paper({ pending: pending('working') }); await start(); const w = await region('Orden enviada'); expect(w.textContent).toMatch(/Esperando · 1,40 · hace 0:3\d/);
  const k = btn(w, 'Cancelar'); fireEvent.click(k); fireEvent.click(k); expect(cancel).not.toHaveBeenCalled(); await sleep(GUARD_MS + 50); fireEvent.click(btn(w, 'Sí, cancelar la orden')); expect(cancel).toHaveBeenCalledWith({ kind: 'cancel', ref: 'GCT-9' });
});

test('una orden en duda no deja enviar de nuevo y se destraba desde su cuadro', async () => {
  book = paper({ pending: pending('unknown') }); idea(); await start(); const w = await region('Orden enviada'); expect(w.textContent).toContain('En duda, sin reenvío'); expect(screen.queryByRole('button', { name: /^Enviar/ })).toBeNull();
  fireEvent.click(btn(w, 'Destrabar')); const d = screen.getByRole('dialog', { name: 'Resolver' }); expect(within(d).getByRole('button', { name: 'Destrabar orden' })).toBeTruthy(); fireEvent.keyDown(document, { key: 'Escape' }); expect(screen.queryByRole('dialog', { name: 'Resolver' })).toBeNull();
});

test('parcial: se dice y manda a TWS, sin reenviar ni cancelar', async () => {
  book = paper({ pending: pending('partial') }); await start(); const w = await region('Orden enviada'); expect(w.textContent).toContain('Ejecutada en parte'); expect(w.textContent).toContain('TWS'); expect(within(w).queryByRole('button', { name: /Cancelar|Enviar/ })).toBeNull(); expect(screen.getByText('Apertura ejecutada en parte.')).toBeTruthy();
});

test('cerrar pide confirmación en la barra y un doble clic no cierra', async () => {
  const close = jest.spyOn(api.paperApi, 'close').mockImplementation(async () => { book = paper({ open: held, ticket: closeTicket }, { openState: info, ticketState: { ...open, closeResultUsd: -31 } }); return book; });
  book = paper({ open: held }, { openState: info }); await start(); const k = await ready(await region('Posición abierta'), 'Preparar cierre'); fireEvent.click(k, { detail: 1 }); fireEvent.click(k, { detail: 2 });
  const c = await region('Confirmar cierre'); expect(close).toHaveBeenCalledTimes(1); expect(c.textContent).toContain('Comprar para cerrar · resultado estimado −31 USD'); fireEvent.click(btn(c, 'Cerrar a 1,71')); expect(confirm).not.toHaveBeenCalled();
  await sleep(GUARD_MS + 50); fireEvent.click(btn(c, 'Cerrar a 1,71')); expect(confirm).toHaveBeenCalledWith('c1', { width: false, stale: false });
});

test('al ejecutarse dice «Vendida» y queda la posición; al cerrarse, «Cerrada» con el resultado', async () => {
  confirm.mockImplementation(async () => { book = paper({ open: held }, { openState: info }); return book; }); book = paper({ ticket }, { ticketState: open }); await start(); const c = await region('Confirmar orden'); await sleep(GUARD_MS + 50); fireEvent.click(btn(c, 'Enviar a 1,40'));
  expect((await region('Orden ejecutada')).textContent).toContain('✓ Vendida a 1,40'); const p = await screen.findByRole('region', { name: 'Posición abierta' }, { timeout: 6000 }); expect(p.textContent).toContain('Falta al objetivo');
  const done = { ...held, position: { ...held.position, status: 'CLOSED', exitAt: new Date().toISOString(), realizedPnl: -31 } };
  jest.spyOn(api.paperApi, 'close').mockImplementation(async () => { book = paper({ closed: [done] }); return book; }); fireEvent.click(btn(p, 'Preparar cierre')); expect((await region('Posición cerrada')).textContent).toContain('✓ Cerrada · −31 USD');
}, 20_000);

test('Detalle está plegado y se recuerda', async () => {
  book = paper({ open: held }, { openState: info }); const first = await start(); const p = await region('Posición abierta'); expect(within(p).queryByRole('table')).toBeNull(); fireEvent.click(btn(p, 'Detalle')); expect(await within(p).findByRole('table')).toBeTruthy(); first.unmount(); await start(); expect(within(await region('Posición abierta')).getByRole('table')).toBeTruthy();
});

test('con IBKR cortado la posición se ve, se avisa y no se puede cerrar', async () => {
  book = paper({ open: held }, { brokers: [{ id: 'ibkr-paper', name: 'IBKR Paper', ready: false, detail: '', lastReadyAt: null }], openState: { ...info, valuationStale: true, canClose: false, closeBlocked: 'IBKR no contesta.' } });
  await start(); expect(screen.getByText('IBKR Paper no está conectado y hay una posición abierta.')).toBeTruthy(); const p = await region('Posición abierta'); expect(btn(p, 'Preparar cierre').disabled).toBe(true); expect(within(p).getByText('IBKR no contesta.')).toBeTruthy(); expect(p.textContent).toContain('Resultado sin actualizar');
});

test('la barra de una idea no muestra los números de la posición, ni al revés', async () => {
  book = paper({ open: held }, { openState: info }); idea([['BUY', 'P', 710], ['SELL', 'P', 705]]); structure.mockResolvedValue(view({ structure: 'put_debit_spread', credit: -2.41, maxLoss: 241, maxGain: 259, costs: 2.64 })); await start();
  const b = await bar(); await waitFor(() => expect(b.textContent).toContain('−244')); expect(b.textContent).not.toContain('Falta al stop'); fireEvent.click(screen.getByRole('button', { name: /^●/ })); expect((await region('Posición abierta')).textContent).toContain('Falta al stop');
});

test('si la cuenta Paper es de otra persona no se ve nada suyo ni se puede enviar', async () => {
  const text = 'La cuenta la conectó otra persona.'; book = paper({ open: held }, { access: { mine: false, text }, readOnly: text }); idea(); await start(); expect(screen.getByText('La cuenta Paper conectada no es tuya: sólo lectura.')).toBeTruthy(); const b = await bar();
  await waitFor(() => expect(b.textContent).toContain('−365')); expect(btn(b, 'Revisar orden').disabled).toBe(true); expect(screen.queryByRole('region', { name: 'Posición abierta' })).toBeNull(); fireEvent.keyDown(document, { key: 'l' }); expect((await win('Libro')).textContent).toBe(`Libro${'IBKR Paper'}${text}`);
});

test('tocar el bid en la cadena suma la pata a la barra', async () => {
  await start(); fireEvent.keyDown(document, { key: 'c' }); const w = await win('Cadena'); fireEvent.click(await within(w).findByRole('button', { name: /^Vender put 710/ })); expect((await bar()).textContent).toContain('710');
});

test('tocar una jugada la pone en el gráfico y no prepara nada', async () => {
  const prepare = jest.spyOn(api.paperApi, 'prepare').mockImplementation(never), legs = LEGS.map(([side, type, strike]) => ({ side, type: type === 'P' ? 'PUT' : 'CALL', strike, quantity: 1, multiplier: 100, expiration: EXP }));
  (exploreApi.search as jest.Mock).mockResolvedValueOnce({ quality: 'completa', dataAt: new Date().toISOString(), summary: '', compareOn: null, cases: [], looked: 1, discards: [], missing: [], assumptions: [], wait: { reviewOn: '2027-01-08', reviewIf: 'Sale Empleo.' }, pass: { resultUsd: 0, text: 'Quedarse en efectivo.' }, proposal: null, trace: { id: 't' }, alternatives: [{ id: '1', structure: 'iron_condor', stands: [], contracts: 1, legs, cashUsd: 140, maxGainUsd: 135, breakevens: [], roundTripUsd: 25, risk: { maxLossUsd: 365, maxLossMissing: null }, size: { operable: 1, operableWhy: [] }, cases: [{ id: 'igual', netUsd: 40 }], events: { passed: [], crossed: [], afterExit: [], missing: [] }, variants: [] }] });
  const ask = jest.fn();
  render(<Trade subscribeSymbol={none} unsubscribeSymbol={none} onAskChat={ask}/>);
  await screen.findByText('738,00');
  fireEvent.keyDown(document, { key: 'j' });
  const w = await win('Jugadas');
  fireEvent.click(await within(w).findByRole('button', { name: /Detalle de Iron condor/ }));
  expect(ask).not.toHaveBeenCalled();
  fireEvent.click(within(w).getByText('Consultar a GaleCore-AI'));
  expect(ask).toHaveBeenCalledTimes(1);
  expect(ask.mock.calls[0][1]).toContain('pérdida máxima al vencer 365');
  expect(ask.mock.calls[0][1]).not.toMatch(/Sale Empleo|Quedarse en efectivo/);
  expect(within(w).queryByText(/Revisar el 8 ene/)).toBeNull();
  expect(screen.queryByRole('region', { name: 'Idea al frente' })).toBeNull();
  fireEvent.click(await within(w).findByRole('button', { name: /^Iron condor/ })); expect((await bar()).textContent).toContain('Iron condor'); expect(prepare).not.toHaveBeenCalled();
});

test('un set up propio cambia el plazo y vuelve al recargar', async () => {
  const first = await start(); fireEvent.click(screen.getByRole('button', { name: /SPY 30–45 días/ })); const d = screen.getByRole('dialog', { name: 'Set ups' }); fireEvent.change(within(d).getByLabelText('Desde'), { target: { value: '7' } }); fireEvent.change(within(d).getByLabelText('Hasta'), { target: { value: '14' } }); fireEvent.click(within(d).getByRole('button', { name: 'Usar' }));
  fireEvent.change(within(d).getByLabelText('Nombre'), { target: { value: 'Corto' } }); fireEvent.click(within(d).getByRole('button', { name: 'Guardar como' })); expect(screen.getByRole('button', { name: 'Corto' })).toBeTruthy(); first.unmount(); await start(); expect(screen.getByRole('button', { name: 'Corto' })).toBeTruthy();
});

const found = (more: object) => ({ quality: 'completa', dataAt: new Date().toISOString(), summary: 'Ninguna pasa.', compareOn: null, cases: [], looked: 10, discards: [], missing: [], assumptions: [], alternatives: [], proposal: null, trace: { id: 't' }, wait: { kind: 'esperar', text: 'x', reviewIf: 'Sale Empleo.', reviewOn: null }, pass: { kind: 'pasar', text: 'x', reviewIf: null, reviewOn: null }, ...more });
test('sin jugadas no se inventa ninguna, se dice qué faltó y no operar guarda qué se buscó', async () => {
  const save = jest.spyOn(deskApi, 'decide').mockImplementation(never); jest.spyOn(deskApi, 'get').mockResolvedValue({ capital: { positions: [], freeUsd: 1, mandate: { example: true } }, continuity: { state: 'libre', title: null, changes: [], detail: null, last: null }, theses: [] } as never);
  (exploreApi.search as jest.Mock).mockResolvedValueOnce(found({ quality: 'con_reservas', missing: ['Las puntas no son vigentes.'] })); await start(); fireEvent.keyDown(document, { key: 'j' }); const w = await win('Jugadas');
  expect(await within(w).findByText('Ninguna pasa.')).toBeTruthy(); expect(within(w).getByText(/sirve para estudiar, no para operar/)).toBeTruthy(); expect((within(w).getByText('Las puntas no son vigentes.').closest('details') as HTMLDetailsElement).open).toBe(true);
  fireEvent.click(await within(w).findByRole('button', { name: 'No operar' })); const d = await win('Anotar'); fireEvent.change(within(d).getByLabelText('Motivo'), { target: { value: 'No me convence' } }); fireEvent.click(within(d).getByRole('button', { name: 'Descartar idea' })); await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ kind: 'descartar', reason: 'No me convence', search: { id: 't' }, alternatives: [] })));
});

test('si la búsqueda falla se puede reintentar y el gráfico sigue', async () => {
  (exploreApi.search as jest.Mock).mockRejectedValueOnce({ response: { data: { error: 'La fuente no contestó.' } } }).mockResolvedValueOnce(found({})); await start(); fireEvent.keyDown(document, { key: 'j' }); const w = await win('Jugadas'); expect(await within(w).findByText(/La fuente no contestó/)).toBeTruthy();
  fireEvent.click(within(w).getByRole('button', { name: 'Reintentar' })); expect(await within(w).findByText('Ninguna pasa.')).toBeTruthy();
});

test('la posición oculta deja a la vista su aviso urgente, y desde el aviso vuelve', async () => {
  book = paper({ open: { ...held, exitDueSince: inDays(0) } }); const first = await start(); fireEvent.click(btn(await region('Posición abierta'), 'Ocultar'));
  expect(screen.queryByRole('region', { name: 'Posición abierta' })).toBeNull(); expect(screen.getByText(/Llegó la fecha de salida \(.*La posición sigue abierta/)).toBeTruthy(); first.unmount(); await start();
  await screen.findByText(/La posición sigue abierta/); expect(screen.queryByRole('region', { name: 'Posición abierta' })).toBeNull(); fireEvent.click(screen.getByRole('button', { name: 'Ver posición' })); expect(await region('Posición abierta')).toBeTruthy();
});

test('un cierre preparado se ve aunque la posición estuviera oculta, y Escape no descarta el que preparó el sistema', async () => {
  localStorage.setItem('galecore:trade:ocultas:', JSON.stringify(['p1'])); const discard = jest.spyOn(api.paperApi, 'discard').mockImplementation(never); book = paper({ open: held, ticket: { ...closeTicket, reason: 'STOP_LOSS' } }, { openState: info, ticketState: open }); await start();
  expect(await region('Confirmar cierre')).toBeTruthy(); fireEvent.keyDown(document, { key: 'Escape' }); expect(discard).not.toHaveBeenCalled();
});

test('con la cadena cargando se puede armar y enviar, y una pata con precio viejo lo dice', async () => {
  const live = rows.map(r => ({ ...r, streamer: `.${r.type}${r.strike}` })), subscribe = jest.fn(), release = jest.fn();
  jest.spyOn(api.liveSource, 'chain').mockImplementation(async e => ({ expiry: e, spot: 738, asOf: new Date().toISOString(), rows: live, notes: [], loading: true }) as never);
  idea(); const r = render(<Trade subscribeSymbol={subscribe} unsubscribeSymbol={release}/>); await screen.findByText('738,00'); const b = await bar(); await ready(b, 'Revisar orden');
  expect(subscribe.mock.calls.map(c => c[0])).toEqual(expect.arrayContaining(['.P710', '.P705', '.C765', '.C770']));
  const old = Date.now() - 600_000; act(() => { ['.P710', '.P705', '.C765', '.C770'].forEach((s, i) => useMarketStore.getState().updateQuote(s, { bidPrice: i % 2 ? 0.4 : 1.1, askPrice: i % 2 ? 0.5 : 1.2, bidTime: i ? Date.now() : old, askTime: 0 })); });
  await waitFor(() => expect(b.textContent).toMatch(/1,40 de las \d\d:\d\d/)); expect(btn(b, 'Revisar orden').disabled).toBe(false); r.unmount(); expect(release).toHaveBeenCalledWith('.P710');
});

test('un dibujo se borra solo y se deshace con Ctrl+Z', async () => {
  localStorage.setItem('galecore:trade:dibujos:', JSON.stringify([{ id: 'a', kind: 'nivel', a: { date: inDays(-3), price: 735 } }, { id: 'b', kind: 'nivel', a: { date: inDays(-3), price: 740 } }])); await start(); const saved = () => JSON.parse(localStorage.getItem('galecore:trade:dibujos:')!).map((d: { id: string }) => d.id);
  fireEvent.keyDown(document, { key: 'Delete' }); expect(saved()).toEqual(['a', 'b']); fireEvent.click(screen.getByRole('button', { name: 'Borrar todos los dibujos' })); expect(saved()).toEqual([]); fireEvent.keyDown(document, { key: 'z', ctrlKey: true }); expect(saved()).toEqual(['a', 'b']);
});
