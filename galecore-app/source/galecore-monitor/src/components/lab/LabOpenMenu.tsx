import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Folder, Plus, Search } from 'lucide-react';
import { applyBoard, BoardTemplate, fetchBoardLibrary, labRequest, WorkspaceFile, WorkspaceState } from '../../api/lab';
import { cachedOverview, loadOverview } from './labOverview';
import { TabType } from './labTabs';
import { TAB_ICON, inside } from './LabTabBar';
import { Overview, stem, whenOf } from './LabProyecto';

export type OpenFilter = 'all' | 'chat' | 'chart' | 'board' | 'doc' | 'agents';
const FILTERS: { id: OpenFilter; label: string }[] = [{ id: 'all', label: 'Todo' }, { id: 'chat', label: 'Chats' }, { id: 'chart', label: 'Gráficos' }, { id: 'board', label: 'Tableros' }, { id: 'doc', label: 'Documentos' }, { id: 'agents', label: 'Agentes' }];
/** Lo que se abre para leer: documentos y planillas. El resto (.json, .py…) se ve desde «Archivos del proyecto». */
export const isReadable = (name: string) => /\.(md|markdown|txt|csv|tsv)$/i.test(name);
interface Item { key: string; kind: OpenFilter; type: TabType; id: string; label: string; context?: string; icon: TabType; template?: BoardTemplate }
type Source<T> = { status: 'loading' | 'ok' | 'error'; items: T[] };
const SYMBOL = /^[A-Za-z][A-Za-z0-9.^-]{0,9}$/;
const slug = (text: string) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'tablero';

const flatten = (nodes: WorkspaceFile[], parent = ''): { path: string; name: string; folder: string }[] =>
  nodes.flatMap(n => n.kind === 'folder' ? flatten(n.children || [], n.path) : n.text === false || !isReadable(n.name) ? [] : [{ path: n.path, name: n.name, folder: parent }]);

