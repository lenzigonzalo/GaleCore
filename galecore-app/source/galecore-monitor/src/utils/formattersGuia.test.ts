import { fmtAmount, fmtChangePct, fmtPp, fmtShare } from './formatters';

test('montos de la guía: es-AR, moneda explícita, menos tipográfico y faltante como «—»', () => {
  expect(fmtAmount(128460.25)).toBe('128.460,25 USD');
  expect(fmtAmount(-668)).toBe('−668,00 USD');
  expect(fmtAmount(1500, 'ARS', { decimals: 0, signed: true })).toBe('+1.500 ARS');
  expect(fmtAmount(0)).toBe('0,00 USD');
  expect(fmtAmount(null)).toBe('—');
});

test('variaciones con signo: porcentaje y puntos porcentuales', () => {
  expect(fmtChangePct(0.68)).toBe('+0,68 %');
  expect(fmtChangePct(-2.414)).toBe('−2,41 %');
  expect(fmtChangePct(0)).toBe('0,00 %');
  expect(fmtPp(-0.8)).toBe('−0,8 pp');
  expect(fmtChangePct(undefined)).toBe('—');
});

test('peso sobre un total: sin signo, el negativo con menos y lo chico como «<0,1 %»', () => {
  expect(fmtShare(38.44)).toBe('38,4 %');
  expect(fmtShare(-0.5)).toBe('−0,5 %');
  expect(fmtShare(0.02)).toBe('<0,1 %');
  expect(fmtShare(0)).toBe('0,0 %');
  expect(fmtShare(null)).toBe('—');
});
