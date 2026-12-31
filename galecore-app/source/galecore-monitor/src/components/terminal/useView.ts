import { useEffect, useMemo, useState } from 'react';
import { useCurrentUserStore } from '../../store/useCurrentUserStore';
import type { ChartView, Drawing } from './chart/model';
import type { ProfileScope } from './layers';
import { changed, readSetups, saveSetups, Setup } from './setups';
import type { WindowPlace } from './useWindows';

const drawKey = (user: string | null) => `galecore:trade:dibujos:${user ?? ''}`;
const readDrawings = (user: string | null): Drawing[] => { try { const d = JSON.parse(localStorage.getItem(drawKey(user)) || '[]'); return Array.isArray(d) ? d.filter(x => x?.a?.date && x.kind) : []; } catch { return []; } };

/** Cómo se mira el gráfico: set up, período, capas, dibujos. Es de cada persona y queda en este navegador. */
export function useView(windows: WindowPlace[], setWindows: (w: WindowPlace[]) => void) {
  const user = useCurrentUserStore(s => s.user?.userId ?? null), [saved, setSaved] = useState(() => readSetups(user)), base = saved.setups.find(s => s.name === saved.current) ?? saved.setups[0];
  const [range, setRange] = useState(base.range), [scope, setScope] = useState<ProfileScope>(base.scope), [layers, setLayers] = useState(base.layers), [hidden, setHidden] = useState(base.hidden), [view, setView] = useState<ChartView>({ bars: base.bars, offset: 0, zoom: 1 }), [drawn, setDrawn] = useState<{ now: Drawing[]; past: Drawing[][] }>(() => ({ now: readDrawings(user), past: [] })), drawings = drawn.now;
  const setDrawings = (next: Drawing[]) => setDrawn(d => ({ now: next, past: [...d.past.slice(-49), d.now] })), undo = () => setDrawn(d => d.past.length ? { now: d.past[d.past.length - 1], past: d.past.slice(0, -1) } : d);
  useEffect(() => { try { localStorage.setItem(drawKey(user), JSON.stringify(drawings)); } catch { /* sin guardado */ } }, [user, drawings]);
  useEffect(() => { saveSetups(user, saved); }, [user, saved]);
  const now: Setup = useMemo(() => ({ name: base.name, range, scope, layers, hidden, bars: view.bars, windows: windows.filter(w => KEPT.has(w.id)) }), [base.name, range, scope, layers, hidden, view.bars, windows]);
  const use = (s: Setup) => { setSaved(all => ({ ...all, current: s.name })); setRange(s.range); setScope(s.scope); setLayers(s.layers); setHidden(s.hidden); setView({ bars: s.bars, offset: 0, zoom: 1 }); setWindows([...s.windows, ...windows.filter(w => !KEPT.has(w.id))]); };
  /** Pone o saca una capa. Si estaba puesta pero oculta, pedirla de nuevo desde una ventana la muestra. */
  const toggleLayer = (id: string, show = false) => { const on = layers.includes(id); setHidden(h => h.filter(x => x !== id)); if (!on) setLayers([...layers, id]); else if (!(show && hidden.includes(id))) setLayers(layers.filter(x => x !== id)); };
  return { user, setups: saved.setups, now, dirty: changed(now, base), use, range, setRange, scope, setScope, layers, hidden, toggleLayer, hide: (id: string) => setHidden(h => h.includes(id) ? h.filter(x => x !== id) : [...h, id]), view, setView, drawings, setDrawings, /** Vuelve atrás el último cambio en los dibujos. */ undo: drawn.past.length ? undo : undefined,
    save: (name: string) => setSaved(all => ({ current: name, setups: all.setups.some(s => s.name === name) ? all.setups.map(s => s.name === name ? { ...now, name } : s) : [...all.setups, { ...now, name }] })),
    drop: (name: string) => setSaved(all => { const setups = all.setups.filter(s => s.name !== name); return setups.length ? { setups, current: all.current === name ? setups[0].name : all.current } : all; }) };
}
/** Las ventanas que forman parte de una manera de trabajar. Una orden o una posición abren la suya cuando hace falta. */
const KEPT = new Set(['hoy', 'jugadas', 'plantillas', 'cadena', 'resultado', 'escenarios', 'volatilidad', 'libro']);
