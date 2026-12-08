import React from 'react';
import './ui.css';

/**
 * Estado (guía §6.1): punto + texto. Muestra una condición, nunca parece un botón; el color siempre va con el texto
 * (§3.2). `ok` (funciona o se confirmó), `warning` (vencido, incierto, revisión cercana), `error` (falla del sistema
 * o de una fuente; no es «pérdida»), `info`, `off` (pausado o apagado), `running` (trabajando ahora).
 */
export type StatusTone = 'ok' | 'warning' | 'error' | 'info' | 'off' | 'running';

export function Status({ tone, children }: { tone: StatusTone; children: React.ReactNode }) {
  return <span className={'ui-status ' + tone} role={tone === 'running' ? 'status' : undefined}>{children}</span>;
}
