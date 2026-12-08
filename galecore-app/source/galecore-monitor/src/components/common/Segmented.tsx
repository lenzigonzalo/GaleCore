import React, { useRef } from 'react';
import './ui.css';

/**
 * Selector segmentado (guía §6.1): opción excluyente de hasta 4 valores que cambia la vista o la configuración en el
 * momento (p. ej. Auto / Manual, 5m · 15m · 1h · 1D). Más de 4, una lista. Flechas para moverse; la elegida lleva la
 * marca turquesa. Una opción deshabilitada dice por qué en `title`.
 */
export interface SegmentOption<T extends string> { value: T; label: string; disabled?: string }

export function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: SegmentOption<T>[]; onChange: (value: T) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const key = (e: React.KeyboardEvent) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const usable = options.filter(o => !o.disabled), at = usable.findIndex(o => o.value === value);
    const next = usable[(at + step + usable.length) % usable.length];
    if (next) { onChange(next.value); ref.current?.querySelector<HTMLButtonElement>(`[data-v="${next.value}"]`)?.focus(); }
  };
  return <div ref={ref} className="ui-seg" role="radiogroup" aria-label={label} onKeyDown={key}>
    {options.map(o => <button key={o.value} type="button" role="radio" data-v={o.value} aria-checked={o.value === value}
      tabIndex={o.value === value ? 0 : -1} disabled={!!o.disabled} title={o.disabled || undefined}
      onClick={() => { if (o.value !== value) onChange(o.value); }}>{o.label}</button>)}
  </div>;
}
