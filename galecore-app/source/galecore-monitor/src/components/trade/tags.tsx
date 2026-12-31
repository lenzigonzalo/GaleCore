import React from 'react';
import { Tag, TagKind } from '../common/Tag';
import { DIRECTION } from './DeskDecide';
import { EXIT } from './format';

const WAY: Record<string, [TagKind, string]> = { alcista: ['up', 'Alcista'], bajista: ['down', 'Bajista'], neutral: ['range', 'Neutral'], movimiento: ['move', 'Movimiento'] };
/** Hacia dónde gana una estructura. Un calendario depende de sus strikes: sin etiqueta. */
export function WayTag({ structure, way }: { structure?: string; way?: string }) { const w = WAY[way ?? DIRECTION[structure ?? '']]; return w ? <Tag kind={w[0]}>{w[1]}</Tag> : null; }
/** Por qué se cierra o se cerró. Llegar al stop o a la fecha no es una pérdida: el resultado va aparte, con su signo. */
export function ExitTag({ reason }: { reason?: string | null }) { return reason ? <Tag kind={reason === 'TAKE_PROFIT' ? 'best' : reason === 'STOP_LOSS' ? 'limit' : 'plain'}>{EXIT[reason] ?? reason}</Tag> : null; }

/** Un aviso en una línea; el porqué entero, al abrirlo. */
export function Note({ title, children, alert = false }: { title: string; children: React.ReactNode; alert?: boolean }) { return <details className="dk-note" role={alert ? 'alert' : 'status'}><summary>{title}</summary><p>{children}</p></details>; }
