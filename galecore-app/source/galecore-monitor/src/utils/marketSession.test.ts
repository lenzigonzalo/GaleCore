import { regularSessionCountdown, fmtRemaining, isSession, lastSessionOpen, nyseHolidays } from './marketSession';

const iso = (d: Date) => d.toISOString();

test('abierto: cuenta hasta el cierre (verano, 16:00 ET = 20:00Z)', () => {
  const r = regularSessionCountdown(new Date('2026-10-09T17:45:00Z')); // 13:45 ET
  expect(r.open).toBe(true);
  expect(iso(r.closesAt)).toBe('2026-10-09T20:00:00.000Z');
  expect(r.remainingMs).toBe(135 * 60000);
  expect(fmtRemaining(r.remainingMs)).toBe('2h 15m');
});
test('antes de abrir: cuenta hasta la apertura del mismo día', () => {
  const r = regularSessionCountdown(new Date('2026-10-09T10:00:00Z')); // 06:00 ET
  expect(r.open).toBe(false);
  expect(iso(r.opensAt)).toBe('2026-10-09T13:30:00.000Z');
  expect(fmtRemaining(r.remainingMs)).toBe('3h 30m');
});
test('después de cerrar: apertura del próximo día hábil', () => {
  const r = regularSessionCountdown(new Date('2026-10-09T21:00:00Z')); // viernes 17:00 ET
  expect(r.open).toBe(false);
  expect(iso(r.opensAt)).toBe('2026-10-12T13:30:00.000Z'); // lunes
});
test('fin de semana: abre el lunes; invierno usa -5', () => {
  const r = regularSessionCountdown(new Date('2026-01-10T15:00:00Z')); // sábado
  expect(r.open).toBe(false);
  expect(iso(r.opensAt)).toBe('2026-01-12T14:30:00.000Z');
  expect(iso(r.closesAt)).toBe('2026-01-12T21:00:00.000Z');
});
test('fmtRemaining con días', () => {
  expect(fmtRemaining(42 * 60000)).toBe('42m');
  expect(fmtRemaining(75 * 60000)).toBe('1h 15m');
  expect(fmtRemaining((4 * 60 + 51) * 60000)).toBe('4h 51m');
  expect(fmtRemaining(((2 * 24 + 3) * 60) * 60000)).toBe('2d 3h');
  expect(fmtRemaining(14 * 3600000 + 3 * 60000)).toBe('14h 03m');
});

test('feriados de la NYSE: los mismos que usa la API', () => {
  expect(Array.from(nyseHolidays(2026)).sort()).toEqual(['2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25']);
  expect(nyseHolidays(2028).has('2027-12-31')).toBe(false);   // Año Nuevo en sábado no se corre
  expect(['2026-12-24', '2026-12-25', '2026-12-26', '2026-12-28'].map(isSession)).toEqual([true, false, false, true]);
});
test('la última rueda abierta cuenta desde media hora después de la apertura', () => {
  expect(iso(lastSessionOpen(new Date('2026-12-28T14:45:00Z')))).toBe('2026-12-24T14:30:00.000Z');
  expect(iso(lastSessionOpen(new Date('2026-12-28T15:05:00Z')))).toBe('2026-12-28T14:30:00.000Z');
});
