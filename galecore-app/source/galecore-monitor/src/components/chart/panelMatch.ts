import type { Operation } from '../../api/operations';

/** Lo puro del panel «En este gráfico» (WS-0107). */

/** ¿El título o nombre contiene el símbolo como palabra (sin distinguir mayúsculas)? «NVDA» sí está en «Idea NVDA» y no en «NVDAX». */
export function hasSymbolWord(text: string | null | undefined, symbol: string): boolean {
  const sym = symbol.trim();
  if (!text || !sym) return false;
  const escaped = sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9])${escaped}($|[^A-Za-z0-9])`, 'i').test(text);
}

export interface Attachment { kind: 'chat' | 'file'; id: string; label: string }

/** Chats y archivos del proyecto cuyo título o nombre nombra el símbolo; los archivos sin extensión en el rótulo. */
export function matchAttachments(
  symbol: string,
  chats: { id: string; title: string }[],
  files: { path: string; name: string; title?: string }[],
): Attachment[] {
  const out: Attachment[] = [];
  for (const c of chats) if (hasSymbolWord(c.title, symbol)) out.push({ kind: 'chat', id: c.id, label: c.title });
  for (const f of files) {
    if (hasSymbolWord(f.name, symbol) || hasSymbolWord(f.title, symbol)) {
      out.push({ kind: 'file', id: f.path, label: f.title || f.name.replace(/\.board\.json$/i, '').replace(/\.[^./]+$/, '') || f.name });
    }
  }
  return out;
}

/** Resultado % de una operación contra el último precio: la compra gana si sube; la venta, si baja. null si no se conoce. */
export function operationResult(op: Pick<Operation, 'side' | 'price'>, last: number | null | undefined): number | null {
  if (last == null || !Number.isFinite(last) || last <= 0 || !(op.price > 0)) return null;
  const change = ((last - op.price) / op.price) * 100;
  return op.side === 'buy' ? change : -change;
}
