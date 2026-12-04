import React from 'react';
import { FileText, MessageSquare } from 'lucide-react';
import type { Watch } from '../../api/watches';
import type { Operation } from '../../api/operations';
import type { PositionLine } from '../../api/account';
import type { ChartEvent } from '../../api/chartEvents';
import type { ShadowPosition } from '../../types/shadow';
import { positionLevels } from './chartLayers';
import { Attachment, operationResult } from './panelMatch';
import { fmtAr, fmtMarkTime } from './chartMarks';

const METRIC: Record<string, string> = { gamma_zero: 'Gamma cero', call_wall: 'Techo de calls', put_wall: 'Piso de puts' };
const dm = (date: string) => { const [, m, d] = date.split('-'); return d && m ? `${d}/${m}` : date; };
const sign = (n: number) => `${n > 0 ? '+' : ''}${fmtAr(n)}%`;

/** Panel «En este gráfico» (WS-0107): todo lo que el trader tiene sobre este símbolo, un renglón por ítem; lo vacío no se muestra. */
export function ChartPanel({ symbol, lastPrice, watches, positions, operations, shadowOpen, shadowNames, upcoming, attachments, onOpenAttachment }: {
  symbol: string;
  lastPrice: number | null;
  watches: Watch[];
  positions: PositionLine[];
  operations: Operation[];
  shadowOpen: ShadowPosition[];
  shadowNames: Record<string, string>;
  upcoming: ChartEvent[];
  attachments: Attachment[];
  onOpenAttachment: (a: Attachment) => void;
}) {
  const real = positionLevels(positions, symbol).filter(l => l.main && l.title);
  const sections: { title: string; rows: React.ReactNode[] }[] = [
    { title: 'Avisos', rows: watches.map(w => <li key={w.id}>{METRIC[w.metric] ? METRIC[w.metric] + ' ' : ''}{w.condition === 'above' ? '≥' : '≤'} {fmtAr(w.threshold)}</li>) },
    { title: 'Posiciones · cuenta real', rows: real.map((l, i) => <li key={i}>{l.title}</li>) },
    { title: 'Mis operaciones', rows: operations.map(o => {
      const r = operationResult(o, lastPrice);
      return <li key={o.id}><span>{o.side === 'buy' ? 'Compra' : 'Venta'} {fmtAr(o.price)} · {fmtMarkTime(o.at)}</span>{r != null && <b className={r >= 0 ? 'up' : 'down'}>{sign(r)}</b>}</li>;
    }) },
    { title: 'Shadow', rows: shadowOpen.map(p => <li key={p.positionId}><span>{shadowNames[p.instanceId] || p.instanceId.slice(0, 8)}</span><b>{fmtAr(p.entryPrice ?? p.entryCredit)}</b></li>) },
    { title: 'Próximos eventos', rows: upcoming.map(e => <li key={e.id}><span>{e.name}</span><b>{dm(e.date)}</b></li>) },
    { title: 'Adjuntos', rows: attachments.map(a => <li key={a.kind + a.id}><button type="button" onClick={() => onOpenAttachment(a)}>
      {a.kind === 'chat' ? <MessageSquare size={13} aria-hidden="true" /> : <FileText size={13} aria-hidden="true" />}<span>{a.label}</span></button></li>) },
  ].filter(s => s.rows.length > 0);
  return (
    <aside className="chart-panel" aria-label={`En este gráfico: ${symbol}`}>
      {sections.length === 0 ? <p>Nada de {symbol} todavía.</p> : sections.map(s => (
        <section key={s.title}><h3>{s.title}</h3><ul>{s.rows}</ul></section>
      ))}
    </aside>
  );
}
