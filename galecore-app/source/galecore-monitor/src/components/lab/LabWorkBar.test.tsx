import React, { useRef } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LabOpenMenu } from './LabOpenMenu';
import { applyBoard, fetchBoardLibrary, labRequest } from '../../api/lab';

jest.mock('../../api/lab', () => ({ labRequest: jest.fn(), fetchBoardLibrary: jest.fn(), applyBoard: jest.fn() }));
const request = labRequest as jest.Mock;
const templates = [{ key: 'gamma', label: 'Gamma de un símbolo', pieces: ['velas'] },   // sin title: sólo para ＋ Pieza
  { key: 'macro-global', label: 'Macro global', title: 'Macro global', pieces: ['macro-numeros', 'macro-riesgo'] },
  { key: 'metricas', label: 'Métricas de un símbolo', title: 'Métricas de {symbol}', needs_symbol: true, pieces: ['met-mercado'], layout: [{ id: 'met-mercado-{symbol}', x: 0, y: 0, w: 5, h: 2 }] }];
beforeEach(() => {
  jest.resetAllMocks(); Element.prototype.scrollIntoView = jest.fn();
  (fetchBoardLibrary as jest.Mock).mockResolvedValue({ groups: [], templates });
  (applyBoard as jest.Mock).mockResolvedValue({ ok: true, applied: [{ i: 0 }], failed: [] });
});

const state = { chats: [{ id: 'c1', project: 'p', title: 'Idea sobre NVDA', createdAt: '2026-11-01T10:00:00Z' }, { id: 'c2', project: 'otro', title: 'Ajeno' }], projects: [], providers: [] } as any;
function Menu({ onPick, onClose = () => {}, s = state }: { onPick: (t: string, id: string) => void; onClose?: () => void; s?: any }) {
  const anchor = useRef<HTMLButtonElement>(null);
  return <div style={{ position: 'relative' }}><button ref={anchor}>＋</button><LabOpenMenu anchor={anchor} projectId="p" state={s} symbols={['SPY', 'NVDA']} onPick={onPick} onClose={onClose}/></div>;
}
const tree = { tree: [{ name: 'notas', path: 'notas', kind: 'folder', children: [{ name: 'idea.md', path: 'notas/idea.md', kind: 'file' }, { name: 'precios.csv', path: 'notas/precios.csv', kind: 'file' }, { name: 'config.json', path: 'notas/config.json', kind: 'file' }, { name: 'calc.py', path: 'notas/calc.py', kind: 'file' }, { name: 'tablero.html', path: 'tablero.html', kind: 'file' }] }] };
const overview = { project: 'p', boards: [{ path: 'tableros/nvda.html', name: 'nvda.html', modified: '2026-11-01T10:00:00Z' }], agents: [], strategies: [], files: [], chats: [] };
/** Responde por ruta: el árbol de archivos y el overview del proyecto (de donde salen los tableros). */
const serve = () => request.mockImplementation(async (path: string) => path.endsWith('/overview') ? overview : tree);

test('＋ Abrir: muestra sólo recursos del proyecto, filtra por tipo y se navega con flechas y Enter', async () => {
  serve();
  const pick = jest.fn();
  render(<Menu onPick={pick}/>);
  expect(screen.getByRole('combobox', { name: 'Buscar para abrir' })).toHaveFocus();
  expect(await screen.findByRole('option', { name: /idea\.md/ })).toBeInTheDocument();
  expect(screen.queryByRole('option', { name: /Ajeno/ })).not.toBeInTheDocument();   // chat de otro proyecto
  fireEvent.click(screen.getByRole('button', { name: 'Gráficos' }));
  expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual(['SPYGráfico', 'NVDAGráfico']);
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' });
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
  expect(pick).toHaveBeenCalledWith('chart', 'NVDA');
});

test('＋ Abrir: lo tipeado que parece símbolo ofrece abrir ese gráfico; sin coincidencias lo dice', async () => {
  serve();
  const pick = jest.fn();
  render(<Menu onPick={pick}/>);
  await screen.findByRole('option', { name: /idea\.md/ });
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'xyz' } });
  fireEvent.click(await screen.findByRole('option', { name: /Abrir gráfico de XYZ/ }));
  expect(pick).toHaveBeenCalledWith('chart', 'XYZ');
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'no existe nada así' } });
  expect(await screen.findByText('Sin resultados')).toBeInTheDocument();
});

