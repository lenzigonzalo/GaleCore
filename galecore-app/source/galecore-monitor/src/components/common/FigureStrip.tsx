import React from 'react';
import './ui.css';

/**
 * Franja de cifras (guía §2.2, §4, §7.2): las métricas de un vistazo, en línea y alineadas, sin una tarjeta por
 * cifra. La primera puede ser la dominante (`main`). Los valores llegan ya formateados con `utils/formatters.ts`
 * (moneda y unidad incluidas); `delta` lleva su signo y se colorea por signo, que no es valoración (§3.2). Un
 * faltante es «—» con `missing` (el motivo en `title`), nunca un cero.
 */
export interface Figure { label: string; value?: string; delta?: string; missing?: string; main?: boolean }

export function FigureStrip({ figures, label }: { figures: Figure[]; label?: string }) {
  return <dl className="ui-figures" aria-label={label}>
    {figures.map(f => {
      const sign = f.delta?.trim().charAt(0);
      return <div key={f.label} className={'ui-figure' + (f.main ? ' main' : '')}>
        <dt>{f.label}</dt>
        <dd title={f.value == null ? f.missing : undefined}>{f.value ?? '—'}</dd>
        {f.delta && <small className={sign === '+' ? 'pos' : sign === '−' || sign === '-' ? 'neg' : undefined}>{f.delta}</small>}
      </div>;
    })}
  </dl>;
}
