import { useCallback, useEffect, useState } from 'react';
import { useCurrentUserStore } from '../../store/useCurrentUserStore';
import { daysTo } from './dates';
import { Idea, IdeaLeg, newIdea, sameLegs } from './ideas';

const KEY = 'galecore:trade:ideas', MOST = 6;
interface Kept { who: string | null; ideas: Idea[]; front: string | null }
const whoami = () => useCurrentUserStore.getState().user?.userId ?? null;
/** Lo vencido no vuelve. Sobreviven a recargar y a ir y volver del Chat, mientras la pestaña siga abierta y sea la misma persona. */
function kept(): Pick<Kept, 'ideas' | 'front'> {
  try { const k = JSON.parse(sessionStorage.getItem(KEY) || 'null') as Kept | null; if (k?.who === whoami() && Array.isArray(k.ideas)) return { ideas: k.ideas.filter(i => i.legs?.length && i.legs.every(l => daysTo(l.expiration) >= 0)), front: k.front }; } catch { /* guardado roto */ }
  return { ideas: [], front: null };
}

/** Las ideas puestas en el gráfico y cuál está al frente. Ninguna es una orden. */
export function useIdeas() {
  const [state, set] = useState(kept);
  useEffect(() => { try { sessionStorage.setItem(KEY, JSON.stringify({ who: whoami(), ...state } as Kept)); } catch { /* sin guardado */ } }, [state]);
  /** Agrega una idea y la trae al frente. Si ya estaba, sólo la trae. */
  const add = useCallback((legs: IdeaLeg[], from: string, more?: Partial<Idea>) => set(s => {
    const old = s.ideas.find(i => sameLegs(i.legs, legs));
    if (old) return { ideas: s.ideas.map(i => i === old ? { ...i, ...more } : i), front: old.id };
    const idea = newIdea(legs, from, more); return { ideas: [...s.ideas, idea].slice(-MOST), front: idea.id };
  }), []);
  const change = useCallback((id: string, patch: Partial<Idea>) => set(s => ({ ...s, ideas: s.ideas.flatMap(i => i.id !== id ? [i] : patch.legs && !patch.legs.length ? [] : [{ ...i, ...patch }]), front: s.front === id && patch.legs && !patch.legs.length ? null : s.front })), []);
  const remove = useCallback((id: string) => set(s => { const ideas = s.ideas.filter(i => i.id !== id); return { ideas, front: s.front === id ? null : s.front }; }), []);
  const show = useCallback((id: string | null) => set(s => ({ ...s, front: id })), []);
  return { ideas: state.ideas, front: state.ideas.find(i => i.id === state.front) ?? null, add, change, remove, show };
}
export type Ideas = ReturnType<typeof useIdeas>;
