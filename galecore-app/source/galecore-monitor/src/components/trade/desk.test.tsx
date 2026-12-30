import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TradeState, StructureView } from '../../api/trade';
import type { Impact, PesosResult } from '../../api/desk';
import { pesosQuestion, readDraft } from '../argentina/Pesos';
import { crossing } from './DeskChart';
import { parseAmount } from './DeskCapital';
import { LegsTable } from './Desk';
import { DecideForm, DraftForm } from './DeskDecide';
import { impactText } from './DeskImpact';
import { layerOptions, operationMarks, waitMarks } from './layers';

jest.mock('../../api/explore', () => ({ exploreApi: { radar: () => new Promise(() => undefined), reading: () => new Promise(() => undefined), search: () => new Promise(() => undefined), scenarios: () => new Promise(() => undefined), stress: () => new Promise(() => undefined), closing: () => new Promise(() => undefined) } }));
const event = (name: string, days: number) => ({ name, kind: 'macro', date: '2027-01-13', time: '08:30', days, source: 'BLS' });
// Prueba F: hoy 28/12/2026, vencimiento 05/02/2027 (39 días), CPI el 13/01 (16 días).
const state = { events: [event('Empleo', 11), event('Inflación (CPI)', 16)], move: null } as unknown as TradeState;

test('F · mover la salida del 12 al 13 de enero suma el CPI y no toca el vencimiento', () => {
  expect(crossing(state, 39, 15).map(e => [e.text, e.inside])).toEqual([['Empleo', true], ['CPI', false]]);
  expect(crossing(state, 39, 16).map(e => [e.text, e.inside])).toEqual([['Empleo', true], ['CPI', true]]);
});

test('los importes se leen como se escriben acá y lo dudoso no es un número', () => {
  expect(['2.000.000', '1.234,5', '1234.5', '', '-500'].map(parseAmount)).toEqual([2000000, 1234.5, 1234.5, null, -500]);
  ['12a', '1.2.3', '1,2,3', '--5'].forEach(t => expect(parseAmount(t)).toBeNaN());
});

test('en Práctica las capas son las que no revelan el día, y la que no se puede dice por qué', () => {
  expect(layerOptions(state).map(o => [o.id, o.missing])).toEqual([['niveles', null], ['recorridos', 'falta historia']]);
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

test('al retomar un borrador se dice si cambió lo que cobra', () => {
  const show = (was: number) => render(<DraftForm was={was} initial={{ reason: 'Idea', plan: null }} view={view} exitOn="2027-01-15" goal="g" invalid="i" blocked="" pending={false} onSave={jest.fn()} onPrepare={jest.fn()} back={() => undefined} priceAt={async c => ({ ...view, credit: c })}/>);
  const { unmount } = show(1.2); expect(screen.getByText('El precio cambió: cuando lo guardaste cobraba 1,20; ahora 1,00.')).toBeTruthy(); unmount();
  show(1); expect(screen.queryByText(/El precio cambió/)).toBeNull();
});

test('el borrador se guarda con el mercado cerrado y no prepara la orden solo', async () => {
  const save = jest.fn().mockResolvedValue({}), prepare = jest.fn();
  render(<DraftForm view={view} exitOn="2027-01-15" goal="Cerrar a 0,50" invalid="SPY cierra bajo 719" blocked="Mercado cerrado." pending={false} onSave={save} onPrepare={prepare} back={() => undefined} priceAt={async c => ({ ...view, credit: c })}/>);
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

test('la salida se elige por días, por plazo o por fecha, y va con la orden', async () => {
  const prepare = jest.fn(), v = { ...view, dte: 39, expiration: '2027-02-05' }; render(<DraftForm view={v} exitOn="2027-01-15" proposed={21} chosen={false} initial={{ reason: 'Idea', plan: null }} goal="g" invalid="i" blocked="" pending={false} onSave={async () => undefined} onPrepare={prepare} back={() => undefined} priceAt={async c => ({ ...v, credit: c })}/>);
  const set = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } }), send = async (name: string) => { await waitFor(() => expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(false)); fireEvent.click(screen.getByRole('button', { name })); };
  set('Responsable', 'Ana'); expect(screen.getByText('Salís el 15 ene 2027. Vence 5 feb.')).toBeTruthy(); set('Días antes', '7'); expect(screen.getByText('Salís el 29 ene 2027. Vence 5 feb.')).toBeTruthy();
  await send('Guardar borrador'); await send('Preparar orden'); expect(prepare.mock.calls[0][3]).toEqual({ exit: { exitDte: 7 } });
  set('Salida', 'plazo'); expect(screen.getByText('Salís el 16 ene 2027. Vence 5 feb.')).toBeTruthy(); await send('Guardar borrador'); await send('Preparar orden'); expect(prepare.mock.calls[1][3]).toEqual({ exit: { termPct: 50 } });
  set('% del plazo', '100'); expect(screen.getByText('La salida tiene que ser después de hoy y antes del vencimiento.')).toBeTruthy();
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

test('la pata que ya no cotiza se marca y no muestra las puntas de antes', () => {
  const row = (type: string, strike: number, bid: number | null) => ({ type, strike, bid, ask: bid == null ? null : bid + 0.1, iv: 0.12, openInterest: 10 }), of = (rows: unknown[]) => ({ rows }) as never, legs = [{ side: 'SELL', type: 'PUT', strike: 726 }, { side: 'SELL', type: 'CALL', strike: 741 }] as never;
  render(<LegsTable legs={legs} chain={of([row('P', 726, 6.3), row('C', 741, 11)])} latest={of([row('P', 726, 6.5)])}/>);
  expect(screen.getAllByText('Sin precio')).toHaveLength(1); expect(screen.queryByText('11,00')).toBeNull(); expect(screen.getByText('6,30')).toBeTruthy();
});

test('el borrador dice que faltan las fechas en vez de callar', () => {
  render(<DraftForm view={view} datesMissing="No se pudieron leer las fechas de la Fed: puede haber un anuncio antes de salir." exitOn="2027-01-15" goal="g" invalid="i" blocked="" pending={false} onSave={jest.fn()} onPrepare={jest.fn()} back={() => undefined} priceAt={async c => ({ ...view, credit: c })}/>);
  const note = screen.getByText(/No se pudieron leer las fechas de la Fed/);
  expect(note.compareDocumentPosition(screen.getByLabelText('Responsable')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();   // al lado de la salida: más abajo no entra en la pantalla
});
