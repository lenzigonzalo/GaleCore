import type { Paper } from '../../api/trade';
import { originConflict } from '../trade/PaperPanel';
import { deskName, strikesOf } from '../trade/Desk';
import { clock, day, sinceText } from '../trade/format';
import type { Book } from './useBook';

/** Un aviso a la vista, arriba del gráfico. `go`: la ventana donde se resuelve. */
export interface Alert { id: string; tone: 'error' | 'warning' | 'info'; title: string; text?: string; go?: { window: 'arreglar' | 'posicion' | 'libro' | 'datos'; label: string }; /** Una ejecución tardía: se acusa recibo desde el aviso. */ late?: string; retry?: 'libro' | 'mercado'; /** Volver al borrador guardado. */ resume?: boolean; /** Se puede sacar: es el resultado de algo que se pidió. */ close?: boolean }

/** Lo que tiene que resolver una persona antes de seguir: orden en curso, bloqueo, liquidación o cierre sin precio. */
export const needsRecovery = ({ book, account }: Paper) => !!book.pending || !!book.blocked || !!book.open?.estimatedEntry || book.open?.settlement?.state === 'pendiente_de_verificacion' || (!!book.open && account?.state === 'cerrada_afuera' && book.broker !== 'simulado') || book.closed.some(c => c.position.realizedPnl == null);
const PENDING: Record<string, string> = { working: 'esperando ejecución en IBKR', sending: 'enviándose', received: 'recibida, esperando a IBKR', partial: 'ejecutada en parte', unknown: 'sin confirmar' };

