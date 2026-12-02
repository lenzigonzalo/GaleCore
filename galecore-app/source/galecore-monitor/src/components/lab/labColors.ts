// Un solo color por proyecto (WS-0107): el de la lista de la izquierda, que es el del usuario (preferencia `chat-grupos` de su espacio).
// La barra de pestañas y las portadas lo leen de acá; nadie guarda un color propio.

export const COLORS = { lime: ['Lima', '#b8de8a'], green: ['Menta', '#86dcb8'], blue: ['Celeste', '#93c5f2'], violet: ['Lavanda', '#bcaef2'], rose: ['Rosa', '#f2abc6'], peach: ['Durazno', '#f5bf96'], amber: ['Arena', '#ecd394'], neutral: ['Gris', 'var(--text-secondary)'] } as const;
export type Color = keyof typeof COLORS;
export type Group = { id: string; label: string; color: Color; collapsed: boolean };
export type Organization = { groups: Group[]; members: Record<string, string>; colors: Record<string, Color>; favorites: string[] };

export const emptyOrganization = (): Organization => ({ groups: [], members: {}, colors: {}, favorites: [] });
const has = (color: unknown): color is Color => typeof color === 'string' && Object.prototype.hasOwnProperty.call(COLORS, color);

/** Lee la organización guardada y descarta lo inválido sin romper. */
export function parseOrganization(value: any): Organization {
  try {
    if (!value || !Array.isArray(value.groups)) throw new Error();
    const ids = new Set<string>();
    const groups = value.groups.filter((g: Group) => {
      if (!g || typeof g.id !== 'string' || !g.id || ids.has(g.id) || typeof g.label !== 'string' || !g.label.trim() || !has(g.color)) return false;
      ids.add(g.id); return true;
    }).map((g: Group) => ({ id: g.id, label: g.label, color: g.color, collapsed: g.collapsed === true }));
    const members = Object.fromEntries(Object.entries(value.members || {}).filter(([key, id]) => /^(p|c):/.test(key) && typeof id === 'string' && ids.has(id)));
    const colors = Object.fromEntries(Object.entries(value.colors || {}).filter(([key, color]) => /^(p|c):/.test(key) && has(color)));
    const favorites = Array.isArray(value.favorites) ? Array.from(new Set(value.favorites.filter((key: unknown) => typeof key === 'string' && /^(p|c):/.test(key)))) as string[] : [];
    return { groups, members, colors, favorites } as Organization;
  } catch { return emptyOrganization(); }
}

/** Color por defecto estable por proyecto (sin gris, que es «sin color»). */
const DEFAULTS = (Object.keys(COLORS) as Color[]).filter(c => c !== 'neutral');
export function defaultColor(id: string): Color {
  let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return DEFAULTS[h % DEFAULTS.length];
}
/** El color del proyecto: el suyo; si no, el de su grupo en la lista (si no es gris); si no, uno estable por defecto. */
export function projectColorName(org: Organization, id: string): Color {
  const own = org.colors['p:' + id];
  if (own) return own;
  const group = org.groups.find(g => g.id === org.members['p:' + id]);
  return group && group.color !== 'neutral' ? group.color : defaultColor(id);
}
export const projectColor = (org: Organization, id: string): string => COLORS[projectColorName(org, id)][1];
