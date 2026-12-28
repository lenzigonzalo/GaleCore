import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TradeState, StructureView } from '../../api/trade';
import type { Impact, PesosResult } from '../../api/desk';
import { pesosQuestion, readDraft } from '../argentina/Pesos';
import { asOf, crossing } from './DeskChart';
import { parseAmount } from './DeskCapital';
import { DecideForm, DraftForm } from './DeskDecide';
import { impactText } from './DeskImpact';
import { layerOptions, operationMarks, waitMarks } from './layers';

const event = (name: string, days: number) => ({ name, kind: 'macro', date: '2027-01-13', time: '08:30', days, source: 'BLS' });
// Prueba F: hoy 28/12/2026, vencimiento 05/02/2027 (39 días), CPI el 13/01 (16 días).
const state = { events: [event('Empleo', 11), event('Inflación (CPI)', 16)], move: null } as unknown as TradeState;

test('F · mover la salida del 12 al 13 de enero suma el CPI y no toca el vencimiento', () => {
  expect(crossing(state, 39, 15).map(e => [e.text, e.inside])).toEqual([['NFP', true], ['CPI', false]]);
  expect(crossing(state, 39, 16).map(e => [e.text, e.inside])).toEqual([['NFP', true], ['CPI', true]]);
});

test('los importes se leen como se escriben acá y lo dudoso no es un número', () => {
  expect(['2.000.000', '1.234,5', '1234.5', '', '-500'].map(parseAmount)).toEqual([2000000, 1234.5, 1234.5, null, -500]);
  ['12a', '1.2.3', '1,2,3', '--5'].forEach(t => expect(parseAmount(t)).toBeNaN());
});

test('una capa sin datos lo explica en el selector y en Práctica no aparecen las de hoy', () => {
  const base = { layers: null, error: '', chain: null, state, operations: [], waits: [] };
  expect(layerOptions({ ...base, practice: false, error: 'x' }).find(o => o.id === 'hy')!.missing).toBe('no se pudo leer');
  expect(layerOptions({ ...base, practice: false, waits: null }).find(o => o.id === 'esperas')!.missing).toBe('no se pudo leer');
  expect(layerOptions({ ...base, practice: true }).map(o => o.id)).toEqual(['niveles', 'recorridos']);
  expect(operationMarks(null)).toEqual([]);
  expect(waitMarks([{ kind: 'esperar', session: null, reason: 'x' }, { kind: 'esperar', session: '2026-12-24', reason: 'x' }] as never)).toHaveLength(1);
});

const view = { structure: 'put_credit_spread', expiration: '2027-02-05', dte: 39, credit: 1, legs: [{ side: 'SELL', type: 'PUT', strike: 720 }, { side: 'BUY', type: 'PUT', strike: 715 }], breakevens: [719] } as unknown as StructureView;
test('el resumen no lleva saldos ni cuenta', () => {
  const side = { cashUsd: 98765, equityUsd: 98765, optionsUsd: -100, quantity: 1 };
  const text = impactText(view, { keep: side, structure: side, control: { ...side, quantity: 7 }, addedRiskUsd: 400, addedRiskPct: 4, addedDelta: 7, breakevens: [719], spot: 750, exitDays: 18, scenarioProblem: null, scenarios: [{ label: 'SPY −5 %', structure: -300, control: -262, keep: 0 }], size: { unverified: ['Margen del combo: lo define el bróker al recibir la orden.'] } } as unknown as Impact);
  expect(text).not.toMatch(/ % del/); expect(text).toContain('7 acciones'); expect(text).toContain('Margen'); expect(text).not.toMatch(/98\.?765/);
});

test('esperar pide motivo y cuándo volver', async () => {
  const save = jest.fn().mockResolvedValue({}), back = jest.fn();
  render(<DecideForm kind="esperar" onSave={save} back={back}/>);
  const button = screen.getByRole('button', { name: 'Guardar espera' }) as HTMLButtonElement;
  fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'Sin ruptura' } }); expect(button.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Lo reviso si'), { target: { value: 'cierra sobre 760' } }); fireEvent.click(button);
  await waitFor(() => expect(back).toHaveBeenCalled()); expect(save).toHaveBeenCalledWith('esperar', { reason: 'Sin ruptura', reviewIf: 'cierra sobre 760', reviewOn: undefined });
});

