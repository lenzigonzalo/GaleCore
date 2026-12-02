import React, { useEffect, useState } from 'react';
import { labRequest } from '../../api/lab';
import { LabMarkdown } from './LabMarkdown';
import { LabFilePreview, isHtmlFile, isImageFile } from './LabFilePreview';
import { LabTable, isSheetFile } from './LabTable';
import './LabMapa.css';

/** Archivo del proyecto en modo lectura, en su propia pestaña (WS-0067, WS-0107): .md renderizado, planillas como tabla, imágenes y tableros .html a todo el ancho. Edición y árbol siguen en la vista Archivos. */
export function LabFilePanel({ projectId, folder, path, board = false, onOpen }: {
  projectId: string; folder: string; path: string; board?: boolean; onOpen: (path: string) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true; setText(null); setError('');
    if (isImageFile(path)) return () => { live = false; };
    labRequest<{ text: string }>('/workspaces/' + encodeURIComponent(projectId) + '/files?path=' + encodeURIComponent(path))
      .then(f => { if (live) setText(f.text); })
      .catch(e => { if (live) setError(e instanceof Error ? e.message : 'No se pudo abrir el archivo.'); });
    return () => { live = false; };
  }, [projectId, path]);
  const name = path.split('/').pop() || path;
  return <aside className={'lab-mapa lab-file-panel' + (board ? ' wt-board' : '')} aria-label={(board ? 'Tablero ' : 'Archivo ') + name}>
    {!board && <header>
      <div><h2 title={path}>{name}</h2><span>{path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : 'Raíz del proyecto'}</span></div>
    </header>}
    {isImageFile(path) ? <LabFilePreview projectId={projectId} path={path} />
      : error ? <p className="lab-mapa-empty" role="alert">{error}</p>
      : text === null ? <p className="lab-mapa-empty" role="status">Abriendo…</p>
      : board || isHtmlFile(path) ? (board ? <iframe className="lab-file-frame wt-board-frame" title={'Tablero ' + name} sandbox="allow-scripts allow-popups" srcDoc={text} /> : <LabFilePreview projectId={projectId} path={path} text={text} />)
      : isSheetFile(path) ? <LabTable text={text} path={path} />
      : /\.md$/i.test(path) ? <div className="lab-file-panel-body"><LabMarkdown text={text} files={{ folder, open: onOpen }} /></div>
      : <pre className="lab-file-panel-body lab-file-panel-raw">{text}</pre>}
  </aside>;
}
