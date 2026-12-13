import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { labRequest } from '../../api/lab';
import { LabMarkdown } from './LabMarkdown';
import { LabFilePreview, isHtmlFile, isImageFile } from './LabFilePreview';
import { LabTable, isSheetFile } from './LabTable';
import { LabBoard } from './LabBoard';
import { useOfferRefs, visto } from './chatRefs';
import type { MarketProps } from './LabWork';
import './LabMapa.css';

/** Archivo del proyecto en modo lectura, en su propia pestaña (WS-0067, WS-0107): .md renderizado, planillas como tabla, imágenes y tableros .html a todo el ancho. Edición y árbol siguen en la vista Archivos. */
export const isBoardRecipe = (path: string) => /\.board\.json$/i.test(path);

export function LabFilePanel({ projectId, folder, path, board = false, onOpen, turns = 0, market, chats, onOpenChat, onTitle }: {
  projectId: string; folder: string; path: string; board?: boolean; onOpen: (path: string) => void;
  /** Tablero como receta (.board.json): el socket para los precios en vivo, los chats del proyecto (el chip del que salió) y el título leído. */
  market?: MarketProps; chats?: { id: string; title: string }[]; onOpenChat?: (id: string) => void; onTitle?: (path: string, title: string) => void;
  /** Cuántos turnos de chat del proyecto terminaron: cada vez que cambia, el archivo se vuelve a leer (el chat pudo modificarlo). */ turns?: number;
}) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState('');
  const url = '/workspaces/' + encodeURIComponent(projectId) + '/files?path=' + encodeURIComponent(path);
  // Contexto del chat (WS-0129): el documento abierto viaja como ruta; el motor lo lee y, si se le pide, lo edita.
  useOfferRefs('archivo:' + projectId + '/' + path, board || isImageFile(path) ? [] : [{ id: `documento:${projectId}/${path}`, kind: 'documento',
    label: path.split('/').pop() || path, at: visto(), summary: `archivo del proyecto ${projectId}: ${path} (ruta dentro de la carpeta del proyecto)`,
    tools: [`leer ${path}`] }]);
  useEffect(() => {
    let live = true; setText(null); setError('');
    if (isImageFile(path)) return () => { live = false; };
    labRequest<{ text: string }>(url)
      .then(f => { if (live) setText(f.text); })
      .catch(e => { if (live) setError(e instanceof Error ? e.message : 'No se pudo abrir el archivo.'); });
    return () => { live = false; };
  }, [url, path]);
  /** Vuelve a leer sin vaciar la vista: si el contenido es el mismo no se mueve nada. */
  const reload = useCallback(() => {
    if (isImageFile(path)) return;
    labRequest<{ text: string }>(url).then(f => setText(f.text)).catch(() => undefined);
  }, [url, path]);
  const [seen, setSeen] = useState(turns);
  useEffect(() => { if (turns !== seen) { setSeen(turns); reload(); } }, [turns, seen, reload]);
  const name = path.split('/').pop() || path;
  const recipe = isBoardRecipe(path);
  const refresh = !isImageFile(path) && !recipe && <button type="button" className="lab-file-reload" aria-label="Recargar" title="Recargar" onClick={reload}><RefreshCw size={15}/></button>;
  return <aside className={'lab-mapa lab-file-panel' + (board ? ' wt-board' : '')} aria-label={(board ? 'Tablero ' : 'Archivo ') + name}>
    {!recipe && <header className={board ? 'lab-file-bar' : undefined}>
      {!board && <div><h2 title={path}>{name}</h2><span>{path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : 'Raíz del proyecto'}</span></div>}
      {refresh}
    </header>}
    {isImageFile(path) ? <LabFilePreview projectId={projectId} path={path} />
      : error ? <p className="lab-mapa-empty" role="alert">{error}</p>
      : text === null ? <p className="lab-mapa-empty" role="status">Abriendo…</p>
      : recipe ? <LabBoard text={text} project={projectId} name={name.replace(/\.board\.json$/i, '')} market={market} chats={chats} onOpenChat={onOpenChat} onReload={reload} onTitle={title => onTitle?.(path, title)}/>
      : board || isHtmlFile(path) ? (board ? <iframe className="lab-file-frame wt-board-frame" title={'Tablero ' + name} sandbox="allow-scripts allow-popups" srcDoc={text} /> : <LabFilePreview projectId={projectId} path={path} text={text} />)
      : isSheetFile(path) ? <LabTable text={text} path={path} />
      : /\.md$/i.test(path) ? <div className="lab-file-panel-body"><LabMarkdown text={text} files={{ folder, open: onOpen }} /></div>
      : <pre className="lab-file-panel-body lab-file-panel-raw">{text}</pre>}
  </aside>;
}
