import type { ProfileScope } from './layers';
import type { WindowPlace } from './useWindows';

/** Una manera de trabajar guardada: qué plazo se mira, con qué capas y con qué ventanas. No cambia reglas ni límites. */
export interface Setup { name: string; range: [number, number]; bars: number; scope: ProfileScope; layers: string[]; hidden: string[]; windows: WindowPlace[] }
export const FIRST: Setup = { name: 'SPY 30–45 días', range: [30, 45], bars: 63, scope: 'setup', layers: ['cono', 'eventos', 'gex', 'mapa'], hidden: [], windows: [] };
interface Saved { setups: Setup[]; current: string }
const keyOf = (user: string | null) => `galecore:trade:setups:${user ?? ''}`;

const valid = (s: Partial<Setup> | null): s is Setup => !!s && typeof s.name === 'string' && Array.isArray(s.range) && s.range.length === 2 && Array.isArray(s.layers) && Array.isArray(s.windows) && typeof s.bars === 'number';
/** Por persona, en este navegador. Lo que no se entiende se descarta y queda el primero. */
export function readSetups(user: string | null): Saved {
  try { const s = JSON.parse(localStorage.getItem(keyOf(user)) || 'null') as Saved | null, setups = (s?.setups ?? []).filter(valid).map(x => ({ ...FIRST, ...x })); if (setups.length) return { setups, current: setups.some(x => x.name === s!.current) ? s!.current : setups[0].name }; } catch { /* guardado roto */ }
  return { setups: [FIRST], current: FIRST.name };
}
export const saveSetups = (user: string | null, s: Saved) => { try { localStorage.setItem(keyOf(user), JSON.stringify(s)); } catch { /* sin guardado */ } };
/** Si lo que se ve ya no es lo guardado. El orden de capas y ventanas no cuenta. */
export function changed(a: Setup, b: Setup): boolean {
  const flat = (s: Setup) => JSON.stringify([s.range, s.bars, s.scope, [...s.layers].sort(), [...s.hidden].sort(), [...s.windows].sort((x, y) => x.id.localeCompare(y.id)).map(w => [w.id, w.place && Object.values(w.place).map(Math.round)])]);
  return flat(a) !== flat(b);
}
