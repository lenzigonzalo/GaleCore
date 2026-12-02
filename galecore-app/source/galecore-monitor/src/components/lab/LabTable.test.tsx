import React from 'react';
import { render, screen } from '@testing-library/react';
import { LabTable, isNumeric, parseDelimited } from './LabTable';

test('parseDelimited respeta comillas, comas internas y saltos de línea dentro de comillas', () => {
  expect(parseDelimited('a,b\n"x, y","l1\nl2"\n', ',')).toEqual([['a', 'b'], ['x, y', 'l1\nl2']]);
  expect(parseDelimited('a\tb\r\n1\t2', '\t')).toEqual([['a', 'b'], ['1', '2']]);
});
test('isNumeric reconoce cifras, porcentajes y negativos, no texto', () => {
  expect(['12', '-3.5', '1,200.50', '45%', '$10'].every(isNumeric)).toBe(true);
  expect(['NVDA', '', 'abc'].some(isNumeric)).toBe(false);
});
test('una .csv se ve como tabla: encabezado, columnas numéricas a la derecha y texto a la izquierda', () => {
  render(<LabTable path="notas/precios.csv" text={'simbolo,precio\nNVDA,120.5\nSPY,540'}/>);
  const table = screen.getByRole('table', { name: 'Tabla precios.csv' });
  expect(table.querySelectorAll('thead th')).toHaveLength(2);
  expect(screen.getByRole('columnheader', { name: 'precio' })).toHaveClass('num');
  expect(screen.getByRole('columnheader', { name: 'simbolo' })).not.toHaveClass('num');
  expect(screen.getByRole('cell', { name: '540' })).toHaveClass('num');
});
