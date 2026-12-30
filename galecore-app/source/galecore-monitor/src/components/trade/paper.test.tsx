import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CloseOk, Paper, PaperPosition } from '../../api/trade';
import { deskApi } from '../../api/desk';
import * as trade from '../../api/trade';
import { Trade } from '../../pages/Trade';
import { exitText, ruleDate, sinceText, stamp } from './format';
import { positionFocus } from './DeskPaper';
import { beyondMax, PaperPanel, SendTicket } from './PaperPanel';
import { GUARD_MS } from './TwoStep';
import { Recovery } from './PaperRecovery';

const fills = (px: number[], fee: number | null) => px.map((price, i) => ({ execId: `${i}`, occ: '', side: 'BUY', price, quantity: 1, commission: fee, currency: 'USD' }));
const legs = [['SELL', 'PUT', 705, 4.71, 4.93], ['BUY', 'PUT', 700, 4.12, 4.21], ['SELL', 'CALL', 763, 3.34, 3.36], ['BUY', 'CALL', 768, 2.31, 2.22]].map(([side, type, strike, entryPrice, exitPrice]) => ({ side, type, strike, expiration: '2027-02-05', entryPrice, exitPrice })) as PaperPosition['position']['legs'];
const quoted = legs.map(l => ({ side: l.side, type: l.type, strike: l.strike, bid: 1, ask: 1.1 }));
const condor = (final: boolean): PaperPosition => ({
  orderRef: 'GCT-1', marks: [], broker: 'ibkr-paper', thesis: { author: 'trader', structure: 'iron_condor', summary: 'x', for: [], against: [], invalidIf: 'y' },
  position: { status: 'CLOSED', entryCredit: 1.62, exitDebit: 1.86, realizedPnl: final ? -29.32 : -28.6, maxRisk: 338, entryAt: '2026-12-28T15:10:41Z', exitAt: '2026-12-28T15:23:46Z', exitReason: 'MANUAL', unrealizedPnl: null, lastSpreadValue: null, currentDte: 39, entryDte: 39, lastValuedAt: null, valuationProblems: null, positionId: 'a', legs, structure: 'iron_condor' },
  entry: { ref: 'a', sentAt: '', limitCredit: 1.61, quoted, fills: fills([4.71, 4.12, 3.34, 2.31], 0.77) }, exit: { ref: 'b', sentAt: '', limitCredit: -1.87, quoted, fills: fills([4.93, 4.21, 3.36, 2.22], final ? 0.77 : null) },
  costs: { entryUsd: 2.66, entryReal: true, exitUsd: 2.66, exitReal: final, totalUsd: final ? 5.32 : 5.2, final, awaiting: !final },
});
const paper = (book: Partial<Paper['book']>, more: Partial<Paper> = {}): Paper => ({ brokers: [{ id: 'ibkr-paper', name: 'IBKR Paper', ready: true, detail: '' }], events: [], realized: 0, phase: 'abierto', nextRun: null,
  limits: { maxLossUsd: 500, maxOpen: 1, entriesPerDay: 1, monthlyLossUsd: 1000, exitDte: 21, takeProfitPct: 50, stopLossPct: 100 }, book: { enabled: false, lastRunAt: null, open: null, pending: null, ticket: null, broker: 'ibkr-paper', closed: [], ...book }, ...more });
const none = () => undefined;
const panel = (p: Paper) => render(<PaperPanel paper={p} synced="" refresh={none} syncError="" repair={async () => false} spot={734} busy="" error="" onBroker={none} onConfirm={none} onDiscard={none} onClose={none} onLesson={none}/>);

test('el cierre muestra ejecutado por pata, bruto y comisión, y dice provisional hasta la de IBKR', () => {
  const { unmount } = panel(paper({ closed: [condor(false)] })); expect(screen.getByText(/−28,60 USD provisional/)).toBeTruthy(); expect(screen.getByText(/falta la de IBKR/)).toBeTruthy(); unmount();
  panel(paper({ closed: [condor(true)] })); expect(screen.queryByText(/provisional/)).toBeNull(); expect(screen.getByText(/−24,00 USD · comisión 5,32 USD/)).toBeTruthy(); ['4,71', '4,93', '2,31', '2,22'].forEach(x => expect(screen.getByText(x)).toBeTruthy());
});

test('Trade no ofrece evaluar ni abrir por su cuenta', () => {
  panel(paper({})); expect(screen.queryByText(/Evaluar ahora|Ciclo automático|Última evaluación|automática/)).toBeNull();
});

