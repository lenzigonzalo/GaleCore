import React, { useEffect, useRef, useState } from 'react';

// Pieza «vega» del tablero (WS-0107): el modelo escribe un gráfico de Vega-Lite sin datos; el monitor le pone las
// respuestas de GaleCore como `datasets` (main = la fuente principal, y cada fuente extra con su nombre) y lo dibuja.
// Vega se carga sólo cuando hay una pieza así.

const PALETTE = ['#19d3c5', '#a78bfa', '#f5a524', '#3ecf8e', '#ed6666', '#60a5fa', '#f472b6', '#9a9a9a'];
const ROOTS_WITH_SIZE = ['mark', 'layer'];
// Lo dibuja el monitor desde la receta guardada: sin pedir nada afuera (ni data.url, ni href, ni config de vega-embed
// por usermeta) y con un tope de filas para que un gráfico grande no trabe la pantalla (revisión de Codex, 04/12).
export const MAX_ROWS = 5000;
const DENY = () => Promise.reject(new Error('el gráfico no puede pedir datos de afuera'));
const NO_FETCH = { load: DENY, sanitize: DENY, http: DENY, file: DENY };

const CONFIG = {
  background: 'transparent', font: 'DM Sans, system-ui, sans-serif', padding: 4,
  view: { stroke: 'transparent' },
  axis: { labelColor: '#9a9a9a', titleColor: '#9a9a9a', gridColor: '#262626', domainColor: '#444', tickColor: '#444', labelFontSize: 11, titleFontSize: 11, titleFontWeight: 400, labelFlush: true },
  axisBand: { labelAngle: 0 }, axisX: { labelAngle: 0 },
  legend: { labelColor: '#c8c8c8', titleColor: '#9a9a9a', labelFontSize: 11, titleFontSize: 11, titleFontWeight: 400, orient: 'top', symbolSize: 60 },
  title: { color: '#ececec', fontSize: 13, fontWeight: 500, anchor: 'start' },
  header: { labelColor: '#c8c8c8', titleColor: '#9a9a9a' },
  text: { color: '#ececec' },
  range: { category: PALETTE },
  line: { strokeWidth: 1.8 }, point: { filled: true, size: 30 }, bar: { cornerRadiusEnd: 2 },
  arc: { stroke: '#141414', strokeWidth: 1 },
  mark: { color: PALETTE[0] },
  // Formatos del monitor (dd/mm, hasta 2 decimales; los precios con 2 fijos los pide el spec con «,.2f»): sin esto Vega mezcla «sáb 05» con «sep 13» y muestra 4 decimales.
  // Un gráfico intradiario pone su propio axis.format («%H:%M»).
  axisTemporal: { format: '%d/%m' }, timeFormat: '%d/%m/%Y', numberFormat: ',.2~f',
};
const FORMAT_LOCALE = { decimal: ',', thousands: '.', grouping: [3], currency: ['$ ', ''] };
const TIME_LOCALE = {
  dateTime: '%A, %e de %B de %Y, %X', date: '%d/%m/%Y', time: '%H:%M:%S', periods: ['AM', 'PM'],
  days: ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'], shortDays: ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'],
  months: ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'],
  shortMonths: ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'],
};

/** El spec listo para dibujar: los datos de cada fuente, tamaño del contenedor y el tema del monitor (lo del spec manda). */
export function vegaSpec(spec: Record<string, unknown>, datasets: Record<string, unknown[]>): Record<string, unknown> {
  const fits = ROOTS_WITH_SIZE.some(k => k in spec) && !('facet' in spec) && !('repeat' in spec);
  const { usermeta: _ignored, ...own } = spec;
  const config = { ...CONFIG, ...((own.config as object) || {}) };
  const rows = Object.fromEntries(Object.entries(datasets).map(([k, v]) => [k, Array.isArray(v) ? v.slice(0, MAX_ROWS) : []]));
  return {
    $schema: 'https://vega.github.io/schema/vega-lite/v6.json',
    ...(fits ? { width: 'container', height: 'container', autosize: { type: 'fit', contains: 'padding' } } : {}),
    data: { name: 'main' },   // sin data, la fuente principal
    ...own, config, datasets: rows,
  };
}

export function LabBoardVega({ spec, datasets }: { spec: Record<string, unknown>; datasets: Record<string, unknown[]> }) {
  const el = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let view: { finalize: () => void; resize: () => { runAsync: () => Promise<unknown> } } | null = null, gone = false, ro: ResizeObserver | null = null;
    setError(null);
    import('vega-embed').then(({ default: embed }) => {
      if (gone || !el.current) return;
      return embed(el.current, vegaSpec(spec, datasets) as any, { actions: false, renderer: 'svg', loader: NO_FETCH, formatLocale: FORMAT_LOCALE, timeFormatLocale: TIME_LOCALE } as any).then(res => {
        if (gone) { res.finalize(); return; }
        view = res.view as any;
        ro = new ResizeObserver(() => { view?.resize().runAsync(); });
        if (el.current) ro.observe(el.current);
      });
    }).catch((e: unknown) => { if (!gone) setError(e instanceof Error ? e.message : String(e)); });
    return () => { gone = true; ro?.disconnect(); view?.finalize(); };
  }, [spec, datasets]);
  if (error) return <div className="lb-err" role="alert" title={error.slice(0, 300)}><b>No se pudo dibujar el gráfico</b><span>El gráfico de esta pieza tiene un error.</span><span>Pedile al chat que lo corrija.</span></div>;
  return <div ref={el} className="lb-vega"/>;
}
