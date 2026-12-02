import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { LabUsage, cacheLeft } from './LabUsage';

const minutesAgo = (m: number) => new Date(Date.now() - m * 60000).toISOString();
const limit = { windows: { five_hour: { utilization: 0.07, resetsAt: 1793222400 }, seven_day: { utilization: 0.92 } } };
const button = () => screen.getByRole('button', { name: 'Uso del chat' });
/** El detalle aparece al pasar el mouse o al enfocar (nunca antes). */
const open = () => { expect(screen.queryByRole('group', { name: 'Detalle del uso' })).not.toBeInTheDocument(); fireEvent.mouseEnter(button().parentElement!); return screen.getByRole('group', { name: 'Detalle del uso' }); };

test('el indicador dice cuánto falta para que venza la caché y el detalle trae sólo caché, contexto, sesión y semanal', () => {
  render(<LabUsage usage={{ turns: [{ at: minutesAgo(18), input: 28576, output: 4, cached: 13813, costUsd: 0.06 }], context: { used: 30000, window: 200000 }, limit }} />);
  expect(button().textContent).toBe('42 min');
  expect(button().className).toBe('');                                       // más de 10 min: gris
  const detail = open();
  expect(detail).toHaveTextContent('Cachévence en 42 min');
  expect(detail).toHaveTextContent(/\(\d\d:\d\d\)/);                         // hora a la que vence
  expect(detail).toHaveTextContent('Contexto15 %');
  expect(detail).toHaveTextContent('Sesión actual7 % usado');
  expect(detail).toHaveTextContent('Semanal92 % usado');
  expect(detail).not.toHaveTextContent(/entrada|salida|turno|US\$|renueva|tokens/);
});

test('con 10 minutos o menos pasa a naranja y vencida a rojo, en el indicador y en el detalle', () => {
  const { rerender } = render(<LabUsage usage={{ turns: [{ at: minutesAgo(52), input: 10, output: 1, cached: 5 }] }} />);
  expect(button()).toHaveClass('soon');
  expect(button().textContent).toBe('8 min');
  rerender(<LabUsage usage={{ turns: [{ at: minutesAgo(90), input: 10, output: 1, cached: 5 }] }} />);
  expect(button()).toHaveClass('expired');
  expect(button().textContent).toBe('vencida');
  expect(open()).toHaveTextContent(/Cachévencida a las \d\d:\d\d/);
});

test('el detalle también se abre con el foco del teclado y se cierra al salir', () => {
  render(<LabUsage usage={{ turns: [{ at: minutesAgo(5), input: 1, output: 1, cached: 5 }] }} />);
  fireEvent.focus(button());
  expect(screen.getByRole('group', { name: 'Detalle del uso' })).toBeInTheDocument();
  fireEvent.blur(button());
  expect(screen.queryByRole('group', { name: 'Detalle del uso' })).not.toBeInTheDocument();
});

test('con Codex sólo muestra lo que informa: sin contexto ni límites si el motor no los dio', () => {
  render(<LabUsage usage={{ turns: [{ at: minutesAgo(5), input: 17340, output: 5, cached: 13440 }] }} />);
  const detail = open();
  expect(detail).toHaveTextContent('Caché');
  expect(detail).not.toHaveTextContent(/Contexto|Sesión|Semanal/);
});

test('caché: minutos que faltan (1 h desde el último turno), vencida o sin dato', () => {
  const at = new Date('2026-10-28T20:00:00Z').toISOString(), t = (min: number) => Date.parse(at) + min * 60000;
  expect(cacheLeft({ at, cached: 100 }, t(18))).toBe(42);
  expect(cacheLeft({ at, cached: 100 }, t(59.5))).toBe(1);
  expect(cacheLeft({ at, cached: 100 }, t(61))).toBe(0);
  expect(cacheLeft({ at, cached: 0 }, t(1))).toBeUndefined();
  expect(cacheLeft({ at, cached: 100 }, t(-0.5))).toBe(60);   // reloj adelantado: nunca más de 60 min
  expect(cacheLeft(undefined)).toBeUndefined();
});

test('sin datos del motor no muestra nada', () => {
  const { container } = render(<LabUsage />);
  expect(container).toBeEmptyDOMElement();
});

test('sin caché informada pero con contexto y límites: sólo el ícono, sin texto, y el mismo detalle sin la fila de caché', () => {
  render(<LabUsage usage={{ turns: [], context: { used: 52912, window: 475000 }, limit }} />);
  expect(button().textContent).toBe('');
  const detail = open();
  expect(detail).not.toHaveTextContent('Caché');
  expect(detail).toHaveTextContent('Contexto11 %');
  expect(detail).toHaveTextContent('Sesión actual7 % usado');
  expect(detail).toHaveTextContent('Semanal92 % usado');
});