test('una orden recibida no se muestra como sin confirmar y dice el riesgo posible', () => {
  const allow = { can: true, why: null }, p = paper({ pending: { ref: 'GCT-1', kind: 'open', state: 'received', sentAt: '2026-12-28T15:10:20Z' } }, { possibleRiskUsd: 344.3, capabilities: { monitor: allow, cancel: allow, open: allow, close: allow, value: allow } });
  render(<Recovery paper={p} disabled={false} busy="" repair={async () => false} error=""/>); expect(screen.getByText(/recibida, esperando a IBKR/)).toBeTruthy(); expect(screen.getByText(/344 USD/)).toBeTruthy(); expect(screen.queryByText(/sin confirmar/)).toBeNull();
});

describe('confirmar una orden', () => {
  beforeEach(() => { jest.useFakeTimers(); }); afterEach(() => { jest.useRealTimers(); });
  const allow = { can: true, why: null }, send = { name: 'Enviar a IBKR Paper' }, wait = () => act(() => { jest.advanceTimersByTime(GUARD_MS); }), click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
  const at = (credit: number, needsWidthOk = false, needsStaleOk = false) => paper({ ticket: { id: 't1', kind: 'close', broker: 'ibkr-paper', reason: 'MANUAL', expiresAt: '2026-12-28T16:00:00Z', checks: [], thesis: { summary: 'x', invalidIf: 'y' }, structure: { structure: 'put_credit_spread', expiration: '2027-02-05', dte: 39, credit, legs: [] } } as unknown as Paper['book']['ticket'] },
    { capabilities: { monitor: allow, cancel: allow, open: allow, close: allow, value: allow }, ticketState: { canConfirm: true, blocked: null, expired: false, needsWidthOk, needsStaleOk, warning: needsWidthOk ? 'Cerrar a 5,20 paga más' : needsStaleOk ? 'La pata 700P tiene un precio de hace 4 minutos' : null } });
  const ticket = (p: Paper, onConfirm: (ok: CloseOk) => void) => <SendTicket paper={p} reason="" busy="" label={send.name} onConfirm={onConfirm} onDiscard={none}/>;

  test('un doble clic no envía, Escape cancela y después hace falta otro clic', () => {
    const sent = jest.fn(); render(ticket(at(-1.2), sent)); const first = screen.getByRole('button', send); fireEvent.click(first); fireEvent.click(first);
    const go = screen.getByRole('button', { name: 'Sí, enviar a 1,20' }) as HTMLButtonElement; expect(go.disabled).toBe(true); fireEvent.click(go); expect(sent).not.toHaveBeenCalled();
    wait(); fireEvent.keyDown(document, { key: 'Escape' }); expect(screen.queryByRole('button', { name: /^Sí, enviar/ })).toBeNull(); expect(sent).not.toHaveBeenCalled();
    click(send.name); click(/^Sí, enviar/); expect(sent).not.toHaveBeenCalled(); wait(); click(/^Sí, enviar/); expect(sent).toHaveBeenCalledTimes(1); expect(sent).toHaveBeenLastCalledWith({ width: false, stale: false });
  });
  test('si cambia el límite mientras se confirma, se vuelve a preguntar', () => {
    const sent = jest.fn(), { rerender } = render(ticket(at(-1.2), sent)); click(send.name); wait(); rerender(ticket(at(-1.35), sent));
    expect(screen.queryByRole('button', { name: /^Sí, enviar/ })).toBeNull(); click(send.name); wait(); click('Sí, enviar a 1,35'); expect(sent).toHaveBeenCalledTimes(1);
  });
  test('si aparece un precio viejo o un cierre más caro que el ancho, se vuelve a preguntar y viaja lo aceptado', () => {
    const sent = jest.fn(), { rerender } = render(ticket(at(-5.2), sent)); click(send.name); wait(); rerender(ticket(at(-5.2, false, true), sent)); expect(screen.queryByRole('button', { name: /igualmente/ })).toBeNull();
    click(send.name); expect(screen.getByText(/precio de hace 4 minutos/)).toBeTruthy(); wait(); click('Cerrar a 5,20 igualmente'); expect(sent).toHaveBeenLastCalledWith({ width: false, stale: true });
    rerender(ticket(at(-5.2, true), sent)); click(send.name); expect(screen.getByText(/paga más/)).toBeTruthy(); wait(); click('Cerrar a 5,20 igualmente'); expect(sent).toHaveBeenLastCalledWith({ width: true, stale: false });
  });
});

test('la salida muestra las dos fechas y cuál rige', () => {
  expect(ruleDate('2027-02-05', 21)).toBe('2027-01-15');
  expect(exitText({ chosen: '2027-01-08', ruleDate: '2027-01-15', byTrader: true })).toBe('Salida el 8 ene, tu fecha. Al abrir era el 15 ene, 21 días antes de vencer.');
  expect(exitText({ chosen: null, ruleDate: '2027-01-29', byTrader: false, kind: 'dias', ruleText: '7 días antes de vencer' })).toBe('Salida el 29 ene, 7 días antes de vencer.');
  expect(exitText({ chosen: '2027-01-26', ruleDate: '2027-01-26', byTrader: true, kind: 'fecha', ruleText: 'la fecha que elegiste' })).toBe('Salida el 26 ene, tu fecha.');
  expect(exitText({ chosen: '2027-01-20', ruleDate: '2027-01-15', byTrader: false })).toMatch(/Salida el 15 ene.*20 ene, es posterior y no rige/);
});