/** Selector flotante «Agregar a <proyecto>» (WS-0107): búsqueda, filtros por tipo y lista navegable con el teclado. */
export function LabOpenMenu({ anchor, projectId, title, state, symbols, initialFilter = 'all', onPick, onClose }: {
  anchor: React.RefObject<HTMLElement | null>; projectId: string; /** Encabezado sobre el buscador («Agregar a …»). */ title?: string; state: WorkspaceState | null; symbols: string[]; initialFilter?: OpenFilter;
  onPick: (type: TabType, id: string) => void; onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<OpenFilter>(initialFilter);
  const [cursor, setCursor] = useState(0);
  const [files, setFiles] = useState<Source<{ path: string; name: string; folder: string }>>({ status: 'loading', items: [] });
  const [boards, setBoards] = useState<Source<{ path: string; name: string; modified: string; title?: string }>>({ status: 'loading', items: [] });
  const [templates, setTemplates] = useState<BoardTemplate[]>([]);
  const [asking, setAsking] = useState<BoardTemplate | null>(null);
  const [symbol, setSymbol] = useState('');
  const [making, setMaking] = useState('');
  const [makeError, setMakeError] = useState('');
  const [made, setMade] = useState('');   // tablero armado con piezas que fallaron: se avisa antes de abrirlo
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const loadFiles = useCallback(() => {
    let live = true; setFiles({ status: 'loading', items: [] });
    labRequest<{ tree: WorkspaceFile[] }>('/workspaces/' + encodeURIComponent(projectId) + '/files')
      .then(r => { if (live) setFiles({ status: 'ok', items: flatten(r.tree || []) }); }).catch(() => { if (live) setFiles({ status: 'error', items: [] }); });
    return () => { live = false; };
  }, [projectId]);
  const loadBoards = useCallback(() => {
    let live = true; const last = cachedOverview<Overview>(projectId);
    setBoards(last ? { status: 'ok', items: last.boards ?? [] } : { status: 'loading', items: [] });
    loadOverview<Overview>(projectId)
      .then(r => { if (live) setBoards({ status: 'ok', items: r.boards ?? [] }); }).catch(() => { if (live) setBoards({ status: 'error', items: [] }); });
    return () => { live = false; };
  }, [projectId]);
  useEffect(() => loadFiles(), [loadFiles]);
  useEffect(() => loadBoards(), [loadBoards]);
  // §9: plantillas de tablero (Macro global, Argentina, Métricas…); se leen sólo al buscar o al mirar Tableros (el harness tarda ~1 s).
  const wantTemplates = filter === 'board' || !!query.trim();
  useEffect(() => {
    if (!wantTemplates || templates.length) return;
    let live = true;
    fetchBoardLibrary(projectId).then(l => { if (live) setTemplates((l.templates || []).filter(t => t.title)); }).catch(() => {});
    return () => { live = false; };
  }, [wantTemplates, templates.length, projectId]);
  /** Crea el tablero de la plantilla en el proyecto (nombre libre a partir del título) con sus piezas, y lo abre. */
  const make = async (t: BoardTemplate, sym: string) => {
    const title = (t.title || t.label).replace(/\{symbol\}/g, sym);
    // con la lista todavía cargando, se pide ahora: un nombre repetido pisaría el título de un tablero que ya existe
    const list = boards.status === 'ok' ? boards.items : (await loadOverview<Overview>(projectId).catch(() => null))?.boards ?? [];
    const taken = new Set(list.map(b => stem(b.name)));
    let name = slug(title);
    for (let n = 2; taken.has(name); n++) name = slug(title) + '-' + n;
    setMaking(title); setMakeError('');
    try {
      const ops: Record<string, unknown>[] = t.pieces.map(key => ({ op: 'add_library', key, ...(t.needs_symbol ? { symbol: sym } : {}) }));
      if (t.layout?.length) ops.push({ op: 'layout', items: t.layout.map(i => ({ ...i, id: i.id.replace(/\{symbol\}/g, sym).toLowerCase() })) });   // el orden de la página
      const res = await applyBoard(projectId, name, ops, title);
      if (!res.applied?.length) { setMakeError(res.failed?.[0]?.message || 'No se pudo armar el tablero.'); setMaking(''); return; }
      setMaking('');
      if (res.failed?.length) {
        const pieces = res.failed.filter(f => f.op !== 'layout').length;
        setMakeError((pieces ? `Faltan ${pieces} de ${t.pieces.length} piezas` : 'No se pudo ordenar como la página') + ': ' + (res.failed[0].message || 'GaleCore no respondió.'));
        setMade(name); return;
      }
      setAsking(null);
      onPick('board', 'files/' + name + '.board.json');
    } catch (e) { setMakeError(e instanceof Error ? e.message : 'No se pudo armar el tablero.'); setMaking(''); }
  };
  const choose = (it: Item) => {
    if (making) return;
    if (!it.template) { onPick(it.type, it.id); return; }
    if (it.template.needs_symbol) { setAsking(it.template); setSymbol(''); setMakeError(''); } else void make(it.template, '');
  };
  useEffect(() => { input.current?.focus(); }, []);
  // Anclado al botón ＋ del proyecto (en coordenadas del panel, que está posicionado), sin salirse del panel.
  useEffect(() => {
    const place = () => {
      const a = anchor.current as HTMLElement | null, host = a?.offsetParent as HTMLElement | null; if (!a || !host) return;
      const r = a.getBoundingClientRect(), p = inside(host, r.left, r.bottom);
      setPos({ left: Math.max(8, Math.min(p.x, host.clientWidth - 388)), top: p.y + 6 });
    };
    place(); window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [anchor]);
  useEffect(() => {
    const down = (e: PointerEvent) => { const t = e.target as Node; if (!box.current?.contains(t) && !anchor.current?.contains(t)) onClose(); };
    window.addEventListener('pointerdown', down);
    return () => window.removeEventListener('pointerdown', down);
  }, [anchor, onClose]);

  const q = query.trim().toLowerCase();
  const chats = state ? state.chats.filter(c => c.project === projectId) : null;
  const items = useMemo(() => {
    const out: Item[] = [];
    const match = (...s: (string | undefined)[]) => !q || s.some(x => x?.toLowerCase().includes(q));
    if (match('chat nuevo', 'nuevo')) out.push({ key: 'newchat', kind: 'chat', type: 'chat', id: '', label: 'Chat nuevo', context: 'Conversación en blanco', icon: 'chat' });
    (chats || []).filter(c => match(c.title)).forEach(c => out.push({ key: 'c:' + c.id, kind: 'chat', type: 'chat', id: c.id, label: c.title || 'Sin título', context: whenOf(c.createdAt), icon: 'chat' }));
    const upper = query.trim().toUpperCase();
    symbols.filter(s => match(s)).forEach(s => out.push({ key: 's:' + s, kind: 'chart', type: 'chart', id: s, label: s, context: 'Gráfico', icon: 'chart' }));
    if (q && SYMBOL.test(query.trim()) && !symbols.includes(upper)) out.push({ key: 's:' + upper, kind: 'chart', type: 'chart', id: upper, label: 'Abrir gráfico de ' + upper, context: 'Gráfico', icon: 'chart' });
    boards.items.filter(b => match(b.title || stem(b.name), b.path, 'tablero')).forEach(b => out.push({ key: 'b:' + b.path, kind: 'board', type: 'board', id: b.path, label: b.title || stem(b.name), context: 'Tablero · ' + whenOf(b.modified), icon: 'board' }));
    templates.filter(t => match(t.label, 'plantilla', 'tablero')).forEach(t => out.push({ key: 't:' + t.key, kind: 'board', type: 'board', id: '', label: t.label, context: 'Plantilla · tablero nuevo', icon: 'board', template: t }));
    if (match('archivos del proyecto', 'explorador')) out.push({ key: 'files', kind: 'doc', type: 'files', id: 'files', label: 'Archivos del proyecto', context: 'Explorador', icon: 'files' });
    files.items.filter(f => match(f.name, f.path)).forEach(f => out.push({ key: 'f:' + f.path, kind: 'doc', type: 'file', id: f.path, label: f.name, context: f.folder || 'Raíz', icon: 'file' }));
    if (match('agentes', 'agente')) out.push({ key: 'agents', kind: 'agents', type: 'agents', id: 'agents', label: 'Agentes', context: 'Fichas e historial', icon: 'agents' });
    return out.filter(i => filter === 'all' || i.kind === filter);
  }, [q, query, filter, chats, symbols, files.items, boards.items, templates]);
  // Sin búsqueda, «Todo» no vuelca cientos de archivos: unos cuantos de cada tipo.
  const shown = useMemo(() => { if (q || filter !== 'all') return items.slice(0, 60); const n: Record<string, number> = {}; return items.filter(i => (n[i.kind] = (n[i.kind] || 0) + 1) <= 8); }, [items, q, filter]);
  useEffect(() => { setCursor(0); }, [q, filter]);
  useEffect(() => { document.getElementById('wt-opt-' + cursor)?.scrollIntoView?.({ block: 'nearest' }); }, [cursor]);

  const failed: string[] = [];
  if (!state && (filter === 'all' || filter === 'chat')) failed.push('Chats');
  if (files.status === 'error' && (filter === 'all' || filter === 'doc')) failed.push('Documentos');
  if (boards.status === 'error' && (filter === 'all' || filter === 'board')) failed.push('Tableros');
  const loading = (files.status === 'loading' && (filter === 'all' || filter === 'doc')) || (boards.status === 'loading' && filter === 'board');
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setCursor(c => shown.length ? (c + 1) % shown.length : 0); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setCursor(c => shown.length ? (c + shown.length - 1) % shown.length : 0); }
    else if (e.key === 'Enter' && shown[cursor]) { e.preventDefault(); choose(shown[cursor]); }
  };
  const sym = symbol.trim().toUpperCase();
  if (asking || making || made) return <div ref={box} className="wt-open" role="dialog" aria-label="Tablero desde plantilla" style={{ left: pos.left, top: pos.top }}
    onKeyDown={e => { if (e.key === 'Escape' && !making) { e.preventDefault(); e.stopPropagation(); setAsking(null); } }}>
    <div className="wt-open-head">{making ? 'Armando «' + making + '»…' : made ? 'Tablero incompleto' : asking!.label}</div>
    {asking && !making && !made && <form className="wt-open-symbol" onSubmit={e => { e.preventDefault(); if (SYMBOL.test(sym)) void make(asking, sym); else setMakeError('Escribí un símbolo, p. ej. SPY.'); }}>
      <input autoFocus aria-label="Símbolo" placeholder="Símbolo (SPY, QQQ…)" value={symbol} onChange={e => setSymbol(e.target.value)}/>
      <button type="submit" className="wt-btn">Crear</button>
      <button type="button" className="wt-btn" onClick={() => setAsking(null)}>Volver</button>
    </form>}
    {making && <p className="wt-open-empty" role="status">GaleCore valida cada pieza; tarda unos segundos.</p>}
    {makeError && <p className="wt-open-fail" role="alert">{makeError}</p>}
    {made && <div className="wt-open-symbol"><button type="button" className="wt-btn" onClick={() => onPick('board', 'files/' + made + '.board.json')}>Abrir igual</button></div>}
  </div>;
  return <div ref={box} className="wt-open" role="dialog" aria-label="Abrir" style={{ left: pos.left, top: pos.top }} onKeyDown={keys}>
    {makeError && <p className="wt-open-fail" role="alert">{makeError}</p>}
    {title && <div className="wt-open-head">{title}</div>}
    <div className="wt-open-search"><Search size={15}/><input ref={input} role="combobox" aria-expanded="true" aria-controls="wt-open-list" aria-activedescendant={shown.length ? 'wt-opt-' + cursor : undefined} aria-label="Buscar para abrir" placeholder="Buscar chats, gráficos, tableros, documentos…" value={query} onChange={e => setQuery(e.target.value)}/></div>
    <div className="wt-open-filters" role="group" aria-label="Filtrar por tipo">{FILTERS.map(f => <button key={f.id} type="button" className={'wt-chip' + (filter === f.id ? ' on' : '')} aria-pressed={filter === f.id} onClick={() => { setFilter(f.id); input.current?.focus(); }}>{f.label}</button>)}</div>
    <ul id="wt-open-list" role="listbox" aria-label="Recursos">
      {shown.map((it, i) => { const Icon = TAB_ICON[it.icon]; return <li key={it.key} id={'wt-opt-' + i} role="option" aria-selected={i === cursor} className={i === cursor ? 'on' : ''} onMouseEnter={() => setCursor(i)} onMouseDown={e => e.preventDefault()} onClick={() => choose(it)}>
        <Icon size={15}/><span className="wt-open-name" title={it.label}>{it.label}</span>{it.context && <small title={it.context}>{it.context}</small>}</li>; })}
    </ul>
    {!shown.length && !loading && !failed.length && <p className="wt-open-empty" role="status">Sin resultados</p>}
    {loading && <p className="wt-open-empty" role="status">Leyendo documentos…</p>}
    {failed.map(f => <p key={f} className="wt-open-fail" role="alert">No se pudo consultar {f}.<button type="button" onClick={f === 'Documentos' ? loadFiles : loadBoards}>Reintentar</button></p>)}
  </div>;
}

