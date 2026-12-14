import React, { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { Button } from './Button';
import { MenuButton } from './ContextMenu';
import { HelpTip } from './HelpTip';
import { RefChip } from './RefChip';
import { Segmented } from './Segmented';
import { ChoiceChips } from './ChoiceChips';
import { Switch } from './Switch';
import { Status } from './Status';
import { FigureStrip } from './FigureStrip';
import { DataTable } from './DataTable';

test('botón pendiente: bloquea el doble envío y avisa que está trabajando', () => {
  const click = jest.fn();
  render(<Button variant="primary" pending onClick={click}>Guardar</Button>);
  const b = screen.getByRole('button', { name: 'Guardar' });
  fireEvent.click(b);
  expect(click).not.toHaveBeenCalled();
  expect(b).toHaveAttribute('aria-busy', 'true');
  expect(b).toBeDisabled();
});

test('menú «⋯»: abre, se recorre con flechas, ejecuta y cierra; Escape cierra y devuelve el foco', () => {
  const rename = jest.fn(), remove = jest.fn();
  render(<MenuButton label="Acciones" items={[{ label: 'Renombrar', onSelect: rename }, 'separator', { label: 'Eliminar', danger: true, onSelect: remove }]}/>);
  const trigger = screen.getByRole('button', { name: 'Acciones' });
  fireEvent.click(trigger);
  const menu = screen.getByRole('menu', { name: 'Acciones' });
  expect(screen.getByRole('menuitem', { name: 'Renombrar' })).toHaveFocus();
  fireEvent.keyDown(menu, { key: 'ArrowDown' });
  expect(screen.getByRole('menuitem', { name: 'Eliminar' })).toHaveFocus();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Renombrar' }));
  expect(rename).toHaveBeenCalledTimes(1);
  expect(remove).not.toHaveBeenCalled();
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  fireEvent.click(trigger);                                   // abierto: tocar «⋯» de nuevo lo cierra (no lo reabre)
  fireEvent.mouseDown(trigger); fireEvent.click(trigger);
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
});

test('ayuda «?»: se abre con clic, cierra con clic afuera y con Escape', () => {
  render(<><p>afuera</p>Máxima caída <HelpTip term="Máxima caída">Mayor descenso desde un máximo previo.</HelpTip></>);
  const help = screen.getByRole('button', { name: 'Ayuda: Máxima caída' });
  fireEvent.click(help);
  expect(screen.getByRole('dialog', { name: 'Máxima caída' })).toHaveTextContent('Mayor descenso');
  fireEvent.mouseDown(screen.getByText('afuera'));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(help);
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('chip de referencia: abre la entidad y se puede quitar', () => {
  const open = jest.fn(), remove = jest.fn();
  render(<RefChip kind="tablero" label="Gamma de SPY" onOpen={open} onRemove={remove}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Gamma de SPY' }));
  fireEvent.click(screen.getByRole('button', { name: 'Quitar Gamma de SPY' }));
  expect(open).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenCalledTimes(1);
});

test('segmentado: flechas cambian la opción y saltean la deshabilitada', () => {
  function Host() {
    const [v, setV] = useState<'a' | 'b' | 'c'>('a');
    return <Segmented label="Intervalo" value={v} onChange={setV} options={[{ value: 'a', label: '5m' }, { value: 'b', label: '1h', disabled: 'sin datos' }, { value: 'c', label: '1D' }]}/>;
  }
  render(<Host/>);
  fireEvent.keyDown(screen.getByRole('radiogroup', { name: 'Intervalo' }), { key: 'ArrowRight' });
  expect(screen.getByRole('radio', { name: '1D' })).toHaveAttribute('aria-checked', 'true');
  expect(screen.getByRole('radio', { name: '1h' })).toBeDisabled();
});

test('interruptor: muestra el estado confirmado y no acepta clics mientras está pendiente', () => {
  const change = jest.fn();
  const { rerender } = render(<Switch label="Avisos" checked={false} onChange={change}/>);
  fireEvent.click(screen.getByRole('switch', { name: 'Avisos' }));
  expect(change).toHaveBeenCalledWith(true);
  rerender(<Switch label="Avisos" checked={false} pending onChange={change}/>);
  fireEvent.click(screen.getByRole('switch', { name: 'Avisos' }));
  expect(change).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'false');
});

test('estado y franja de cifras: texto con el color, faltante como «—» y no como cero', () => {
  render(<><Status tone="error">Sin conexión</Status>
    <FigureStrip figures={[{ label: 'Patrimonio', value: '128.460,25 USD', delta: '+0,68 %', main: true }, { label: 'Margen', missing: 'No informado' }]}/></>);
  expect(screen.getByText('Sin conexión')).toHaveClass('ui-status', 'error');
  expect(screen.getByText('+0,68 %')).toHaveClass('pos');
  expect(screen.getByText('—')).toHaveAttribute('title', 'No informado');
});

test('tabla: la fila se elige con clic o con Enter y queda marcada; el faltante es «—»', () => {
  const pick = jest.fn();
  const rows = [{ id: 'a', n: 'SPY', p: 1 }, { id: 'b', n: 'QQQ', p: null }];
  const { rerender } = render(<DataTable label="Pos" rows={rows} rowKey={r => r.id} onSelect={pick} columns={[{ key: 'n', header: 'Instrumento' }, { key: 'p', header: 'Precio', numeric: true }]}/>);
  fireEvent.click(screen.getByText('SPY'));
  fireEvent.keyDown(screen.getByText('QQQ').closest('tr')!, { key: 'Enter' });
  expect(pick.mock.calls.map(c => c[0])).toEqual(['a', 'b']);
  rerender(<DataTable label="Pos" rows={rows} rowKey={r => r.id} selected="b" onSelect={pick} columns={[{ key: 'n', header: 'Instrumento' }, { key: 'p', header: 'Precio', numeric: true }]}/>);
  expect(screen.getByText('QQQ').closest('tr')).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByText('—')).toHaveClass('missing');
});

test('selección múltiple: cada tarjeta se marca y desmarca con su estado a la vista', () => {
  function Host() {
    const [v, setV] = useState<string[]>(['opciones']);
    const toggle = (x: string) => setV(v.includes(x) ? v.filter(y => y !== x) : [...v, x]);
    return <ChoiceChips label="Instrumentos" selected={v} onToggle={toggle} options={[{ value: 'opciones', label: 'Opciones' }, { value: 'etf', label: 'ETF' }]}/>;
  }
  render(<Host/>);
  expect(screen.getByRole('group', { name: 'Instrumentos' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'ETF' }));
  fireEvent.click(screen.getByRole('button', { name: 'Opciones' }));
  expect(screen.getByRole('button', { name: 'ETF' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button', { name: 'Opciones' })).toHaveAttribute('aria-pressed', 'false');
});

test('tarjetas: mientras guarda no aceptan clics y conservan el foco', () => {
  const toggle = jest.fn();
  render(<ChoiceChips label="Mercados" selected={[]} onToggle={toggle} disabled options={[{ value: 'cboe', label: 'Cboe' }]}/>);
  const b = screen.getByRole('button', { name: 'Cboe' });
  b.focus();
  fireEvent.click(b);
  expect(toggle).not.toHaveBeenCalled();
  expect(b).toHaveAttribute('aria-disabled', 'true');
  expect(b).toHaveFocus();
});

test('tarjetas: la ayuda la lee el lector de pantalla como descripción', () => {
  render(<ChoiceChips label="Mercados" selected={[]} onToggle={() => {}} options={[{ value: 'cboe', label: 'Cboe', hint: 'Opciones sobre índices y ETF' }, { value: 'cme', label: 'CME' }]}/>);
  expect(screen.getByRole('button', { name: 'Cboe' })).toHaveAccessibleDescription('Opciones sobre índices y ETF');
  expect(screen.getByRole('button', { name: 'CME' })).not.toHaveAttribute('aria-describedby');
});
