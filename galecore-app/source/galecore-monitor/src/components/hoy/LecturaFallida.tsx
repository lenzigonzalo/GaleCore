import React from 'react';
import { Button } from '../common/Button';
import { Status } from '../common/Status';

/** Una lectura que falló se dice y se puede reintentar (WS-0157): nunca se muestra como «no hay nada» ni como cero. */
export function LecturaFallida({ text, onRetry, stale }: { text: string; onRetry: () => void; /** Hay una lectura anterior en pantalla. */ stale?: boolean }) {
  return <p className="hoy-fail" role="alert"><Status tone={stale ? 'warning' : 'error'}>{text}</Status><Button compact onClick={onRetry}>Reintentar</Button></p>;
}
