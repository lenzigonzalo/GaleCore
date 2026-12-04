import { MAX_ROWS, vegaSpec } from './LabBoardVega';

test('vegaSpec: pone los datos de cada fuente, el tamaño del contenedor y el tema; lo del spec manda', () => {
  const out = vegaSpec({ mark: 'line', config: { axis: { labelColor: '#fff' } } }, { main: [{ a: 1 }] });
  expect(out.datasets).toEqual({ main: [{ a: 1 }] });
  expect(out.data).toEqual({ name: 'main' });
  expect(out.width).toBe('container');
  expect((out.config as any).axis.labelColor).toBe('#fff');
  expect((out.config as any).background).toBe('transparent');
});

test('vegaSpec: varias vistas (hconcat) no llevan tamaño de contenedor', () => {
  const out = vegaSpec({ hconcat: [{ mark: 'bar' }] }, { main: [] });
  expect(out.width).toBeUndefined();
});

test('vegaSpec: saca usermeta (opciones de vega-embed) y corta las filas en MAX_ROWS', () => {
  const many = Array.from({ length: MAX_ROWS + 10 }, (_, i) => ({ i }));
  const out = vegaSpec({ mark: 'line', usermeta: { embedOptions: { config: 'https://x/c.json' } } }, { main: many });
  expect(out.usermeta).toBeUndefined();
  expect((out.datasets as any).main).toHaveLength(MAX_ROWS);
});

test('vegaSpec: fechas dd/mm y hasta 2 decimales por defecto; el spec puede cambiarlos', () => {
  const out = vegaSpec({ mark: 'line' }, { main: [] });
  expect((out.config as any).axisTemporal.format).toBe('%d/%m');
  expect((out.config as any).numberFormat).toBe(',.2~f');
  expect((vegaSpec({ mark: 'line', config: { axisTemporal: { format: '%H:%M' } } }, { main: [] }).config as any).axisTemporal.format).toBe('%H:%M');
});
