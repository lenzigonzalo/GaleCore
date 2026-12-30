import React, { useEffect, useRef, useState } from 'react';
import { Button } from '../common/Button';

/** Cuánto tarda en poder tocarse lo que confirma: un doble clic no llega. */
export const GUARD_MS = 700;
/** Mientras se pregunta: si ya se puede confirmar. Escape cancela. */
export function useAsking(asking: boolean, cancel: () => void): boolean {
  const [armed, arm] = useState(false), back = useRef(cancel); back.current = cancel;
  useEffect(() => {
    if (!asking) { arm(false); return; }
    const t = window.setTimeout(() => arm(true), GUARD_MS), key = (e: KeyboardEvent) => { if (e.key !== 'Escape') return; e.preventDefault(); e.stopPropagation(); back.current(); };
    document.addEventListener('keydown', key, true); return () => { window.clearTimeout(t); document.removeEventListener('keydown', key, true); };
  }, [asking]);
  return asking && armed;
}

/**
 * Dos pasos para lo que mueve una orden. El primero no hace nada más que preguntar; «Volver» ocupa el lugar del botón que se tocó y el que
 * confirma aparece al lado, apagado por un instante. Escape cancela.
 */
export function TwoStep({ label, confirm, onConfirm, pending = false, disabled = false, primary = true, note, before }: {
  label: string; confirm: string; onConfirm: () => void; pending?: boolean; disabled?: boolean; primary?: boolean; /** Lo que hay que saber antes de confirmar. */ note?: React.ReactNode; /** Lo que acompaña al primer paso. */ before?: React.ReactNode;
}) {
  // Dónde estaba el botón tocado: «Volver» va ahí, del mismo ancho, para que el que confirma no quede bajo el clic.
  const [place, setPlace] = useState({ right: false, width: 0 });
  const start = (e: React.MouseEvent<HTMLElement>) => { const b = e.currentTarget.getBoundingClientRect(), row = e.currentTarget.parentElement!.getBoundingClientRect(); setPlace({ right: row.right - b.right < b.left - row.left, width: b.width }); ask(true); };
  const [asking, ask] = useState(false), armed = useAsking(asking, () => ask(false));
  useEffect(() => { if (disabled) ask(false); }, [disabled]);
  if (!asking || disabled) return <>{before}<Button variant={primary ? 'primary' : 'neutral'} pending={pending} disabled={disabled || pending} onClick={start}>{label}</Button></>;
  const back = <Button autoFocus style={{ minWidth: place.width }} disabled={pending} onClick={e => { if (e.detail < 2) ask(false); /* el segundo clic de un doble clic no cuenta */ }}>Volver</Button>, go = <Button variant="primary" pending={pending} disabled={!armed || pending} onClick={() => { if (armed) onConfirm(); }}>{confirm}</Button>;
  return <>{note && <p className="dk-foot">{note}</p>}{place.right ? <>{go}{back}</> : <>{back}{go}</>}</>;
}
