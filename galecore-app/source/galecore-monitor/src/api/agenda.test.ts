import api from './client';
import { fetchAgenda } from './agenda';
jest.mock('./client', () => ({ __esModule: true, default: { get: jest.fn() } }));
const get = api.get as jest.Mock;
const fred = { data: { data: [{ releaseId: 10, date: '2026-12-10' }, { releaseId: 10, date: '2027-01-14' }, { releaseId: 53, date: '2026-12-22' }], retrievedAt: 'x' } };
const bls = { data: { data: [{ release: 'cpi', date: '2027-01-13', time: '08:30' }, { release: 'empsit', date: '2027-01-08', time: '08:30' }], retrievedAt: 'x' } };
const fed = { data: { data: [{ end: '2027-01-27' }], retrievedAt: 'x', upstreamUrl: 'u' } };
const answer = (over: Record<string, unknown> = {}) => get.mockImplementation((path: string) => { const k = path.includes('Fred') ? 'fred' : path.includes('Bls') ? 'bls' : 'fed', v = k in over ? over[k] : { fred, bls, fed }[k]; return v instanceof Error ? Promise.reject(v) : Promise.resolve(v); });

test('enero sale del BLS y de la Fed; lo pasado, de FRED, y nada se duplica', async () => {
  answer(); const a = await fetchAgenda('2026-12-01', '2027-01-31', '2026-12-28');
  expect(a.errors).toEqual([]);
  expect(a.events.map(e => [e.date, e.name])).toEqual([['2026-12-10', 'Inflación (CPI)'], ['2026-12-22', 'PIB'], ['2027-01-08', 'Empleo'], ['2027-01-13', 'Inflación (CPI)'], ['2027-01-27', 'Decisión de la Fed']]);
});
test('sin el BLS se avisa que faltan fechas y queda lo que informe FRED', async () => {
  answer({ bls: new Error('x') }); const a = await fetchAgenda('2026-12-28', '2027-01-31', '2026-12-28');
  expect(a.errors).toEqual(['BLS: faltan las próximas fechas de inflación y empleo.']); expect(a.events.map(e => e.date)).toEqual(['2027-01-14', '2027-01-27']);
});
test('no se pide a FRED ni al BLS más de 180 días', async () => {
  answer(); await fetchAgenda('2025-01-01', '2028-01-01', '2026-12-28'); const p = (n: string) => get.mock.calls.filter(c => c[0].includes(n)).slice(-1)[0][1].params;
  for (const n of ['Fred', 'Bls']) expect((Date.parse(p(n).to) - Date.parse(p(n).from)) / 86400000).toBeLessThanOrEqual(180);
});
