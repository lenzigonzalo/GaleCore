import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SkillsView } from './SkillsView';
import { SpaceItem, saveSpaceItem } from '../../api/space';

jest.mock('../../api/space', () => ({
  saveSpaceItem: jest.fn(), deleteSpaceItem: jest.fn(), keyFromTitle: () => 'mi-skill',
}));
const other: SpaceItem = { kind: 'skill', key: 'aviso', title: 'Analizar aviso',
  content: 'Explica un aviso.\n\n## Pasos\n1. Leer el contexto.', format: 'markdown',
  visibility: 'shared', version: 2, updatedAt: '2026-10-23T12:00:00Z', owner: 'demo', isOwn: false };
const mine: SpaceItem = { ...other, key: 'propia', title: 'Mi método', visibility: 'private', isOwn: true, owner: 'yo' };

beforeEach(() => jest.clearAllMocks());

test('busca, filtra y permite consultar resumen y Markdown de plataforma sin editar', () => {
  render(<SkillsView items={[mine]} shared={[other]} onChanged={jest.fn()}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Tuyas' }));
  expect(screen.queryByText('Analizar aviso')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Todas' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Buscar skills' }), { target: { value: 'aviso' } });
  fireEvent.click(screen.getByText('Analizar aviso'));
  expect(screen.getByRole('tab', { name: 'Resumen' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.queryByRole('button', { name: 'Editar skill' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'Contenido' }));
  fireEvent.click(screen.getByRole('button', { name: 'Código Markdown' }));
  expect(screen.getByText((_, element) => element?.tagName === 'PRE' && element.textContent === other.content)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Todas las skills' }));
  expect(screen.getByRole('textbox', { name: 'Buscar skills' })).toHaveValue('aviso');
  fireEvent.change(screen.getByRole('textbox', { name: 'Buscar skills' }), { target: { value: 'inexistente' } });
  expect(screen.getByText('No hay skills que coincidan')).toBeInTheDocument();
});

test('un fallo al guardar conserva instrucciones y permite reintentar la edición privada', async () => {
  (saveSpaceItem as jest.Mock).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined);
  const changed = jest.fn();
  render(<SkillsView items={[mine]} onChanged={changed}/>);
  fireEvent.click(screen.getByText('Mi método'));
  fireEvent.click(screen.getByRole('button', { name: 'Editar skill' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Instrucciones en Markdown' }), { target: { value: 'Nuevo método' } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo guardar');
  expect(screen.getByRole('textbox')).toHaveValue('Nuevo método');
  expect(changed).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(saveSpaceItem).toHaveBeenLastCalledWith('skill', 'propia', expect.objectContaining({ content: 'Nuevo método', visibility: 'private' }));
});

test('crear usa el contrato privado existente y rechaza nombre duplicado', async () => {
  (saveSpaceItem as jest.Mock).mockResolvedValue(undefined);
  const changed = jest.fn();
  const { rerender } = render(<SkillsView items={[{ ...mine, key: 'mi-skill' }]} onChanged={changed}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Nueva skill' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Nombre' }), { target: { value: 'Mi skill' } });
  fireEvent.click(screen.getByRole('button', { name: 'Crear' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Ya hay una skill');
  expect(saveSpaceItem).not.toHaveBeenCalled();
  rerender(<SkillsView items={[]} onChanged={changed}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Crear' }));
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(saveSpaceItem).toHaveBeenCalledWith('skill', 'mi-skill', expect.objectContaining({ title: 'Mi skill', format: 'markdown', visibility: 'private' }));
});

test('el resumen ignora encabezados de ejemplos de código y las pestañas responden al teclado', () => {
  render(<SkillsView items={[]} shared={[{ ...other, content: 'Descripción.\n\n## Sección real\n\n```markdown\n## Ejemplo interno\n```' }]} onChanged={jest.fn()}/>);
  fireEvent.click(screen.getByText('Analizar aviso'));
  expect(screen.getByText('Sección real')).toBeInTheDocument();
  expect(screen.queryByText('Ejemplo interno')).not.toBeInTheDocument();
  fireEvent.keyDown(screen.getByRole('tab', { name: 'Resumen' }), { key: 'ArrowRight' });
  expect(screen.getByRole('tab', { name: 'Contenido' })).toHaveFocus();
  expect(screen.getByRole('button', { name: 'Vista previa' })).toBeInTheDocument();
});

test('una skill con código lista sus archivos, muestra el SKILL.md y cada script como texto de sólo lectura', () => {
  const files = { 'SKILL.md': '---\nname: Cierre\ndescription: x\n---\nCalcula el cierre.\n\n## Pasos\n1. Correr cierre.py', 'scripts/cierre.py': 'print("hola")', 'references/notas.md': '# Notas' };
  const code: SpaceItem = { ...mine, key: 'cierre', title: 'Cierre de SPY', format: 'json', content: JSON.stringify({ format: 'skill-folder/1', files }) };
  render(<SkillsView items={[code]} onChanged={jest.fn()}/>);
  expect(screen.getByText(/Calcula el cierre/)).toBeInTheDocument();
  fireEvent.click(screen.getByText('Cierre de SPY'));
  expect(screen.queryByRole('button', { name: 'Editar skill' })).not.toBeInTheDocument();
  expect(screen.getByText('Incluye código. Se edita desde el chat; acá se consulta.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'Contenido' }));
  const list = screen.getByRole('list', { name: 'Archivos de la skill' });
  expect(Array.from(list.querySelectorAll('button')).map(b => b.textContent)).toEqual(['SKILL.md', 'references/notas.md', 'scripts/cierre.py']);
  fireEvent.click(screen.getByRole('button', { name: 'scripts/cierre.py' }));
  expect(screen.getByText((_, el) => el?.tagName === 'PRE' && el.textContent === 'print("hola")')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Vista previa' })).not.toBeInTheDocument();
});

const psk = (key: string, title: string, files: Record<string, string>) => ({ key, title, description: 'd', version: '2.0.0', files });
const platformSkills = [
  psk('gex-analysis', 'Interpretación de GEX', { 'SKILL.md': '---\nname: gex\n---\nLee el GEX.\n\n## Pasos\n1. Pedir datos.' }),
  psk('calc', 'Cálculo', { 'SKILL.md': 'Calcula.', 'scripts/calc.py': 'print(1)' }),
];

test('junta plataforma, propias y compartidas; filtra por origen y marca «Con código»', () => {
  const oldCopy: SpaceItem = { ...mine, key: 'gex-analysis', title: 'Copia vieja', visibility: 'shared' };
  render(<SkillsView items={[mine, oldCopy]} shared={[other]} platform={platformSkills} onChanged={jest.fn()}/>);
  expect(screen.getByText('4 skills')).toBeInTheDocument();   // la copia vieja no cuenta
  expect(screen.queryByText('Copia vieja')).not.toBeInTheDocument();
  expect(screen.getByText(/^Tu skill/)).toBeInTheDocument();
  expect(screen.getByText(/^De demo/)).toBeInTheDocument();
  expect(screen.getByText(/^De la plataforma · Con código/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Compartidas conmigo' }));
  expect(screen.getByText('Analizar aviso')).toBeInTheDocument();
  expect(screen.queryByText('Mi método')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'De la plataforma' }));
  expect(screen.getByText('2 skills')).toBeInTheDocument();
});

test('una skill de plataforma es de sólo lectura y muestra sus archivos', () => {
  render(<SkillsView items={[]} platform={platformSkills} onChanged={jest.fn()}/>);
  fireEvent.click(screen.getByText('Cálculo'));
  expect(screen.queryByRole('button', { name: 'Editar skill' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Borrar skill' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'Contenido' }));
  const list = screen.getByRole('list', { name: 'Archivos de la skill' });
  expect(Array.from(list.querySelectorAll('button')).map(b => b.textContent)).toEqual(['SKILL.md', 'scripts/calc.py']);
});

test('si el Lab no responde avisa en una línea y deja las del espacio', () => {
  render(<SkillsView items={[mine]} platformError onChanged={jest.fn()}/>);
  expect(screen.getByText('No se pudieron cargar las skills de la plataforma')).toBeInTheDocument();
  expect(screen.getByText('Mi método')).toBeInTheDocument();
});

const ownShared: SpaceItem = { ...mine, key: 'historia', title: 'Historia del mercado', visibility: 'shared',
  content: '---\nname: market-story\ndescription: >\n  Resume qué pasó hoy.\n---\n## Pasos\n1. Leer.' };

test('una skill propia compartida se edita y conserva su visibilidad; el frontmatter no ensucia el resumen', async () => {
  (saveSpaceItem as jest.Mock).mockResolvedValue(undefined);
  const changed = jest.fn();
  render(<SkillsView items={[ownShared]} onChanged={changed}/>);
  fireEvent.click(screen.getByText('Historia del mercado'));
  expect(screen.getByText('Resume qué pasó hoy.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Editar skill' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Instrucciones en Markdown' }), { target: { value: 'Método nuevo' } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() => expect(changed).toHaveBeenCalled());
  expect(saveSpaceItem).toHaveBeenLastCalledWith('skill', 'historia', expect.objectContaining({ content: 'Método nuevo', visibility: 'shared' }));
});

test('«Compartida con el equipo» guarda la visibilidad de una skill propia', async () => {
  (saveSpaceItem as jest.Mock).mockResolvedValue(undefined);
  const changed = jest.fn();
  render(<SkillsView items={[mine]} onChanged={changed}/>);
  fireEvent.click(screen.getByText('Mi método'));
  const box = screen.getByRole('checkbox', { name: 'Compartida con el equipo' });
  expect(box).not.toBeChecked();
  fireEvent.click(box);
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(saveSpaceItem).toHaveBeenLastCalledWith('skill', 'propia', { title: 'Mi método', content: mine.content, format: 'markdown', visibility: 'shared' });
});

test('desactivar y activar una skill guarda la lista en la convención del usuario', async () => {
  (saveSpaceItem as jest.Mock).mockResolvedValue(undefined);
  const changed = jest.fn();
  const { rerender } = render(<SkillsView items={[]} shared={[other]} disabled={['otra']} onChanged={changed}/>);
  fireEvent.click(screen.getByText('Analizar aviso'));
  fireEvent.click(screen.getByRole('button', { name: 'Desactivar para mí' }));
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(saveSpaceItem).toHaveBeenLastCalledWith('convention', 'skills-desactivadas',
    { title: 'Skills desactivadas', content: JSON.stringify(['aviso', 'otra']), format: 'json', visibility: 'private' });
  rerender(<SkillsView items={[]} shared={[other]} disabled={['aviso']} onChanged={changed}/>);
  expect(screen.getByText(/Desactivada/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Activar' }));
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
  expect(saveSpaceItem).toHaveBeenLastCalledWith('convention', 'skills-desactivadas', expect.objectContaining({ content: '[]' }));
});

test('la fila marca «Desactivada» y alert-analysis no se puede desactivar', () => {
  const platform = [{ key: 'alert-analysis', title: 'Análisis de aviso', description: 'Lo usa el monitor.', version: '2', files: { 'SKILL.md': 'x' } },
    { key: 'capital-risk', title: 'Riesgo', description: 'Riesgo.', version: '1', files: { 'SKILL.md': 'x' } }];
  render(<SkillsView items={[]} platform={platform} disabled={['capital-risk']} onChanged={jest.fn()}/>);
  expect(screen.getByText(/Riesgo\./).closest('li')).toHaveTextContent('Desactivada');
  fireEvent.click(screen.getByText('Análisis de aviso'));
  expect(screen.queryByRole('button', { name: /Desactivar para mí|Activar/ })).not.toBeInTheDocument();
});
