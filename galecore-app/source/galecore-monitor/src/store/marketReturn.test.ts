import { forgetMarketSymbol, marketReturnOn, rememberMarketSymbol } from './marketReturn';
import { useGexStore } from './useGexStore';

beforeEach(() => { forgetMarketSymbol(); useGexStore.setState({ selectedSymbol: 'SPY' }); });

test('Mercado(SPY) → proyecto con gráfico QQQ → Mercado vuelve a SPY', () => {
  rememberMarketSymbol();
  marketReturnOn('lab');
  useGexStore.setState({ selectedSymbol: 'QQQ' });   // la pestaña de gráfico del Lab al montarse
  marketReturnOn('gex');
  expect(useGexStore.getState().selectedSymbol).toBe('SPY');
  useGexStore.setState({ selectedSymbol: 'QQQ' });
  marketReturnOn('gex');   // se usa una sola vez
  expect(useGexStore.getState().selectedSymbol).toBe('QQQ');
});

test('pasar por otra pantalla o elegir un símbolo a propósito descarta el retorno', () => {
  rememberMarketSymbol(); marketReturnOn('lab'); marketReturnOn('inicio');
  useGexStore.setState({ selectedSymbol: 'QQQ' }); marketReturnOn('gex');
  expect(useGexStore.getState().selectedSymbol).toBe('QQQ');
  rememberMarketSymbol(); forgetMarketSymbol();
  useGexStore.setState({ selectedSymbol: 'NVDA' }); marketReturnOn('gex');
  expect(useGexStore.getState().selectedSymbol).toBe('NVDA');
});
