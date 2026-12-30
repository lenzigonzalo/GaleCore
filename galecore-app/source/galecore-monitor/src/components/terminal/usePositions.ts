import { useCallback, useEffect, useMemo, useState } from 'react';
import type { PaperPosition } from '../../api/trade';

export interface Held { id: string; p: PaperPosition; hidden: boolean }
const key = (user: string | null) => `galecore:trade:ocultas:${user ?? ''}`;
const read = (user: string | null): string[] => { try { const v = JSON.parse(localStorage.getItem(key(user)) || '[]'); return Array.isArray(v) ? v.filter(x => typeof x === 'string') : []; } catch { return []; } };

/** Las posiciones abiertas y cuáles se ven en el gráfico. Hoy Paper acepta una; acá siempre es una lista. Ocultar no toca la posición: sus avisos siguen arriba. */
export function usePositions(open: PaperPosition[], user: string | null) {
  const [hidden, setHidden] = useState(() => read(user)), [pick, setPick] = useState<string | null>(null);
  useEffect(() => { try { localStorage.setItem(key(user), JSON.stringify(hidden.slice(-20))); } catch { /* sin guardado */ } }, [user, hidden]);
  const list = useMemo((): Held[] => open.map(p => ({ id: p.position.positionId, p, hidden: hidden.includes(p.position.positionId) })), [open, hidden]);
  const show = useCallback((id: string) => { setHidden(h => h.includes(id) ? h.filter(x => x !== id) : h); setPick(id); }, []);
  const hide = useCallback((id: string) => setHidden(h => h.includes(id) ? h : [...h, id]), []);
  const seen = list.filter(x => !x.hidden);
  return { list, /** La que va al frente si no se mira otra cosa. */ front: seen.find(x => x.id === pick) ?? seen[0] ?? null, show, hide };
}
