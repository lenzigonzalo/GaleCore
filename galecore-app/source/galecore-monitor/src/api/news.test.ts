import { marketFirst, safeUrl } from './news';
test('lo que nombra al mercado va primero y nada se pierde', () => {
  const t = ['Toyota Recalls Hybrids', 'S&P 500 slips as yields rise', 'Federated Hermes dividend', 'Fed minutes'].map(title => ({ title }));
  expect(marketFirst(t).map(n => n.title)).toEqual(['S&P 500 slips as yields rise', 'Fed minutes', 'Toyota Recalls Hybrids', 'Federated Hermes dividend']);
});
test('sólo se enlaza a páginas web', () => { expect(safeUrl('https://a.b')).toBe('https://a.b'); expect(safeUrl('javascript:x')).toBeNull(); expect(safeUrl(undefined as never)).toBeNull(); });
