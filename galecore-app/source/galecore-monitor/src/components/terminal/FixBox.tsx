import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import type { Paper } from '../../api/trade';
import { Recovery } from '../trade/PaperRecovery';
import '../trade/Paper.css';
import type { Book } from './useBook';

/** Lo que hay que resolver a mano (destrabar, registrar un cierre de TWS, cargar un precio): un cuadro chico que se abre desde su aviso. */
export function FixBox({ book, paper, onClose }: { book: Book; paper: Paper; onClose: () => void }) {
  useEffect(() => { const on = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); onClose(); } }; document.addEventListener('keydown', on); return () => document.removeEventListener('keydown', on); }, [onClose]);
  return <div className="tm-fix" role="dialog" aria-label="Resolver"><header><b>Resolver</b><button type="button" className="tm-icon" aria-label="Cerrar el cuadro" onClick={onClose}><X size={16}/></button></header>
    <div>{book.error && <p className="dk-warn" role="alert">{book.error}</p>}<Recovery paper={paper} repair={book.repair} error={book.error} disabled={!!book.frozen} busy={book.busy}/></div></div>;
}
