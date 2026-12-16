import { filterMentions, findTrigger, mentionsIn, mentionsFromSpace, mentionsFromPlatform, withoutPlatformCopies, Mention } from './labMentions';

const pieces: Mention[] = [
  { kind: 'skill', key: 'valuar-empresa', title: 'Valuar empresa' },
  { kind: 'skill', key: 'cierre-semana', title: 'Cierre de la semana' },
  { kind: 'agent', key: 'oportunidades', title: 'Oportunidades' },
];

test('«/» sólo abre el menú al inicio del mensaje; «@» en cualquier parte', () => {
  expect(findTrigger('/val', 4)).toEqual({ char: '/', query: 'val', start: 0 });
  expect(findTrigger('hola /val', 9)).toBeNull();
  expect(findTrigger('mirá con @opor', 14)).toEqual({ char: '@', query: 'opor', start: 9 });
  expect(findTrigger('mail@dominio', 12)).toBeNull();                       // una arroba pegada a una palabra no es una mención
  expect(findTrigger('/valuar-empresa de AAPL', 23)).toBeNull();           // ya no está escribiendo la etiqueta
});

test('el menú filtra por clave o título y separa skills de agentes', () => {
  expect(filterMentions(pieces, { char: '/', query: '', start: 0 }).map(m => m.key)).toEqual(['valuar-empresa', 'cierre-semana']);
  expect(filterMentions(pieces, { char: '/', query: 'semana', start: 0 }).map(m => m.key)).toEqual(['cierre-semana']);
  expect(filterMentions(pieces, { char: '@', query: 'opor', start: 0 }).map(m => m.key)).toEqual(['oportunidades']);
});

test('al enviar sólo cuentan las etiquetas que quedaron en el texto y existen', () => {
  expect(mentionsIn('/valuar-empresa de AAPL con @oportunidades', pieces).map(m => m.key)).toEqual(['valuar-empresa', 'oportunidades']);
  expect(mentionsIn('contame de /valuar-empresa y @nadie', pieces)).toEqual([]);   // «/» fuera del inicio y agente inexistente
  expect(mentionsIn('@valuar-empresa', pieces)).toEqual([]);                         // una skill no se nombra como agente
});

test('del espacio sólo se toman skills y agentes, sin repetir', () => {
  const item = (kind: string, key: string) => ({ kind, key, title: key } as any);
  expect(mentionsFromSpace([item('skill', 'a'), item('memory', 'm'), item('agent', 'b'), item('skill', 'a')]).map(m => m.kind + '/' + m.key)).toEqual(['skill/a', 'agent/b']);
});

test('las skills de la plataforma se ofrecen con su origen y la propia con la misma clave manda', () => {
  const platform = [{ key: 'gex-analysis', title: 'Interpretación de GEX', description: '', version: '1', files: {} }, { key: 'a', title: 'A', description: '', version: '1', files: {} }];
  const space = mentionsFromSpace([{ kind: 'skill', key: 'a', title: 'Mía' } as any]);
  const all = [...space, ...mentionsFromPlatform(platform, space)];
  expect(all.map(m => m.key + ':' + (m.source ?? 'espacio'))).toEqual(['a:espacio', 'gex-analysis:platform']);
  expect(filterMentions(all, { char: '/', query: 'gex', start: 0 })[0]).toMatchObject({ source: 'platform', title: 'Interpretación de GEX' });
  expect(mentionsIn('/gex-analysis ya', all)[0].source).toBe('platform');   // el campo viaja al Lab
});

test('las copias viejas compartidas propias de skills de plataforma no se ofrecen', () => {
  const copy = { kind: 'skill', key: 'gex-analysis', title: 'x', isOwn: true, visibility: 'shared' } as any;
  const mine = { kind: 'skill', key: 'otra', title: 'y', isOwn: true, visibility: 'private' } as any;
  expect(withoutPlatformCopies([copy, mine], [{ key: 'gex-analysis' } as any])).toEqual([mine]);
});

test('el «/» no ofrece las skills desactivadas, pero los agentes siguen', () => {
  const { withoutDisabled } = require('./labMentions');
  const all = withoutDisabled(pieces, ['cierre-semana', 'oportunidades']);
  expect(filterMentions(all, { char: '/', query: '', start: 0 }).map(m => m.key)).toEqual(['valuar-empresa']);
  expect(filterMentions(all, { char: '@', query: '', start: 0 }).map(m => m.key)).toEqual(['oportunidades']);
});

test('un agente borrado (cancelled) ya no se nombra en el chat (BF-0036)', () => {
  const agent = (key: string, content: string) => ({ kind: 'agent', key, title: key, content } as any);
  expect(mentionsFromSpace([agent('vivo', '{"status":"active"}'), agent('borrado', '{"status":"cancelled"}'), agent('raro', 'no json')]).map(m => m.key)).toEqual(['vivo', 'raro']);
});
