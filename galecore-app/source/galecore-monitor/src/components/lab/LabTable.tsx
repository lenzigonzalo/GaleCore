import React, { useMemo } from 'react';

export const isSheetFile = (p: string) => /\.(csv|tsv)$/i.test(p);
const LIMIT = 2000;

/** Parte un .csv/.tsv en filas (comillas dobles, saltos de línea dentro de comillas). Sin librerías: es sólo para leer. */
export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  const body = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quoted) {
      if (c === '"') { if (body[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === delimiter) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && body[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim()));
}
const NUMERIC = /^[-+−]?[$€]?\s?\d[\d.,\s]*%?$/;
export const isNumeric = (v: string) => NUMERIC.test(v.trim());

/** Planilla en modo lectura: encabezado fijo, números a la derecha con cifras tabulares y desplazamiento propio. */
export function LabTable({ text, path }: { text: string; path: string }) {
  const rows = useMemo(() => parseDelimited(text, /\.tsv$/i.test(path) ? '\t' : ','), [text, path]);
  if (!rows.length) return <p className="lab-mapa-empty" role="status">El archivo está vacío.</p>;
  const [head, ...rest] = rows, body = rest.slice(0, LIMIT);
  const width = Math.max(...rows.map(r => r.length));
  const numeric = Array.from({ length: width }, (_, i) => { const values = body.map(r => r[i] ?? '').filter(v => v.trim()); return values.length > 0 && values.every(isNumeric); });
  return <div className="wt-table-wrap">
    <table className="wt-table" aria-label={'Tabla ' + (path.split('/').pop() || path)}>
      <thead><tr>{Array.from({ length: width }, (_, i) => <th key={i} scope="col" className={numeric[i] ? 'num' : ''}>{head[i] ?? ''}</th>)}</tr></thead>
      <tbody>{body.map((r, y) => <tr key={y}>{Array.from({ length: width }, (_, i) => <td key={i} className={numeric[i] ? 'num' : ''}>{r[i] ?? ''}</td>)}</tr>)}</tbody>
    </table>
    {rest.length > LIMIT && <p className="wt-table-note" role="status">Se muestran las primeras {LIMIT} de {rest.length} filas.</p>}
  </div>;
}
