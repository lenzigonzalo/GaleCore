import { COLORS, defaultColor, emptyOrganization, parseOrganization, projectColor, projectColorName } from './labColors';

test('el color de un proyecto: el propio, si no el de su grupo (si no es gris), si no uno estable por defecto', () => {
  const org = parseOrganization({ groups: [{ id: 'g1', label: 'Azules', color: 'blue', collapsed: false }, { id: 'g2', label: 'Sin color', color: 'neutral', collapsed: false }], members: { 'p:a': 'g1', 'p:b': 'g1', 'p:c': 'g2' }, colors: { 'p:b': 'rose' } });
  expect(projectColorName(org, 'b')).toBe('rose');                // el propio manda
  expect(projectColorName(org, 'a')).toBe('blue');                // el del grupo
  expect(projectColorName(org, 'c')).toBe(defaultColor('c'));     // grupo gris: cae al estable
  expect(projectColorName(org, 'zzz')).toBe(defaultColor('zzz'));
  expect(projectColor(org, 'b')).toBe(COLORS.rose[1]);
  expect(projectColor(emptyOrganization(), 'zzz')).toBe(projectColor(emptyOrganization(), 'zzz'));
  expect(['green', 'blue', 'amber', 'rose', 'violet']).toContain(defaultColor('cualquiera'));   // nunca gris
});
