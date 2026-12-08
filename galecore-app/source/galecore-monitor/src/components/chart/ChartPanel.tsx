import React from 'react';
import { AlertTriangle, Bot, Code2, FileText, MessageSquare } from 'lucide-react';
import { costText, lastText, Vigil } from '../../api/vigilando';
import type { Operation } from '../../api/operations';
import type { PositionLine } from '../../api/account';
import type { ChartEvent } from '../../api/chartEvents';
import type { ShadowPosition } from '../../types/shadow';
import { positionLevels } from './chartLayers';
import { Attachment, operationResult } from './panelMatch';
import { fmtAr, fmtMarkTime } from './chartMarks';

const dm = (date: string) => { const [, m, d] = date.split('-'); return d && m ? `${d}/${m}` : date; };
const sign = (n: number) => `${n > 0 ? '+' : ''}${fmtAr(n)}%`;

/** Panel «En este gráfico» (WS-0107): todo lo que el trader tiene sobre este símbolo, un renglón por ítem; lo vacío no se muestra. */
export function ChartPanel({ symbol, lastPrice, vigils, onOpenVigil, positions, operations, shadowOpen, shadowNames, upcoming, attachments, onOpenAttachment }: {
  symbol: string;
  lastPrice: number | null;
  vigils: Vigil[];
  onOpenVigil: (id: string) => void;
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
    { title: 'Vigilando', rows: vigils.map(v => {
      const Icon = v.model ? Bot : Code2;
      const bad = v.health === 'failed';
      const line = [v.what !== v.name ? v.what : null, v.cadence, v.model && v.costUsd != null ? costText(v.costUsd) : null].filter(Boolean).join(' · ');
      return <li key={v.id} className="vig"><button type="button" onClick={() => onOpenVigil(v.id)} aria-label={`Vigilando ${v.name}`}>
        <span className="vig-head"><Icon size={13} aria-hidden="true" /><b>{v.name}</b>{bad && <AlertTriangle size={13} className="vig-bad" aria-label="Falló" />}</span>
        <span className="vig-line">{line}</span>
        <span className={'vig-line' + (bad ? ' vig-bad' : '')}>{lastText(v)}</span>
      </button></li>;
    }) },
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
