import { useCallback, useEffect, useState } from 'react';
import { clearSpaceCache, fetchSpace, saveSpaceItem, SpaceItem } from './space';
import { setVisibleInterval } from '../utils/visibleInterval';

/**
 * «Mis operaciones» (WS-0107): lo que el trader cuenta en el chat que compró o vendió. Viven en la pieza
 * `data/operaciones` de su espacio, `{"operations":[...]}`, que escribe el harness (`operacion add`). No es la cuenta
 * del broker ni SHADOW.
 */
export interface Operation {
  id: string; symbol: string; side: 'buy' | 'sell'; qty: number; price: number;
  /** ISO: fecha sola (AAAA-MM-DD) o fecha y hora con zona. */
  at: string;
  instrument?: string; note?: string; chat?: string; project?: string; words?: string; created_at?: string;
}

export const OPERATIONS_KEY = 'operaciones';
const REFRESH_MS = 120_000;

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** Las operaciones de una pieza (texto JSON u objeto ya leído); descarta lo mal formado sin romper el resto. */
export function parseOperations(content: unknown): Operation[] {
  let data: unknown = content;
  if (typeof content === 'string') { try { data = JSON.parse(content); } catch { return []; } }
  const list = (data as { operations?: unknown } | null)?.operations;
  if (!Array.isArray(list)) return [];
  const out: Operation[] = [];
  for (const o of list) {
    if (!o || typeof o !== 'object') continue;
    const r = o as Record<string, unknown>;
    const symbol = text(r.symbol)?.toUpperCase(), id = text(r.id), at = text(r.at);
    if (!id || !symbol || !at || Number.isNaN(Date.parse(at))) continue;
    if (r.side !== 'buy' && r.side !== 'sell') continue;
    if (typeof r.qty !== 'number' || !(r.qty > 0) || typeof r.price !== 'number' || !(r.price > 0)) continue;
    out.push({ id, symbol, side: r.side, qty: r.qty, price: r.price, at, instrument: text(r.instrument), note: text(r.note),
      chat: text(r.chat), project: text(r.project), words: text(r.words), created_at: text(r.created_at) });
  }
  return out;
}

export function operationsFor(ops: Operation[], symbol: string | null | undefined): Operation[] {
  const sym = (symbol || '').trim().toUpperCase();
  return sym ? ops.filter(o => o.symbol === sym) : [];
}

const find = (items: SpaceItem[]) => items.find(i => i.kind === 'data' && i.key === OPERATIONS_KEY && i.isOwn !== false);

/** Saca una operación reescribiendo la pieza sin ella. Si la pieza cambió mientras tanto (otra versión), vuelve a leerla una vez. */
export async function removeOperation(id: string): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    clearSpaceCache();
    const item = find((await fetchSpace('data')).items);
    if (!item) return;
    let content: Record<string, unknown> = {};
    try { content = JSON.parse(item.content) ?? {}; } catch { throw new Error('La pieza de operaciones no se pudo leer.'); }
    const list = Array.isArray(content.operations) ? content.operations : [];
    const next = list.filter((o: any) => o?.id !== id);
    if (next.length === list.length) return;
    clearSpaceCache();
    const again = find((await fetchSpace('data')).items);
    if (again && again.version !== item.version) continue;   // el harness escribió entre medio: se rehace sobre lo nuevo
    await saveSpaceItem('data', OPERATIONS_KEY, {
      title: item.title, content: JSON.stringify({ ...content, operations: next }), format: item.format, visibility: item.visibility,
    });
    return;
  }
  throw new Error('La pieza de operaciones cambió mientras se borraba; probá de nuevo.');
}

/** Operaciones del símbolo, refrescadas cada 2 min; `remove` la oculta al instante y la borra de la pieza. */
export function useOperations(symbol: string | null | undefined, enabled = true): { operations: Operation[]; remove: (id: string) => Promise<void> } {
  const [all, setAll] = useState<Operation[]>([]);
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!symbol || !enabled) { setAll([]); return; }
    let alive = true;
    const load = async () => {
      try {
        const item = find((await fetchSpace('data')).items);
        if (alive) setAll(item ? parseOperations(item.content) : []);
      } catch { if (alive) setAll([]); }
    };
    load();
    const stop = setVisibleInterval(load, REFRESH_MS);
    return () => { alive = false; stop(); };
  }, [symbol, enabled]);
  const remove = useCallback(async (id: string) => {
    setRemoved(prev => new Set(prev).add(id));
    try { await removeOperation(id); }
    catch (e) { setRemoved(prev => { const n = new Set(prev); n.delete(id); return n; }); throw e; }
  }, []);
  return { operations: operationsFor(all, symbol).filter(o => !removed.has(o.id)), remove };
}
