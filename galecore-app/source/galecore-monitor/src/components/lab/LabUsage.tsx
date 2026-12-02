import React, { useEffect, useState } from 'react';
import { Timer } from 'lucide-react';
import type { ChatUsage } from '../../api/lab';

const percent = (v: number) => Math.round(v * 100) + ' %';
const WINDOWS: [string, string][] = [['five_hour', 'Sesión actual'], ['seven_day', 'Semanal']];
// La caché del prompt dura cerca de 1 h desde el último turno; pasado ese tiempo el próximo turno vuelve a pagar el contexto entero.
const CACHE_MINUTES = 60;
const SOON = 10;
const span = (minutes: number) => minutes >= 60 ? Math.floor(minutes / 60) + ' h' + (minutes % 60 ? ' ' + (minutes % 60) + ' min' : '') : minutes + ' min';
const clock = (ms: number) => { const d = new Date(ms), t = (n: number) => String(n).padStart(2, '0'); return t(d.getHours()) + ':' + t(d.getMinutes()); };
/** Minutos que quedan de caché (0 = vencida); undefined si el último turno no usó caché. */
export function cacheLeft(last: { at: string; cached: number } | undefined, now = Date.now()): number | undefined {
  const at = last ? Date.parse(last.at) : NaN;
  if (!last || !(last.cached > 0) || !Number.isFinite(at)) return undefined;
  return Math.min(CACHE_MINUTES, Math.max(0, Math.ceil((at + CACHE_MINUTES * 60000 - now) / 60000)));   // con el reloj del servidor adelantado no pasa de 60 min (se veía «1 h 1 min» y luego «1 h»)
}

/** Uso del chat en la caja de texto: cronómetro con lo que falta de caché (gris, naranja con 10 min o menos, rojo vencida) y, al pasar el mouse o enfocar, el detalle. Sólo lo que el motor informa. */
export function LabUsage({ usage }: { usage?: ChatUsage }) {
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const last = usage?.turns?.at(-1);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(timer); }, []);
  if (!usage || (!last && !usage.limit && !usage.context)) return null;
  const context = usage.context && usage.context.window > 0 ? usage.context.used / usage.context.window : undefined;
  const windows = WINDOWS.filter(([key]) => typeof usage.limit?.windows?.[key]?.utilization === 'number');
  const cache = cacheLeft(last, now);
  const expired = cache === 0, soon = cache !== undefined && !expired && cache <= SOON;
  const until = last ? clock(Date.parse(last.at) + CACHE_MINUTES * 60000) : '';
  const short = cache === undefined ? '' : expired ? 'vencida' : span(cache);
  const long = cache === undefined ? '' : expired ? 'vencida a las ' + until : 'vence en ' + span(cache) + ' (' + until + ')';
  return <div className="lab-usage" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} onFocus={() => setFocus(true)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setFocus(false); }}>
    <button type="button" className={expired ? 'expired' : soon ? 'soon' : undefined} aria-label="Uso del chat" aria-expanded={hover || focus}><Timer size={15}/>{short && <span>{short}</span>}</button>
    {(hover || focus) && <dl role="group" aria-label="Detalle del uso">
      {cache !== undefined && <><dt>Caché</dt><dd className={expired ? 'expired' : soon ? 'soon' : undefined}>{long}</dd></>}
      {context !== undefined && <><dt>Contexto</dt><dd>{percent(context)}</dd></>}
      {windows.map(([key, label]) => <React.Fragment key={key}><dt>{label}</dt><dd>{percent(usage.limit!.windows![key].utilization!)} usado</dd></React.Fragment>)}
    </dl>}
  </div>;
}
