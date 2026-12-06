import { boardTone, fmtBoardValue } from './formatters';

test('fmtBoardValue: compacto de plata en millones, con signo tipográfico', () => {
  expect(fmtBoardValue(34147.27, 'musd', 'compact')).toBe('+34,1 mil M');
  expect(fmtBoardValue(-512.4, 'musd', 'compact')).toBe('−512 M');
  expect(fmtBoardValue(2.5, 'busd', 'compact')).toBe('+2,5 mil M');
  expect(fmtBoardValue(-512400000, 'usd', 'compact')).toBe('−512 M');
});

test('fmtBoardValue: precio, entero, porcentaje y fecha en es-AR', () => {
  expect(fmtBoardValue(611.2, undefined, 'price')).toBe('611,20');
  expect(fmtBoardValue(1234567.891, undefined, 'price')).toBe('1.234.567,89');
  expect(fmtBoardValue(12345678, undefined, 'int')).toBe('12.345.678');
  expect(fmtBoardValue(0.62, 'pct', 'pct')).toBe('+0,62 %');
  expect(fmtBoardValue(-1.5, 'pct')).toBe('−1,50 %');
  expect(fmtBoardValue('2026-12-01', undefined, 'date')).toBe('01/12');
  expect(fmtBoardValue('2026-12-01T21:00:00Z', undefined, 'date')).toMatch(/^\d\d\/12$/);
});

test('fmtBoardValue: compacto sin unidad y valores que faltan', () => {
  expect(fmtBoardValue(12300, undefined, 'compact')).toBe('12,3 mil');
  expect(fmtBoardValue(1200000, undefined, 'compact')).toBe('1,2 M');
  expect(fmtBoardValue(null)).toBe('—');
  expect(fmtBoardValue(undefined, 'musd', 'compact')).toBe('—');
  expect(fmtBoardValue('texto')).toBe('texto');
});

test('boardTone: verde y rojo sólo con unidad monetaria o porcentaje', () => {
  expect(boardTone(5, 'musd', 'compact')).toBe('up');
  expect(boardTone(-5, 'usd')).toBe('down');
  expect(boardTone(-0.4, undefined, 'pct')).toBe('down');
  expect(boardTone(-5, undefined, 'price')).toBeUndefined();
  expect(boardTone(-5, 'pts')).toBeUndefined();
  expect(boardTone(0, 'usd')).toBeUndefined();
});

test('fmtBoardValue: fecha y hora ISO en día/mes hora:minuto locales (sin zona = UTC)', () => {
  const d = new Date('2026-12-03T20:59:59.985Z'), p = (x: number) => String(x).padStart(2, '0');
  const want = `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`;
  expect(fmtBoardValue('2026-12-03T20:59:59.985')).toBe(want);
  expect(fmtBoardValue('2026-12-03T20:59:59.985Z')).toBe(want);
  expect(fmtBoardValue('texto')).toBe('texto');
});

test('fmtBoardValue §9: cambio con signo en la unidad de la fila y nivel según su magnitud (como Macro y Argentina)', () => {
  expect(fmtBoardValue(-1.49, '%', 'change')).toBe('−1,49 %');
  expect(fmtBoardValue(12.4, 'pb', 'change')).toBe('+12 pb');
  expect(fmtBoardValue(0.35, 'pts', 'change')).toBe('+0,35');
  expect(fmtBoardValue(-566, 'musd', 'change')).toBe('−566 M');
  expect(fmtBoardValue(7305, 'pts', 'level')).toBe('7.305');
  expect(fmtBoardValue(4.86, '%', 'level')).toBe('4,86 %');
  expect(fmtBoardValue(0.006398, 'índice', 'level')).toBe('0,006398');
  expect(fmtBoardValue(1.2, 'rel', 'level')).toBe('');
  expect(fmtBoardValue(923, 'pb')).toBe('923 pb');
  expect(fmtBoardValue(30.09, '%')).toBe('30,09 %');
  expect(boardTone(-0.2, '%', 'change')).toBe('down');
  expect(boardTone(30.09, '%')).toBeUndefined();
});
