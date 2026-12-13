import React, { useId } from 'react';
import './ui.css';

/**
 * Selección múltiple (guía §6.1, WS-0128): tarjetas que se marcan y desmarcan con un clic, para elegir varias opciones
 * de una lista corta y estable (instrumentos, mercados). Cada una es un botón con `aria-pressed`; la marcada lleva el
 * tinte de selección, el borde turquesa y una ✓ (no sólo color). `hint` dice qué es cada opción al pasar el mouse (y lo lee el lector de
 * pantalla). Mientras guarda (`disabled`) no aceptan clics pero conservan el foco (`aria-disabled`, no `disabled`), así
 * con teclado se sigue desde la misma tarjeta. Para una opción excluyente, `Segmented`; para listas largas, una búsqueda.
 */
export interface Choice<T extends string> { value: T; label: string; hint?: string }

export function ChoiceChips<T extends string>({ label, options, selected, onToggle, disabled }: {
  label: string; options: Choice<T>[]; selected: readonly T[]; onToggle: (value: T) => void; disabled?: boolean;
}) {
  const id = useId();
  return <div className="ui-choices" role="group" aria-label={label}>
    {options.map(o => <button key={o.value} type="button" aria-pressed={selected.includes(o.value)}
      aria-disabled={disabled || undefined} title={o.hint} aria-describedby={o.hint ? `${id}-${o.value}` : undefined}
      onClick={() => { if (!disabled) onToggle(o.value); }}>{o.label}</button>)}
    {options.filter(o => o.hint).map(o => <span key={o.value} id={`${id}-${o.value}`} hidden>{o.hint}</span>)}
  </div>;
}
