import React, { useId } from 'react';
import './ui.css';

/**
 * Interruptor (guía §6.1): preferencia binaria que se aplica en el momento. Muestra el estado confirmado: mientras
 * el cambio está `pending` no se mueve ni acepta otro clic. Si está deshabilitado y el motivo importa, va en
 * `disabledReason` (se lee al pasar el cursor y por lector de pantalla).
 */
export function Switch({ label, checked, onChange, pending, disabledReason }: {
  label: string; checked: boolean; onChange: (next: boolean) => void; pending?: boolean; disabledReason?: string;
}) {
  const why = useId();
  return <button type="button" role="switch" className="ui-switch" aria-checked={checked} aria-busy={pending || undefined}
    disabled={pending || !!disabledReason} title={disabledReason} aria-describedby={disabledReason ? why : undefined}
    onClick={() => onChange(!checked)}>
    <span className="ui-switch-track" aria-hidden="true"/>{label}
    {disabledReason && <span id={why} hidden>{disabledReason}</span>}
  </button>;
}
