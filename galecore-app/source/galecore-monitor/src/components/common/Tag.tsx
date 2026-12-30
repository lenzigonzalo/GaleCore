import React from 'react';
import './ui.css';

/**
 * Etiqueta (guía §3.1): qué es algo, de un vistazo. Siempre con texto y con un color fijo por significado; no es un botón ni un estado del
 * sistema (`Status`). Dirección: `up`, `down`, `range`, `move`. `best`: el criterio en que gana. `limit`: algo que no se puede hacer.
 * `order`: algo en marcha. `plain`: el resto. Como mucho dos por fila.
 */
export type TagKind = 'up' | 'down' | 'range' | 'move' | 'best' | 'limit' | 'order' | 'plain';

export function Tag({ kind = 'plain', title, children }: { kind?: TagKind; title?: string; children: React.ReactNode }) {
  return <span className={'ui-tag ' + kind} title={title}>{children}</span>;
}
