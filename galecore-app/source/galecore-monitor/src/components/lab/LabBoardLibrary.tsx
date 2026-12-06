import React, { useEffect, useState } from 'react';
import { applyBoard, fetchBoardLibrary } from '../../api/lab';
import type { BoardLibrary, BoardLibraryEntry } from '../../api/lab';

// Panel «＋ Pieza» (WS-0107): piezas y plantillas ya hechas de la biblioteca; agregar no llama al modelo (`add_library`).

const GLYPH: Record<string, string> = { candles: '▮', line: '~', numbers: '#', number: '#', table: '≡', list: '≡', gex_profile: '▥' };
const slug = (text: string) => text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
const fill = (text: string, symbol: string) => text.replace(/\{symbol\}/g, symbol);

export function LabBoardLibrary({ project, name, symbol: initial, existing, onClose, onAdded, onAskChat }: {
  project: string; name: string; symbol: string; existing: string[]; onClose: () => void; onAdded: () => void; onAskChat?: () => void;
}) {
  const [lib, setLib] = useState<BoardLibrary | null>(null);
  const [symbol, setSymbol] = useState(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    fetchBoardLibrary(project).then(l => { if (live) setLib(l); }, e => { if (live) setError(e instanceof Error ? e.message : 'No se pudo leer la biblioteca.'); });
    return () => { live = false; };
  }, [project]);

  const sym = symbol.trim().toUpperCase();
  const idOf = (e: BoardLibraryEntry) => slug(fill(e.piece.id, sym));
  const entries = (lib?.groups || []).flatMap(g => g.pieces);
  const isThere = (e: BoardLibraryEntry) => existing.includes(idOf(e));

  const add = async (items: BoardLibraryEntry[]) => {
    if (busy || !items.length) return;
    if (items.some(e => e.needs_symbol) && !sym) { setError('Escribí un símbolo.'); return; }
    setBusy(true); setError('');
    try {
      const res = await applyBoard(project, name, items.map(e => ({ op: 'add_library', key: e.key, ...(e.needs_symbol ? { symbol: sym } : {}) })));
      if (res.failed?.length) setError(res.failed[0].message || 'No se pudo agregar la pieza.');
      if (res.applied?.length || !res.failed?.length) onAdded();
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo agregar la pieza.'); }
    finally { setBusy(false); }
  };
  const template = (keys: string[]) => add(keys.map(k => entries.find(e => e.key === k)).filter((e): e is BoardLibraryEntry => !!e && !isThere(e)));

  return <aside className="lb-lib" aria-label="Agregar una pieza">
    <div className="lb-lib-head"><b>Agregar una pieza</b><button type="button" className="lb-btn" aria-label="Cerrar" onClick={onClose}>×</button></div>
    <label className="lb-lib-sym">Símbolo <input value={symbol} onChange={e => setSymbol(e.target.value)} aria-label="Símbolo"/></label>
    {error && <p className="lb-lib-err" role="alert">{error}</p>}
    <div className="lb-lib-body">
      {lib && <>
        {lib.templates.length > 0 && <><div className="lb-sec">Plantillas</div>
          <div className="lb-tpl">{lib.templates.map(t => <button type="button" key={t.key} onClick={() => template(t.pieces)}>{t.label}<span>{t.pieces.map(k => entries.find(e => e.key === k)?.label).filter(Boolean).join(', ')}</span></button>)}</div></>}
        {lib.groups.map(g => <React.Fragment key={g.key}>
          <div className="lb-sec">{g.label}</div>
          {g.pieces.map(e => isThere(e)
            ? <div key={e.key} className="lb-lit there"><span className="lb-ic">{GLYPH[e.piece.shape || ''] || '▮'}</span><div><b>{e.label}</b><span>{fill(e.what, sym)}</span></div><em>✓</em></div>
            : <button type="button" key={e.key} className="lb-lit" onClick={() => add([e])}><span className="lb-ic">{GLYPH[e.piece.shape || ''] || '▮'}</span><div><b>{e.label}</b><span>{fill(e.what, sym)}</span></div><em>＋</em></button>)}
        </React.Fragment>)}
      </>}
      <div className="lb-sec">¿No está?</div>
      <button type="button" className="lb-lit" onClick={onAskChat || onClose}><span className="lb-ic">✦</span><div><b>Pedíselo al chat</b><span>lo arma; si GaleCore no lo tiene, queda anotado</span></div></button>
    </div>
  </aside>;
}
