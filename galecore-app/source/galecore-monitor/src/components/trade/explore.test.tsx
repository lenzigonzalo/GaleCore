import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { StructureView } from '../../api/trade';
import { exploreApi } from '../../api/explore';
import { ClosingReview } from './ClosingReview';
import { DraftForm, floorText, readFloor } from './DeskDecide';
import { AtExit, deadStop, lossText, NoExit, RoundTrip, stopRule, Together } from './DeskMeasures';
import { CapitalPage } from './DeskCapital';
import { HoldNow, PathsView } from './DeskPaths';

jest.mock('../../api/explore', () => ({ exploreApi: { radar: jest.fn(), reading: jest.fn(), search: jest.fn(), scenarios: jest.fn(), stress: jest.fn(), closing: jest.fn() } }));
const api = exploreApi as jest.Mocked<typeof exploreApi>, never = () => new Promise<never>(() => undefined);
const EXP = '2027-01-29', leg = (side: string, type: string, strike: number) => ({ side, type, strike, quantity: 1, multiplier: 100, expiration: EXP });
const LEGS = [leg('SELL', 'PUT', 726), leg('BUY', 'PUT', 713), leg('SELL', 'CALL', 741), leg('BUY', 'CALL', 754)];
const view = (legs: { side: string; type: string; strike: number }[], credit = 8.43) => ({ structure: 'iron_condor', expiration: EXP, dte: 32, legs: legs.map(l => ({ ...l, bid: 1, ask: 1.1, delta: .1 })), credit, midCredit: credit + .1, maxLoss: 457, maxGain: 843, costs: 5.2, breakevens: [], greeks: null, payoff: [{ price: 700, atExpiry: -457, today: 0 }, { price: 735, atExpiry: 843, today: 0 }], problem: null }) as unknown as StructureView;
const limits = { maxLossUsd: 500, exitDte: 21, takeProfitPct: 50, stopLossPct: 100, debitStopPct: 50 } as never;

beforeEach(() => { sessionStorage.clear(); localStorage.clear(); api.stress.mockImplementation(never); });

