import { vegaSpec } from './LabBoardVega';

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
