import { blocksProductionOutsideVercel } from './supabase';

const PROD = 'https://vsbnukptdvsyhujgtook.supabase.co';
const DEV = 'https://ecymbgpimqbtcvqyjtaq.supabase.co';

describe('BF-0035: la Supabase de producción sólo desde los hosts de producción', () => {
  it.each(['localhost', '127.0.0.1', '[::1]', '192.168.1.20', 'lenzi-pc', 'abc.ngrok-free.app', 'pc.ts.net',
    'otra-preview.vercel.app', ''])(
    'producción servida en %p se bloquea',
    (host) => expect(blocksProductionOutsideVercel(PROD, host)).toBe(true),
  );

  it.each(['galecore.vercel.app', 'galecore-monitor.vercel.app', 'gale-core-monitor.vercel.app', 'GaleCore.Vercel.app'])(
    'producción en %p sigue igual',
    (host) => expect(blocksProductionOutsideVercel(PROD, host)).toBe(false),
  );

  it('Dev en local sigue igual', () => {
    expect(blocksProductionOutsideVercel(DEV, 'localhost')).toBe(false);
  });
});