test('si cerrar pierde más que el máximo al vencer, se dice cuánto y por qué', () => {
  expect(beyondMax(-366.26, 343.2)).toBe('Cerrar ahora pierde 23,06 USD más que el máximo al vencer, por horquilla y comisiones.');
  expect([beyondMax(-343.2, 343.2), beyondMax(50, 343.2), beyondMax(null, 343.2)]).toEqual(['', '', '']);
});

test('una posición sin valuar hoy dice de qué día es el precio y muestra un solo resultado', () => {
  const open = condor(false), x = { ...open.position, status: 'OPEN', unrealizedPnl: -10, lastSpreadValue: 1.72, lastValuedAt: '2025-12-30T15:30:05Z' }, hold = { closeNowNetUsd: 33, nextDecision: null, nextMovePct: null, nextGainUsd: null, nextLossUsd: null, maxGain: { fromNowUsd: 982 }, maxLoss: { fromNowUsd: -521 }, crossed: [], reads: '', missing: [] };
  const show = (stale: boolean) => { const f = positionFocus({ ...open, position: x, quotedAt: '2025-12-30T15:30:01Z' } as never, paper({}, { openState: { riskUsd: 488, priceSource: 'Precios', valuationStale: stale, canClose: false, closeBlocked: 'El mercado está cerrado.' } } as never), 740, '', '', none); return render(<>{f.body(null, null, { data: { cases: [{ hold }] }, error: '', busy: false, retry: none } as never)}</>); };
  const { unmount } = show(true); expect(screen.getByText('P&L sin actualizar')).toBeTruthy(); expect(screen.getByText('Último débito para cerrar')).toBeTruthy(); expect(screen.getByText(/30 dic, 12:30 ARG/)).toBeTruthy(); expect(screen.queryByText('+33')).toBeNull(); expect(screen.getAllByText('−10 USD')).toHaveLength(1); unmount();
  show(false); expect(screen.getByText('Débito para cerrar')).toBeTruthy(); expect(stamp(new Date().toISOString())).toMatch(/^\d\d:\d\d ARG$/);
});

test('una ejecución tardía se avisa en la posición hasta reconocerla, y sin fechas de datos lo dice', () => {
  const open = condor(false), seen = jest.fn(), x = { ...open.position, status: 'OPEN', unrealizedPnl: -10, lastSpreadValue: 1.72, lastValuedAt: '2026-12-30T15:30:05Z' };
  const show = (ackAt: string | null) => { const f = positionFocus({ ...open, position: x, late: { seenAt: '2026-12-28T15:10:45Z', cancelled: true, ackAt } } as never, paper({}), 740, '', '', none, { datesMissing: 'No se pudieron leer las fechas de la Fed.', onLateSeen: seen }); return render(<>{f.body(null, null, { data: null, error: '', busy: false, retry: none } as never)}</>); };
  const { unmount } = show(null); expect(screen.getByText(/a las 12:10 ARG, después de darla por cancelada/)).toBeTruthy(); expect(screen.getByText(/fechas de la Fed/)).toBeTruthy(); fireEvent.click(screen.getByText('Entendido')); expect(seen).toHaveBeenCalledTimes(1); unmount();
  show('2026-12-28T15:12:00Z'); expect(screen.queryByText(/darla por cancelada/)).toBeNull();
});

test('un corte dice desde cuándo, o que no se sabe', () => {
  expect(sinceText({ lastReadyAt: null })).toMatch(/No se sabe desde cuándo/); expect(sinceText({ lastReadyAt: new Date().toISOString() })).toMatch(/desde las \d\d:\d\d ARG/); expect(sinceText({ lastReadyAt: '2026-01-05T15:30:00Z' })).toBe('Sin noticias desde el 5 ene, 12:30 ARG.');
});

test('el capital se lee aunque falle el mercado', async () => {
  jest.spyOn(trade, 'fetchTradeState').mockRejectedValue(new Error('sin velas')); jest.spyOn(trade.paperApi, 'get').mockResolvedValue(paper({}));
  const read = jest.spyOn(deskApi, 'get').mockRejectedValue(new Error('x'));
  render(<Trade subscribeSymbol={none} unsubscribeSymbol={none}/>);
  await waitFor(() => expect(read).toHaveBeenCalled()); expect(await screen.findByText('El capital no se actualizó.')).toBeTruthy(); expect(screen.getAllByText('No se pudo leer el mercado.').length).toBeGreaterThan(0);
});
