import { blocksProductionOutsideVercel, productionPolicy } from './supabase';

const policy = {
  projectRef: 'production-fixture',
  hosts: ['monitor.example.invalid', 'monitor-alias.example.invalid', 'monitor-backup.example.invalid'],
};
const PROD = `https://${policy.projectRef}.example.invalid`;
const DEV = 'https://development-fixture.example.invalid';

describe('BF-0035: la Supabase de producción sólo desde los hosts de producción', () => {
  it.each(['localhost', 'local-demo.example.invalid', '[::1]', 'local-demo.example.invalid', 'lenzi-pc', 'abc.ngrok-free.app', 'pc.ts.net',
    'otra-preview.vercel.app', ''])(
    'producción servida en %p se bloquea',
    (host) => expect(blocksProductionOutsideVercel(PROD, host, policy)).toBe(true),
  );

  it.each(policy.hosts)(
    'producción en %p sigue igual',
    (host) => expect(blocksProductionOutsideVercel(PROD, host, policy)).toBe(false),
  );

  it('Dev en local sigue igual', () => {
    expect(blocksProductionOutsideVercel(DEV, 'localhost', policy)).toBe(false);
  });
});

test('la politica predeterminada sigue bloqueando el proyecto configurado fuera del host autorizado', () => {
  const configured = `https://${productionPolicy.projectRef}.example.invalid`;

  expect(blocksProductionOutsideVercel(configured, 'preview.example.invalid')).toBe(true);
  expect(blocksProductionOutsideVercel(configured, productionPolicy.hosts[0])).toBe(false);
});