/** Todo lo que hay que saber antes de tocar algo, de lo más grave a lo menos. Lo que bloquea nunca queda sólo adentro de una ventana. */
export function alertsOf(b: Pick<Book, 'state' | 'stateError' | 'paper' | 'error' | 'syncError' | 'blind' | 'broker' | 'name' | 'info' | 'infoError'> & { analysisOnly?: boolean }): Alert[] {
  const { paper, state } = b, out: Alert[] = [], add = (a: Alert) => { out.push(a); };
  if (!paper && !b.analysisOnly) add({ id: 'sin-libro', tone: b.syncError ? 'error' : 'info', title: b.syncError ? 'Sin el libro de Paper: se puede mirar, no preparar órdenes.' : 'Leyendo el libro de Paper.', text: b.syncError, retry: b.syncError ? 'libro' : undefined });
  if (paper?.access && !paper.access.mine) add({ id: 'ajena', tone: 'warning', title: 'La cuenta Paper conectada no es tuya: sólo lectura.', text: paper.access.text ?? undefined });
  if (paper && b.blind) add({ id: 'corte', tone: 'error', title: `${b.name} no está conectado y ${paper.book.open ? 'hay una posición abierta' : 'hay una orden enviada'}.`, text: `${sinceText(b.broker)} Sin conciliación ni cierre desde GaleCore.${b.broker?.detail ? ` Estado: ${b.broker.detail.replace(/\.$/, '')}.` : ''}` });
  if (b.error) add({ id: 'fallo', tone: 'error', title: b.error, close: true });
  if (paper && b.syncError) add({ id: 'sin-actualizar', tone: 'warning', title: 'El libro no se actualizó: no se puede enviar ni cerrar.', text: b.syncError, retry: 'libro' });
  const conflict = paper && originConflict(paper);
  if (paper && (conflict || (paper.readOnly && paper.access?.mine !== false))) add({ id: 'lectura', tone: 'warning', title: 'Sólo lectura.', text: paper.readOnly || conflict || '' });
  if (paper) {
    const { pending, blocked, open, closed, lastUnfilled } = paper.book, here = { window: 'arreglar' as const, label: 'Resolver' };
    if (pending) add({ id: 'orden', tone: pending.state === 'unknown' || pending.state === 'partial' ? 'error' : 'info', title: `${pending.kind === 'open' ? 'Apertura' : 'Cierre'} ${PENDING[pending.state] ?? 'sin confirmar'}.`, text: pending.cancelAskedAt ? `Cancelación pedida a las ${clock(pending.cancelAskedAt)} ARG: falta que IBKR la confirme.` : paper.pendingState?.text, go: pending.state === 'unknown' || pending.state === 'partial' ? here : undefined });
    if (blocked) add({ id: 'bloqueo', tone: 'error', title: 'Entradas bloqueadas.', text: blocked.detail, go: here });
    if (open?.settlement?.state === 'pendiente_de_verificacion') add({ id: 'liquidacion', tone: 'warning', title: 'Liquidación pendiente.', text: open.settlement.detail, go: here });
    if (open && paper.account?.state === 'cerrada_afuera' && paper.book.broker !== 'simulado') add({ id: 'afuera', tone: 'warning', title: 'La posición figura cerrada en TWS.', text: 'Falta registrar ese cierre.', go: here });
    if (open?.estimatedEntry) add({ id: 'entrada', tone: 'warning', title: 'El precio de entrada es estimado.', text: 'Falta confirmarlo con TWS.', go: here });
    const missing = closed.filter(c => c.position.realizedPnl == null);
    if (missing.length) add({ id: 'sin-precio', tone: 'warning', title: missing.length === 1 ? `Falta el precio de cierre de ${deskName(missing[0].position.structure)} ${strikesOf(missing[0].position.legs)}.` : `Falta el precio de ${missing.length} cierres.`, go: here });
    const see = { window: 'posicion' as const, label: 'Ver posición' };
    if (open?.late && !open.late.ackAt) add({ id: 'tardia', tone: 'error', title: 'IBKR ejecutó una orden que se daba por terminada.', text: `Fue a las ${clock(open.position.entryAt)} ARG. Compará las patas con TWS.`, go: see, late: open.position.positionId });
    if (open?.exitDueSince) add({ id: 'vencida', tone: 'error', title: `Llegó la fecha de salida (${day(open.exitDueSince)}). La posición sigue abierta.`, go: see });
    open?.alerts?.forEach(a => add({ id: 'aviso-' + a.id, tone: a.severity === 'alta' ? 'error' : 'warning', title: a.text, go: see }));
    const last = closed[closed.length - 1];
    if (lastUnfilled?.text) add({ id: 'no-salio', tone: 'info', title: lastUnfilled.text });
    if (last && !last.lesson) add({ id: 'revisar', tone: last.late ? 'warning' : 'info', title: `${last.late ? `El cierre se ejecutó después de darlo por ${last.late.cancelled ? 'cancelado' : 'terminado'}. ` : ''}Falta revisar ${deskName(last.position.structure)} ${strikesOf(last.position.legs)}, cerrada el ${day(last.position.exitAt)}.`, go: { window: 'libro', label: 'Revisar' } });
  }
  const k = b.info?.continuity;
  if (k?.title && !(k.state === 'borrador' && (paper?.book.ticket || paper?.book.pending)) && ['borrador', 'cambio', 'esperando'].includes(k.state)) add({ id: 'seguimiento', tone: k.state === 'cambio' ? 'warning' : 'info', title: k.title, text: [...k.changes, k.detail].filter(Boolean).join(' '), resume: k.state === 'borrador' && !!k.last });
  if (k?.state === 'conciliar' && paper && !b.blind && !needsRecovery(paper)) add({ id: 'conciliar', tone: 'error', title: k.title ?? 'Hay algo por conciliar.', text: k.detail ?? undefined, go: { window: 'libro', label: 'Ver libro' } });
  if (b.infoError && paper) add({ id: 'capital', tone: 'warning', title: 'El capital no se actualizó.', text: b.infoError, retry: 'libro' });
  if (b.stateError) add({ id: 'mercado', tone: state ? 'warning' : 'error', title: state ? 'El mercado no se actualizó.' : 'No se pudo leer el mercado.', text: b.stateError, retry: 'mercado' });
  // Lo que todavía se está cargando no es una falla.
  const came = state?.health.filter(h => !h.note?.includes('cargando')) ?? [], lost = came.find(h => h.state === 'missing') ?? came.find(h => h.state === 'stale') ?? (state?.marketPhase === 'abierto' ? came.find(h => h.state === 'delayed') : undefined);
  if (lost) add({ id: 'dato', tone: lost.state === 'missing' ? 'error' : 'warning', title: `${lost.name}: ${{ missing: 'sin datos', stale: 'datos viejos', delayed: 'datos con demora', ok: '' }[lost.state]}.`, text: lost.note ?? undefined, go: { window: 'datos', label: 'Ver datos' } });
  if (state?.datesMissing) add({ id: 'fechas', tone: 'warning', title: state.datesMissing });
  return out;
}
