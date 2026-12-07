import { splitLevels } from './gammaZone';

describe('splitLevels', () => {
  it('deja afuera los niveles lejanos de las velas visibles (NVDA 15m, captura del owner 06/12)', () => {
    // velas 133–141: margen de medio rango (4) → entra 129–145
    const { near, far } = splitLevels({ minValue: 133, maxValue: 141 }, [137, 145.4, 160, 125, 100, 190]);
    expect(near).toEqual([137]);
    expect(far).toEqual([145.4, 160, 125, 100, 190]);
  });
  it('con un rango muy chico usa un piso de 1 % del precio', () => {
    const { near, far } = splitLevels({ minValue: 100, maxValue: 100.2 }, [101, 102]);
    expect(near).toEqual([101]);
    expect(far).toEqual([102]);
  });
});