/** Selector «Abrir proyecto»: los proyectos que no están en la barra, con buscador, y «＋ Proyecto nuevo» al final. */
export function LabProjectPicker({ anchor, pos, projects, onPick, onCreate, onClose }: {
  anchor: React.RefObject<HTMLElement | null>; pos: { left: number; top: number }; projects: { id: string; name: string; color: string }[];
  onPick: (id: string) => void; onCreate: () => void; onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const q = query.trim().toLowerCase();
  const found = projects.filter(p => !q || p.name.toLowerCase().includes(q));
  const last = found.length;   // la fila «＋ Proyecto nuevo»
  useEffect(() => { setCursor(0); }, [q]);
  useEffect(() => {
    const down = (e: PointerEvent) => { const t = e.target as Node; if (!box.current?.contains(t) && !anchor.current?.contains(t)) onClose(); };
    window.addEventListener('pointerdown', down);
    return () => window.removeEventListener('pointerdown', down);
  }, [anchor, onClose]);
  const choose = (i: number) => { if (i === last) onCreate(); else onPick(found[i].id); };
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setCursor(c => (c + 1) % (last + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setCursor(c => (c + last) % (last + 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(cursor); }
  };
  return <div ref={box} className="wt-open" role="dialog" aria-label="Abrir proyecto" style={{ left: pos.left, top: pos.top }} onKeyDown={keys}>
    <div className="wt-open-head">Abrir proyecto</div>
    <div className="wt-open-search"><Search size={15}/><input autoFocus role="combobox" aria-expanded="true" aria-controls="wt-proj-list" aria-label="Buscar proyecto" placeholder="Buscar proyectos…" value={query} onChange={e => setQuery(e.target.value)}/></div>
    <ul id="wt-proj-list" role="listbox" aria-label="Proyectos">
      {found.map((p, i) => <li key={p.id} role="option" aria-selected={i === cursor} className={i === cursor ? 'on' : ''} onMouseEnter={() => setCursor(i)} onMouseDown={e => e.preventDefault()} onClick={() => choose(i)}>
        <Folder size={15} style={{ color: p.color }}/><span className="wt-open-name" title={p.name}>{p.name}</span></li>)}
      <li role="option" aria-selected={cursor === last} className={'wt-open-new' + (cursor === last ? ' on' : '')} onMouseEnter={() => setCursor(last)} onMouseDown={e => e.preventDefault()} onClick={() => choose(last)}><Plus size={15}/><span className="wt-open-name">Proyecto nuevo</span></li>
    </ul>
    {!found.length && <p className="wt-open-empty" role="status">{projects.length ? 'Sin resultados' : 'Todos tus proyectos ya están abiertos'}</p>}
  </div>;
}
