import React from 'react';
import { Button } from '../common/Button';
import { Status } from '../common/Status';
import type { Alert } from './alerts';

/** Los avisos, siempre a la vista: ocupan su lugar y achican el gráfico, no lo tapan. */
export function Alerts({ list, onOpen, onRetry, onClose, onResume, onLateSeen, children }: { list: Alert[]; onOpen: (to: NonNullable<Alert['go']>['window']) => void; onLateSeen: (positionId: string) => void; onRetry: (what: 'libro' | 'mercado') => void; onClose: () => void; onResume: () => void; children?: React.ReactNode }) {
  return <div className="tm-alerts">{children}{list.map(a => <div key={a.id} className={'tm-alert ' + a.tone} role={a.tone === 'info' ? 'status' : 'alert'}>
    <Status tone={a.tone}>{a.title}</Status>{a.text && <span>{a.text}</span>}
    {a.go && <Button compact onClick={() => onOpen(a.go!.window)}>{a.go.label}</Button>}{a.late && <Button compact variant="ghost" onClick={() => onLateSeen(a.late!)}>Entendido</Button>}{a.retry && <Button compact onClick={() => onRetry(a.retry!)}>Reintentar</Button>}{a.resume && <Button compact onClick={onResume}>Retomar</Button>}{a.close && <Button compact variant="ghost" onClick={onClose}>Cerrar</Button>}</div>)}</div>;
}
