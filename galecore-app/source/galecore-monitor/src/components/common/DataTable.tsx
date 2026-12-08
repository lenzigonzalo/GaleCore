import React from 'react';
import './ui.css';

/**
 * Tabla común (guía §6.1, §7.2, §10): comparar muchas entidades por atributos. Encabezado fijo, cifras a la derecha
 * con ancho estable, scroll propio (nunca de la página). Con `onSelect` cada fila se elige con clic, Enter o
 * Espacio y la elegida queda marcada (tinte + marca turquesa). `compact` para listas largas (§5). Un faltante se
 * muestra «—» atenuado, no cero.
 */
export interface Column<R> { key: string; header: string; numeric?: boolean; render?: (row: R) => React.ReactNode }

export function DataTable<R>({ columns, rows, rowKey, selected, onSelect, compact, label }: {
  columns: Column<R>[]; rows: R[]; rowKey: (row: R) => string; selected?: string | null;
  onSelect?: (key: string, row: R) => void; compact?: boolean; label: string;
}) {
  const cell = (c: Column<R>, r: R) => {
    const v = c.render ? c.render(r) : (r as Record<string, unknown>)[c.key];
    return v == null || v === '' ? <span className="missing">—</span> : v as React.ReactNode;
  };
  return <div className="ui-table-wrap">
    <table className={'ui-table' + (compact ? ' compact' : '')} aria-label={label}>
      <thead><tr>{columns.map(c => <th key={c.key} className={c.numeric ? 'num' : undefined} scope="col">{c.header}</th>)}</tr></thead>
      <tbody>{rows.map(r => {
        const k = rowKey(r), on = selected === k;
        const pick = onSelect ? () => onSelect(k, r) : undefined;
        return <tr key={k} aria-selected={onSelect ? on : undefined} tabIndex={onSelect ? 0 : undefined} onClick={pick}
          onKeyDown={pick && (e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } })}>
          {columns.map(c => <td key={c.key} className={c.numeric ? 'num' : undefined}>{cell(c, r)}</td>)}
        </tr>;
      })}</tbody>
    </table>
  </div>;
}
