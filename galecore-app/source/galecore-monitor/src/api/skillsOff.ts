import { SpaceItem, saveSpaceItem } from './space';

/** BF-0024: las skills que el trader desactivó para sí viven en su convención `skills-desactivadas` (JSON: lista de claves). */
export const DISABLED_SKILLS_KEY = 'skills-desactivadas';
/** El monitor usa esta skill de la plataforma (análisis de avisos): no se ofrece desactivarla. */
export const ALWAYS_ON_SKILLS = ['alert-analysis'];

export function parseDisabledSkills(content?: string): string[] {
  try {
    const data = JSON.parse(content || '[]');
    return Array.isArray(data) ? data.filter((k): k is string => typeof k === 'string' && !!k.trim()) : [];
  } catch { return []; }
}

/** Las claves desactivadas por el propio usuario, de lo que ya trae su espacio. */
export function disabledSkillKeys(items: SpaceItem[]): string[] {
  const piece = items.find(i => i.kind === 'convention' && i.isOwn && i.key === DISABLED_SKILLS_KEY);
  return parseDisabledSkills(piece?.content);
}

export function saveDisabledSkills(keys: string[]): Promise<void> {
  return saveSpaceItem('convention', DISABLED_SKILLS_KEY, {
    title: 'Skills desactivadas', content: JSON.stringify(Array.from(new Set(keys)).sort()), format: 'json', visibility: 'private' });
}