test('＋ Abrir: una fuente caída no se confunde con «sin resultados» y se puede reintentar', async () => {
  request.mockImplementation(async (path: string) => { if (path.endsWith('/overview')) return overview; throw new Error('caído'); });
  render(<Menu onPick={() => {}}/>);
  expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo consultar Documentos');
  expect(screen.queryByText('Sin resultados')).not.toBeInTheDocument();
  request.mockImplementation(async (path: string) => path.endsWith('/overview') ? overview : tree);
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByRole('option', { name: /idea\.md/ })).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
});

test('＋ Abrir: Escape cierra', async () => {
  serve();
  const close = jest.fn();
  render(<Menu onPick={() => {}} onClose={close}/>);
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' });
  expect(close).toHaveBeenCalled();
  await screen.findByRole('option', { name: /idea\.md/ });
});

test('＋ Abrir: «Documentos» muestra sólo lo que se lee (md, txt, csv); json, py y html quedan en el explorador', async () => {
  serve();
  render(<Menu onPick={() => {}}/>);
  await screen.findByRole('option', { name: /idea\.md/ });
  fireEvent.click(screen.getByRole('button', { name: 'Documentos' }));
  const names = screen.getAllByRole('option').map(o => o.textContent);
  expect(names.some(n => /idea\.md/.test(n!))).toBe(true);
  expect(names.some(n => /precios\.csv/.test(n!))).toBe(true);
  expect(names.some(n => /Archivos del proyecto/.test(n!))).toBe(true);
  expect(names.some(n => /config\.json|calc\.py|tablero\.html/.test(n!))).toBe(false);
});

test('＋ Abrir: «Tableros» lista los tableros del overview y se abren como pestaña board', async () => {
  serve();
  const pick = jest.fn();
  render(<Menu onPick={pick}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Tableros' }));
  fireEvent.click(await screen.findByRole('option', { name: /nvda/ }));
  expect(pick).toHaveBeenCalledWith('board', 'tableros/nvda.html');
});

test('＋ Abrir › Tableros: una plantilla crea el tablero en el proyecto (con título) y lo abre; la de símbolo lo pide', async () => {
  serve();
  const pick = jest.fn();
  render(<Menu onPick={pick}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Tableros' }));
  expect(screen.queryByRole('option', { name: /Gamma de un símbolo/ })).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole('option', { name: /Macro global.*Plantilla/ }));
  await waitFor(() => expect(pick).toHaveBeenCalledWith('board', 'files/macro-global.board.json'));
  expect(applyBoard).toHaveBeenCalledWith('p', 'macro-global', [{ op: 'add_library', key: 'macro-numeros' }, { op: 'add_library', key: 'macro-riesgo' }], 'Macro global');

  fireEvent.click(screen.getByRole('option', { name: /Métricas de un símbolo/ }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Símbolo' }), { target: { value: 'qqq' } });
  fireEvent.click(screen.getByRole('button', { name: 'Crear' }));
  await waitFor(() => expect(pick).toHaveBeenLastCalledWith('board', 'files/metricas-de-qqq.board.json'));
  expect(applyBoard).toHaveBeenLastCalledWith('p', 'metricas-de-qqq', [{ op: 'add_library', key: 'met-mercado', symbol: 'QQQ' },
    { op: 'layout', items: [{ id: 'met-mercado-qqq', x: 0, y: 0, w: 5, h: 2 }] }], 'Métricas de QQQ');
});

test('＋ Abrir › Tableros: si no entró ninguna pieza, no abre nada y dice por qué', async () => {
  serve();
  (applyBoard as jest.Mock).mockResolvedValue({ ok: false, applied: [], failed: [{ i: 0, op: 'add_library', error: 'api_error', message: 'GaleCore no respondió' }] });
  const pick = jest.fn();
  render(<Menu onPick={pick}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Tableros' }));
  fireEvent.click(await screen.findByRole('option', { name: /Macro global/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent('GaleCore no respondió');
  expect(pick).not.toHaveBeenCalled();
});
