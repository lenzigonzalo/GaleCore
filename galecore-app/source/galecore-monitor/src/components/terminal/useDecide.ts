import { deskApi, DeskInfo } from '../../api/desk';
import type { ChatOrigin } from '../../api/hilo';
import type { StructureView } from '../../api/trade';
import { useRequestId } from '../trade/DeskCapital';
import { DIRECTION, Save } from '../trade/DeskDecide';
import type { Book } from './useBook';

/** Guarda una decisión con lo que había a la vista. No toca ninguna orden. */
export function useDecide(book: Book, origin: ChatOrigin | null) {
  const ids = useRequestId();
  return async (kind: Parameters<Save>[0], fields: Parameters<Save>[1], c: { structure: string; view: StructureView | null; expiration: string; dataAt: string | null }): Promise<DeskInfo> => {
    const v = c.view, alternatives = v ? [{ structure: v.structure, expiration: c.expiration, quantity: 1, legs: v.legs.map(({ side, type, strike, bid, ask, delta }) => ({ side, type, strike, bid, ask, delta })), credit: v.credit, maxLossUsd: v.maxLoss, costsUsd: v.costs, chosen: true }] : [];
    const next = await deskApi.decide({ requestId: ids.of([kind, fields, c.structure, c.expiration, v?.legs.map(l => l.strike)]), kind, direction: DIRECTION[c.structure] ?? '', ...fields, origin, alternatives, dataAt: c.dataAt });
    ids.done(); book.setInfo(next); book.loadDecisions(); return next;
  };
}