test('el mínimo se guarda con la idea y cruzarlo pide decidir de nuevo', async () => {
  expect(readFloor(floorText(1.5))).toBe(1.5); expect(readFloor(floorText(-2.25))).toBe(-2.25); expect(readFloor('Sale Empleo')).toBeNull();
  const save = jest.fn().mockResolvedValue({}), prepare = jest.fn();
  render(<DraftForm view={view(LEGS, 1.42)} exitOn="2027-01-08" goal="g" invalid="i" blocked="" pending={false} onSave={save} onPrepare={prepare} back={() => undefined} priceAt={never}/>);
  fireEvent.change(screen.getByLabelText('Tesis'), { target: { value: 'x' } }); fireEvent.change(screen.getByLabelText('Responsable'), { target: { value: 'y' } }); fireEvent.change(screen.getByLabelText('Por menos de'), { target: { value: '1,50' } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar borrador' })); const order = await screen.findByRole('button', { name: 'Preparar orden' }) as HTMLButtonElement;
  expect(save.mock.calls[0][1].reviewIf).toBe('No entro por menos de 1,50'); expect(order.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Límite, cobrar'), { target: { value: '1,55' } }); expect(order.disabled).toBe(false); fireEvent.click(order); expect(prepare).toHaveBeenCalledWith('x', 'i', 1.55, { exitOn: '2027-01-08' });
});

test('un stop más lejos que la pérdida máxima se reconoce', () => { expect(deadStop(-848, 462)).toBe(true); expect(deadStop(-164, -346)).toBe(false); expect(deadStop(null, 346)).toBe(false); });

test('cerrar o seguir: 35 por sumar y 465 por devolver, sin repetir lo que deja cerrar', () => {
  const bound = (fromNowUsd: number) => ({ limit: 'numero', totalUsd: 0, fromNowUsd, note: null });
  render(<HoldNow busy={false} error="" retry={() => undefined} hold={{ closeNowNetUsd: 85, nextDecision: null, nextMovePct: null, nextGainUsd: null, nextLossUsd: null, maxGain: bound(35), maxLoss: bound(-465), crossed: [], reads: '', missing: [] }}/>);
  ['+35', '−465'].forEach(t => expect(screen.getByText(t)).toBeTruthy()); expect(screen.queryByText('+85')).toBeNull(); expect(screen.getByText(/No cruza ningún dato/)).toBeTruthy();
});

test('al cerrar, el proceso va aparte del resultado y lo no explicado se ve', async () => {
  api.closing.mockResolvedValue({ plan: [{ id: 'fecha', name: 'Fecha de salida', planned: 'a más tardar 2027-01-15', actual: '2026-12-29', state: 'cumple' }], process: 'cumplido', result: 'perdida', netUsd: -13.28, reads: 'x', attribution: { netUsd: -13.28, grossUsd: -8, feesUsd: 5.28, parts: [{ id: 'direccion', name: 'Dirección', usd: 25.5, lowUsd: null, highUsd: null, reads: '' }], residualUsd: 1.5, unattributedUsd: null, cannotConclude: [] }, missing: [] });
  render(<ClosingReview id="p" net={-13.28}/>); expect(await screen.findByText('Se siguió el plan')).toBeTruthy(); expect(screen.getByText(/Perdió/)).toBeTruthy(); expect(screen.getByText('Sin explicar').closest('tr')!.textContent).toContain('+1,50'); expect(screen.getByText('a más tardar 15 ene 2027')).toBeTruthy();
});

test('una segunda posición igual se ve como la misma apuesta', async () => {
  api.stress.mockResolvedValue({ included: [{ id: 'p', new: false }, { id: 'orden', new: true }], rows: [{ shockId: 'las_dos_10', openUsd: -430, totalUsd: -861, parts: [] }], shocks: [], totalMaxLossUsd: -924, repeated: [{ kind: 'vencimiento', what: EXP, positions: ['p', 'orden'] }, { kind: 'evento', what: 'Empleo (2027-01-08)', positions: ['p', 'orden'] }] } as never);
  render(<Together legs={LEGS}/>); expect((await screen.findByRole('status')).textContent).toBe('Es repetir la apuesta: las dos comparten el vencimiento del 29 ene y Empleo (8 ene).'); expect(screen.getByText('−924')).toBeTruthy(); expect(screen.getByText('−861')).toBeTruthy();
});

test('lo que la API no sabe se dice con su motivo, nunca como cero', async () => {
  const reads = 'No se puede sumar todo: no se sabe si hay una posición Paper abierta.';
  api.stress.mockResolvedValue({ included: [{ id: 'orden', new: true, maxLoss: null }], rows: [{ shockId: 'las_dos_10', openUsd: null, newUsd: null, totalUsd: null, parts: [{ positionId: 'orden', netUsd: null }] }], shocks: [], totalMaxLossUsd: null, repeated: [], reads, missing: [] } as never);
  const a = render(<Together legs={LEGS}/>); expect((await screen.findByRole('status')).textContent).toBe('Sin sumar con lo abierto: ' + reads); a.unmount();
  render(<NoExit legs={LEGS} id="t" stopNet={-150}/>); expect((await screen.findByRole('status')).textContent).toBe('Sin medir la pérdida sin salida: ' + reads); expect(screen.queryByText('0')).toBeNull();
});

test('sin tope se lee, no se deja en blanco', () => {
  expect(lossText({ maxLossUsd: null, maxLossMissing: 'vende un call sin una compra que venza igual o después: puede perder sin tope' })).toBe('Sin tope');
  expect(lossText({ maxLossUsd: null, maxLossMissing: 'hay dos vencimientos: el contrato no fija la pérdida' })).toBe('—'); expect(lossText({ maxLossUsd: 462, maxLossMissing: null })).toBe('−462');
});

test('los escenarios dicen por qué Paper no dejaría enviarla', () => {
  render(<PathsView p={{ data: { quality: 'ok', at: null, spot: 738, cases: [{ id: 'idea', name: 'x', legs: [], operable: false, operableWhy: ['Pérdida máxima: 1.392 USD, límite 500.'], closeNowNetUsd: null, events: {} as never, dates: { planned: null }, target: null, stop: null, hold: null, missing: [] }], stories: [], assumptions: [], missing: [] }, error: '', busy: false, retry: () => undefined } as never} picked="" onPick={() => undefined} empty="Nada."/>);
  expect(screen.getByText('Paper no la dejaría enviar. Pérdida máxima: 1.392 USD, límite 500.')).toBeTruthy();
});

// Los números de la revisión del owner: 1,45 al natural, 1,58 en el medio y 5,24 de comisiones.
const cost = { state: 'vigente', limitCredit: 1.45, naturalCredit: 1.45, executableNow: true, closeNow: 1.71, totalUsd: 31.24, reason: null, warnings: [] } as never;
test('lo que cuesta entrar y salir se dice con los importes de la API', () => {
  const { container, rerender } = render(<RoundTrip cost={cost} target={67.26}/>); expect(container.textContent).toBe('Si abrís a 1,45 y cerrás ahora a 1,71, −31,24 USD netos. El objetivo es +67.');
  rerender(<RoundTrip cost={{ ...(cost as object), limitCredit: 1.5, executableNow: false, totalUsd: 26.24 } as never}/>); expect(container.textContent).toContain('−26,24 USD netos'); expect(container.textContent).toContain('A 1,50 puede quedar sin ejecutar: ahora se cobra 1,45.');
  rerender(<RoundTrip cost={{ totalUsd: null, reason: 'El mercado está cerrado.' } as never}/>); expect(container.textContent).toBe('Sin medir lo que cuesta entrar y salir: El mercado está cerrado.');
});

test('la regla del stop se escribe con sus dos precios', () => {
  expect(stopRule(1.45, limits, 2.9)).toBe('perder una vez el crédito: de 1,45 a 2,90'); expect(stopRule(-3.2, limits, -1.6)).toBe('perder el 50 % de lo pagado: de 3,20 a 1,60'); expect(stopRule(1.45, limits, null)).toBe('');
});

test('al cerrar se compara lo previsto con lo final, con la secuencia y lo que falta', async () => {
  api.closing.mockResolvedValue({ plan: [], process: 'cumplido', result: 'perdida', netUsd: -203.28, reads: 'x', attribution: null, missing: [], gap: { rule: 'Stop', expectedUsd: -150, finalUsd: -203.28, differenceUsd: -53.28, missing: null }, sequence: [{ at: '2026-12-28T18:00:00Z', name: 'GaleCore vio la regla cumplida', netUsd: -161 }, { at: '2026-12-28T18:04:00Z', name: 'Ejecutada', netUsd: -203.28 }], sequenceMissing: ['Lo que pasó entre lecturas: no se guarda.'] } as never);
  const { container } = render(<ClosingReview id="p" net={-203.28}/>); expect((await screen.findByRole('region', { name: 'Previsto contra final' })).textContent).toContain('−53,28'); expect(container.textContent).toContain('no es toda deslizamiento'); expect(container.textContent).toContain('no se guarda'); expect(screen.getByText('Ejecutada').closest('tr')!.textContent).toContain('−203,28');
});

test('el capital libre se lee como una suma y dice si entra otra', () => {
  const mandate = { capitalUsd: 10_000, example: true, reserveUsd: 0, reserveReason: null, moves: [], version: 0, riskPerTradeUsd: null, openRiskUsd: null };
  const capital = { mandate, contributedUsd: 0, realizedUsd: 0, openPnlUsd: -31.24, equityUsd: 9968.76, freeUsd: 9642.38, freeParts: [{ name: 'Capital del mandato', usd: 10_000 }, { name: 'Crédito cobrado al abrir', usd: 145 }, { name: 'Comisión de entrada', usd: -2.62 }, { name: 'Ancho reservado para cerrar', usd: -500 }], base: {}, positions: [{ positionId: 'a', structure: 'iron_condor', strikes: '', expiration: EXP, entryCredit: 1.45 }], problems: [], broker: null };
  render(<CapitalPage info={{ capital, brokenRecords: 0, allocation: null } as never} limits={{ maxLossUsd: 500, monthlyLossUsd: 1000, maxOpen: 1 }} onChange={() => undefined}/>);
  expect(screen.getByText('Ancho reservado para cerrar').closest('tr')!.textContent).toContain('−500'); expect(screen.getByText('Libre para usar').closest('tr')!.textContent).toContain('9.642,38'); expect(screen.getByText('¿Entra otra posición?').closest('tr')!.textContent).toBe('¿Entra otra posición?NoHay 1 abierta y el máximo es 1, aunque quede dinero libre');
});

test('en el borrador, otro límite se mide en la API y rehace costo, pérdida máxima y objetivo', async () => {
  const v = { ...view(LEGS, 1.45), costs: 5.24, maxLoss: 355, cost } as StructureView, target = (c: number) => ({ tp: c / 2, tpNet: c * 50 - 5.24 });
  const priceAt = jest.fn(async (c: number) => { if (c > 2) throw Object.assign(new Error(), { response: { status: 409, data: { error: 'El límite está lejos del mercado.' } } }); return { ...v, credit: c, maxLoss: 345, cost: { ...(cost as object), limitCredit: c, totalUsd: 21.24 } } as StructureView; });
  const { container } = render(<DraftForm view={v} exitOn="2027-01-08" goal="Cerrar a 0,73 (+67 USD netos)" invalid="x" blocked="" pending={false} onSave={async () => undefined} onPrepare={() => undefined} back={() => undefined} targetAt={target} priceAt={priceAt}/>);
  expect(container.textContent).toContain('−31,24 USD netos'); expect(priceAt).not.toHaveBeenCalled(); const limit = screen.getByLabelText('Límite, cobrar'), goal = () => (screen.getByLabelText('Objetivo') as HTMLInputElement).value;
  fireEvent.change(limit, { target: { value: '1,55' } }); expect(container.textContent).not.toContain('−31,24'); await waitFor(() => expect(container.textContent).toContain('−21,24 USD netos')); expect(priceAt).toHaveBeenCalledWith(1.55); expect(container.textContent).toContain('la pérdida máxima es −350 USD'); expect(goal()).toBe('Cerrar a 0,78 (+72 USD netos)');
  fireEvent.change(limit, { target: { value: '9' } }); expect(await screen.findByText('El límite está lejos del mercado.')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Objetivo'), { target: { value: 'El mío' } }); fireEvent.change(limit, { target: { value: '1,50' } }); expect(goal()).toBe('El mío');
});

test('el resultado a la salida muestra lo que da la API por movimiento y volatilidad', () => {
  const out = { exitDays: 18, dte: 39, spot: 738, moves: [-6, -3, 0, 3, 6], volShifts: [-3, 0, 3], atExit: [[0, 0, 0, 0, 0], [-300, -120, 35, -110, -290], [-310, -150, 12, -140, -300]], atExpiry: [-355, 0, 140, 0, -355], curve: [], exitSpreadUsd: 26, problem: null };
  const at = render(<AtExit outcome={out} error="" when="si salís el 15 ene"/>).container; expect(Array.from(at.querySelectorAll('.dk-fig')).map(f => f.textContent)).toEqual(['SPY −3 %−120', 'SPY igual+35', 'SPY +3 %−110', 'Igual, vol. +3+12']);
});

test('la revisión no muestra otro neto que el del libro', async () => {
  const review = (netUsd: number) => ({ plan: [], process: 'cumplido', result: 'perdida', netUsd, reads: `Perdió ${netUsd}`, attribution: { netUsd, grossUsd: 0, feesUsd: 0, parts: [{ id: 'd', name: 'Dirección', usd: netUsd, lowUsd: null, highUsd: null, reads: '' }], residualUsd: 0, unattributedUsd: null, cannotConclude: [] }, missing: [] });
  api.closing.mockResolvedValue(review(-31.28) as never); const { container, rerender } = render(<ClosingReview id="p" net={-31.24} provisional/>); expect(await screen.findByText(/El neto es provisional/)).toBeTruthy(); expect(container.textContent).not.toContain('31,2');
  rerender(<ClosingReview id="p" net={-31.28}/>); await waitFor(() => expect(container.textContent).toContain('−31,28')); expect(container.textContent).not.toContain('provisional');
});
