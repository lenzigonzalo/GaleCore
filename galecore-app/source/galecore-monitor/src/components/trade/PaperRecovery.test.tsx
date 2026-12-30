import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { Paper, PaperPosition } from '../../api/trade';
import { Recovery } from './PaperRecovery';
import { GUARD_MS } from './TwoStep';

const at = '2026-01-05T15:00:00Z';
const closed: PaperPosition = {
  orderRef: null, marks: [],
  thesis: { author: 'trader', structure: 'iron_condor', summary: '', for: [], against: [], invalidIf: '' },
  broker: 'ibkr-paper', position: {
    status: 'closed', entryCredit: 1, maxRisk: 400, entryAt: at, exitAt: at, exitDebit: null,
    unrealizedPnl: null, lastSpreadValue: null, currentDte: 0, entryDte: 30, lastValuedAt: null, valuationProblems: null,
    positionId: 'a', realizedPnl: null, exitReason: 'EXPIRATION', legs: [], structure: 'iron_condor' },
  settlement: { state: 'pendiente_de_broker', detail: 'Pendiente', since: at, lastCheckAt: at, checks: 1, reason: 'resultado_de_tws' },
};
function mount(book: Partial<Paper['book']>, disabled = false) {
  const repair = jest.fn().mockResolvedValue(false);
  const allow = { can: true, why: null };
  const paper: Paper = {
    brokers: [], events: [], realized: 0, phase: 'abierto', nextRun: null,
    limits: { maxLossUsd: 500, maxOpen: 1, entriesPerDay: 1, monthlyLossUsd: 1000, exitDte: 21, takeProfitPct: 50, stopLossPct: 100 },
    book: { enabled: false, lastRunAt: null, open: null, pending: null, ticket: null, broker: 'ibkr-paper', closed: [], ...book },
    capabilities: { monitor: allow, cancel: allow, open: allow, close: allow, value: allow },
  };
  const ui = (error: string) => <Recovery paper={paper} disabled={disabled} busy="" repair={repair} error={error}/>;
  const { rerender } = render(ui(''));
  return { repair, fail: (message: string) => rerender(ui(message)) };
}
// Lo que confirma tarda en poder tocarse: se espera antes de cada clic.
beforeEach(() => { jest.useFakeTimers(); }); afterEach(() => { jest.useRealTimers(); });
const click = (name: RegExp) => { act(() => { jest.advanceTimersByTime(GUARD_MS); }); fireEvent.click(screen.getByRole('button', { name })); };
const fill = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const order = { ref: 'test-order', kind: 'open', state: 'working', sentAt: '2026-01-05T15:00:00Z' };

test('cancelar requiere revisión y confirmación, sin reenvío', () => {
  const { repair } = mount({ pending: order });
  click(/Cancelar orden/);
  click(/Revisar/);
  expect(repair).not.toHaveBeenCalled();
  click(/Confirmar/);
  expect(repair).toHaveBeenCalledWith({ kind: 'cancel', ref: 'test-order' });
});

test('una ejecución parcial queda para TWS', () => {
  mount({ pending: { ...order, state: 'partial' } });
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.getByText(/patas ejecutadas/)).toBeTruthy();
});

test('un resultado faltante no se convierte en cero y acepta un cero explícito', () => {
  const { repair } = mount({ closed: [closed] });
  click(/Cargar resultado/);
  click(/Revisar/);
  expect(screen.queryByRole('button', { name: /Confirmar/ })).toBeNull();
  fill(/Débito/, '0');
  click(/Revisar/);
  click(/Confirmar/);
  expect(repair).toHaveBeenCalledWith({ kind: 'price', positionId: 'a', debit: 0 });
});

test('asignación fuera del rango exige una nueva decisión ante el rechazo de la API', () => {
  const { repair, fail } = mount({ closed: [closed] });
  click(/Cargar resultado/);
  fill(/Registrar/, 'net');
  fill(/Resultado neto/, '-123,45');
  fill(/Motivo/, 'Asignación verificada');
  click(/Revisar/);
  click(/Confirmar/);
  expect(repair).toHaveBeenCalledWith(expect.objectContaining({ confirm: false, pnlUsd: -123.45 }));
  fail('Si fue por una asignación, confirmá el resultado.');
  expect(repair).toHaveBeenCalledTimes(1);
  click(/Confirmar excepción/);
  expect(repair).toHaveBeenLastCalledWith(expect.objectContaining({ confirm: true }));
});

test('solo lectura impide resolver una orden desconocida', () => {
  const { repair } = mount({ pending: { ...order, state: 'unknown' } }, true);
  click(/Destrabar/);
  expect(repair).not.toHaveBeenCalled();
  expect(screen.queryByText('Revisar')).toBeNull();
});

test('la liquidación local pide cierre positivo y fuente', () => {
  const open: PaperPosition = { ...closed, broker: 'simulado', settlement: { ...closed.settlement!, state: 'pendiente_de_verificacion' } };
  const { repair } = mount({ open, broker: 'simulado' });
  click(/Verificar liquidación/);
  fill(/Cierre oficial/, '701,45');
  fill(/Fuente/, 'Cierre oficial NYSE');
  click(/Revisar/);
  click(/Confirmar/);
  expect(repair).toHaveBeenCalledWith({ kind: 'verify', spyClose: 701.45, source: 'Cierre oficial NYSE', confirm: false });
});