test('el borrador se guarda con el mercado cerrado y no prepara la orden solo', async () => {
  const save = jest.fn().mockResolvedValue({}), prepare = jest.fn();
  render(<DraftForm view={view} exitOn="2027-01-15" goal="Cerrar a 0,50" invalid="SPY cierra bajo 719" blocked="Mercado cerrado." pending={false} onSave={save} onPrepare={prepare} back={() => undefined}/>);
  fireEvent.change(screen.getByLabelText('Tesis'), { target: { value: 'Idea' } }); fireEvent.change(screen.getByLabelText('Responsable'), { target: { value: 'Yo' } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar borrador' }));
  const order = await screen.findByRole('button', { name: 'Preparar orden' }) as HTMLButtonElement;
  expect(save.mock.calls[0][1].plan.exitOn).toBe('2027-01-15'); expect(order.disabled).toBe(true); expect(prepare).not.toHaveBeenCalled(); expect(screen.getByText('Mercado cerrado.')).toBeTruthy();
});

test('los pesos piden lo que falta y la pregunta al chat no habla de Trade', () => {
  const d = { available: '2.000.000', asOf: '2026-12-28', monthly: '', extra: '', next: '2027-01-31', need: '', reserve: '300.000', why: '', goal: 'pesos' as const, spend: [{ name: 'Alquiler', amount: '700.000', date: '' }, { name: '', amount: '', date: '' }], pending: [], key: 'k' };
  const input = readDraft(d); if (typeof input === 'string') throw new Error(input);
  expect(input.commitments).toEqual([{ name: 'Alquiler', ars: 700000, date: null }]); expect(readDraft({ ...d, available: '' })).toMatch(/Falta/); expect(readDraft({ ...d, spend: [{ name: 'Luz', amount: '', date: '' }] })).toMatch(/importe/);
  const text = pesosQuestion(input, { availableArs: 2000000, committedArs: 700000, reserveArs: 300000, surplusArs: 1000000, shortfallArs: 0 } as PesosResult);
  expect(text).toContain('$ 1.000.000'); expect(text).not.toMatch(/SPY|Paper|opciones/i);
});

test('en vivo se puede cambiar la salida sin que caiga la pantalla y el vencimiento no se mueve', async () => {
  const { Desk } = require('./Desk') as typeof import('./Desk'), day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10), label = day(39);
  const live = { mode: 'live', spot: 750, prices: [{ t: day(-2), o: 1, h: 2, l: 1, c: 750, v: 1 }], averages: {}, levels: [], events: [], term: [{ label, dte: 39, impliedPct: 3, atmStrike: 750 }], move: null, generatedAt: 'x', volatility: {}, metrics: [], situations: [] } as unknown as TradeState;
  const source = { chain: () => new Promise(() => undefined), compare: () => new Promise(() => undefined), exit: () => new Promise(() => undefined) } as never;
  const limits = { maxLossUsd: 500, exitDte: 21, takeProfitPct: 50, stopLossPct: 100, debitStopPct: 50 } as never;
  window.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} } as never;
  render(<Desk state={live} source={source} limits={limits} blocked="" review={() => null} price={750}
    desk={{ layers: { layers: [], pastEvents: [], missing: [], sessions: [1, 2, 15, 16, 18, 39] } as never, layersError: '', operations: [], waits: [], resume: null, canDecide: true, decide: async () => undefined }}/>);
  const exit = screen.getByLabelText('Salida') as HTMLSelectElement; expect(exit.selectedOptions[0].textContent).toContain('18 d');
  fireEvent.change(exit, { target: { value: exit.options[2].value } });
  expect((screen.getByLabelText('Salida') as HTMLSelectElement).selectedOptions[0].textContent).toContain('15 d'); expect((screen.getByLabelText('Vencimiento') as HTMLSelectElement).value).toBe(label);
});

test('ver una rueda pasada no deja nada posterior', () => {
  const state = { prices: ['01', '02', '03'].map((d, i) => ({ t: '2026-12-' + d, o: 1, h: 1, l: 1, c: 100 + i, v: 1 })), averages: { 50: [1, 2, 3] }, events: [{ name: 'CPI', date: '2026-12-10', days: 3 }], move: {}, partial: true };
  const series = { id: 'vix', points: [{ t: '2026-12-01', v: 10 }, { t: '2026-12-03', v: 30 }], last: 30, lastDate: '2026-12-03', percentile: 99 };
  const p = asOf({ state, series, price: 102, past: [{ date: '2026-12-03' }], marks: [{ date: '2026-12-01' }, { date: '2026-12-03' }], legs: [{}], structure: {}, chain: {}, horizon: {} } as any, 1);
  expect(p.state.prices).toHaveLength(2); expect(p.price).toBe(101); expect(p.state.averages['50']).toEqual([1, 2]);
  expect(p.series).toMatchObject({ last: 10, lastDate: '2026-12-01', percentile: null }); expect(JSON.stringify(p)).not.toContain('2026-12-03'); expect(JSON.stringify(p)).not.toContain('2026-12-10');
  expect(asOf({ state, series: { ...series, id: 'hy' }, price: 1, past: [], marks: [], legs: [] } as any, 0).series).toBeNull();
  expect([p.chain, p.structure, p.horizon]).toEqual([null, null, null]); expect(p.legs).toEqual([]);
});

test('con una idea en curso se elige seguirla o empezar otra; sin ninguna no se pregunta', async () => {
  const save = jest.fn().mockResolvedValue({}), alive = { id: 'd1', thesisId: 't1', session: '2026-12-24', reason: 'Prima alta' } as never;
  const { unmount } = render(<DecideForm kind="esperar" alive={alive} onSave={save} back={() => undefined}/>);
  fireEvent.click(screen.getByRole('radio', { name: 'Es otra idea' })); fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'x' } }); fireEvent.change(screen.getByLabelText('Lo reviso si'), { target: { value: 'y' } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar espera' })); await waitFor(() => expect(save.mock.calls[0][1].newThesis).toBe(true)); unmount();
  render(<DecideForm kind="esperar" onSave={save} back={() => undefined}/>); expect(screen.queryByRole('radiogroup', { name: 'Idea' })).toBeNull();
});

test('la vela viaja al chat con su identificador', () => {
  const { candleRefOf } = require('./layers') as typeof import('./layers');
  expect(candleRefOf({ t: '2026-12-22', c: 750 }, 1.2)).toMatchObject({ id: 'rueda:SPY:2026-12-22', label: 'SPY · 22 dic 2026' });
});
