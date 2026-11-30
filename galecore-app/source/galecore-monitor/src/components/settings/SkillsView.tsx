import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, BookOpen, ChevronRight, Code, Eye, Plus, Search } from 'lucide-react';
import type { PlatformSkill } from '../../api/lab';
import { SpaceItem, deleteSpaceItem, keyFromTitle, saveSpaceItem } from '../../api/space';
import { ALWAYS_ON_SKILLS, saveDisabledSkills } from '../../api/skillsOff';
import { Markdown } from './Markdown';
import './SkillsView.css';

const SKILL_TEMPLATE = `Qué pedido atiende y cuándo no usarla.

## Cuándo se usa
Pedidos típicos, con tus palabras.

## Qué necesita
Qué datos de GaleCore usa y qué hacer si falta alguno.

## Pasos
1. Primer paso, con el dato que trae.
2. Segundo paso.

## Qué entrega
La forma de la respuesta y un ejemplo corto.

## Errores a evitar
- Lo que no tiene que hacer.

## Cómo responder
El dato principal primero; después la forma (conclusión, tabla).
`;

function description(content: string): string {
  return content.replace(/\r\n/g, '\n').split(/\n\s*\n/).find(p => p.trim() && !p.trim().startsWith('#'))?.trim() ?? 'Sin descripción.';
}

/** Una skill con código (WS-0099) guarda sus archivos en un JSON `skill-folder/1`; null si es una skill de sólo markdown. */
function folderOf(i: SpaceItem): Record<string, string> | null {
  if (i.format !== 'json') return null;
  try {
    const data = JSON.parse(i.content);
    if (data?.format !== 'skill-folder/1' || !data.files || typeof data.files !== 'object') return null;
    return Object.fromEntries(Object.entries(data.files).filter((e): e is [string, string] => typeof e[1] === 'string'));
  } catch { return null; }
}
const withoutFrontmatter = (md: string) => md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
/** El markdown que describe la skill: su contenido, o el SKILL.md de la carpeta. */
function textOf(i: SpaceItem): string {
  const f = folderOf(i);
  return f ? withoutFrontmatter(f['SKILL.md'] ?? '') : withoutFrontmatter(i.content);
}
/** La descripción del frontmatter de una skill en markdown (la del método de un trader), sin interpretar el resto del YAML. */
function frontmatterDescription(md: string): string | undefined {
  const head = md.replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---(?:\n|$)/)?.[1];
  const raw = head?.match(/^description:[ \t]*([^\n]*(?:\n[ \t]+[^\n]*)*)/m)?.[1];
  const text = raw?.replace(/^[>|][+-]?/, '').split('\n').map(l => l.trim()).filter(Boolean).join(' ').trim();
  return text || undefined;
}
const fileOrder = (names: string[]) => [...names].sort((a, b) => (a === 'SKILL.md' ? -1 : b === 'SKILL.md' ? 1 : a.localeCompare(b)));

type Origin = 'own' | 'shared' | 'platform';
/** Una fila de la lista: skill propia del espacio, compartida por otro, o de la plataforma (BF-0024). */
interface Row { id: string; origin: Origin; key: string; title: string; version: string; owner: string; files: Record<string, string> | null; text: string; content: string; summary?: string; item?: SpaceItem }
const hasCode = (r: Row) => !!r.files && (r.origin !== 'platform' || Object.keys(r.files).some(n => n.startsWith('scripts/')));
const originLabel = (r: Row) => r.origin === 'own' ? 'Tu skill' : r.origin === 'shared' ? `De ${r.owner}` : 'De la plataforma';

export function SkillsView({ items, shared = [], platform = [], platformError = false, disabled = [], onChanged }: { items: SpaceItem[]; shared?: SpaceItem[]; platform?: PlatformSkill[]; platformError?: boolean; disabled?: string[]; onChanged: () => void }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState('summary');
  const [source, setSource] = useState(false);
  const [file, setFile] = useState('SKILL.md');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState('');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const view = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected && !creating && !editing) {
      heading.current?.focus({ preventScroll: true });
      view.current?.scrollIntoView?.({ block: 'start' });
    }
  }, [selected, creating, editing]);
  const platformKeys = new Set(platform.map(p => p.key));
  const fromSpace = (i: SpaceItem): Row => ({ id: (i.isOwn ? 'own/' : 'shared/' + i.owner + '/') + i.key, origin: i.isOwn ? 'own' : 'shared', key: i.key, title: i.title, version: /^---\r?\n[\s\S]*?^version:\s*['"]?([\w.-]+)/m.exec(i.content)?.[1] ?? String(i.version), owner: i.owner,
    files: folderOf(i), text: textOf(i), content: i.content, summary: folderOf(i) ? undefined : frontmatterDescription(i.content), item: i });
  const rows: Row[] = [
    // las copias viejas `shared` propias de skills de plataforma se ignoran: la fuente es el repo
    ...items.filter(i => !(i.isOwn && i.visibility === 'shared' && platformKeys.has(i.key))).map(fromSpace),
    ...shared.filter(i => !i.isOwn).map(fromSpace),
    ...platform.map((p): Row => ({ id: 'platform/' + p.key, origin: 'platform', key: p.key, title: p.title || p.key, version: p.version, owner: '', files: p.files,
      text: withoutFrontmatter(p.files['SKILL.md'] ?? ''), content: p.files['SKILL.md'] ?? '', summary: p.description || undefined })),
  ];
  const skill = rows.find(r => r.id === selected);
  const folder = skill?.files ?? null;
  const body = skill?.text ?? '';
  const editable = !!skill && skill.origin === 'own' && !folder;   // las skills con código se editan desde el chat (skill save)
  const visible = rows.filter(r => (filter === 'all' || (filter === 'mine' ? r.origin === 'own' : filter === 'shared' ? r.origin === 'shared' : r.origin === 'platform')) &&
    (r.title + ' ' + r.text).toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  const open = (r: Row) => {
    setSelected(r.id); setTab('summary'); setSource(false); setFile('SKILL.md'); setError(''); setConfirmDelete(false);
  };
  const back = () => { setSelected(null); setCreating(false); setEditing(false); setError(''); setConfirmDelete(false); };
  const persist = async () => {
    const key = creating ? keyFromTitle(title) : skill?.key;
    if (!key || (!creating && !editable)) return;
    if (creating && items.some(i => i.key === key)) { setError('Ya hay una skill con ese nombre.'); return; }
    setBusy(true); setError('');
    try {
      await saveSpaceItem('skill', key, { title: creating ? title.trim() : skill!.title, content: draft, format: 'markdown', visibility: creating ? 'private' : skill!.item!.visibility });
      setCreating(false); setEditing(false); setSelected('own/' + key); setTab('content'); setSource(false); onChanged();
    } catch { setError('No se pudo guardar la skill. Tus cambios siguen acá para reintentar.'); }
    finally { setBusy(false); }
  };
  const toggleShared = async () => {
    if (!skill?.item || skill.origin !== 'own') return;
    setBusy(true); setError('');
    try {
      await saveSpaceItem('skill', skill.key, { title: skill.item.title, content: skill.item.content, format: skill.item.format, visibility: skill.item.visibility === 'shared' ? 'private' : 'shared' });
      onChanged();
    } catch { setError('No se pudo cambiar con quién se comparte la skill. Intentá de nuevo.'); }
    finally { setBusy(false); }
  };
  const toggleOff = async () => {
    if (!skill || !canDisable) return;
    setBusy(true); setError('');
    try { await saveDisabledSkills(isOff ? disabled.filter(k => k !== skill.key) : [...disabled, skill.key]); onChanged(); }
    catch { setError('No se pudo guardar la preferencia. Intentá de nuevo.'); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    if (!skill || !editable) return;
    setBusy(true); setError('');
    try { await deleteSpaceItem('skill', skill.key); back(); onChanged(); }
    catch { setError('No se pudo borrar la skill. Intentá de nuevo.'); }
    finally { setBusy(false); }
  };
  let fence = '';
  const sections: string[] = [];
  for (const line of body.split('\n') ?? []) {
    const marker = line.trim().match(/^(`{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = '';
      continue;
    }
    if (!fence && /^#{1,3}\s/.test(line)) sections.push(line.replace(/^#+\s+/, ''));
  }
  const shownFile = folder && file in folder ? file : 'SKILL.md';
  const isMarkdown = !folder || shownFile.endsWith('.md');
  const isFolderMd = !!folder && shownFile === 'SKILL.md';
  const shownText = folder ? (folder[shownFile] ?? '') : (skill?.content ?? '');
  const isOff = !!skill && disabled.includes(skill.key);
  const canDisable = !!skill && !(skill.origin === 'platform' && ALWAYS_ON_SKILLS.includes(skill.key));
  const date = skill?.item && new Date(skill.item.updatedAt);
  const updated = date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString('es-AR') : null;

  return <div className="skills-view" ref={view}>
    {error && <p className="settings-error" role="alert">{error}</p>}
    {creating || editing ? <>
      <h2>{creating ? 'Nueva skill' : skill?.title}</h2>
      <p className="skills-muted">Definí qué pedido atiende, qué necesita y cómo responde.</p>
      {creating && <label className="skills-label">Nombre<input autoFocus value={title} onChange={e => setTitle(e.target.value)} placeholder="Nombre de la skill" disabled={busy}/></label>}
      <label className="skills-label">Instrucciones en Markdown<textarea autoFocus={!creating} value={draft} onChange={e => setDraft(e.target.value)} disabled={busy}/></label>
      <div className="skills-actions"><button className="settings-action" disabled={busy} onClick={() => { setCreating(false); setEditing(false); setError(''); }}>Cancelar</button>
        <button className="settings-action is-primary" disabled={busy || !draft.trim() || (creating ? !title.trim() : draft === skill?.content)} onClick={persist}>{busy ? 'Guardando…' : creating ? 'Crear' : 'Guardar cambios'}</button></div>
    </> : skill ? <>
      <button className="skills-back" onClick={back}><ArrowLeft size={18}/> Todas las skills</button>
      <header className="skills-detail-header"><span className="skills-icon"><BookOpen size={26}/></span><div><h2 ref={heading} tabIndex={-1}>{skill.title.replace(/_/g, ' ')}</h2>
        <p className="skills-muted">{originLabel(skill)} · Versión {skill.version}{updated && ` · Actualizada el ${updated}`}{isOff && ' · Desactivada'}</p></div>
        {editable && <button className="settings-action" onClick={() => { setDraft(skill.content); setEditing(true); }}>Editar skill</button>}
        {canDisable && <button className="settings-action" disabled={busy} onClick={toggleOff}>{isOff ? 'Activar' : 'Desactivar para mí'}</button>}</header>
      {skill.origin === 'own' && skill.item && <label className="skills-label"><input type="checkbox" checked={skill.item.visibility === 'shared'} disabled={busy} onChange={toggleShared}/> Compartida con el equipo</label>}
      <div className="skills-tabs" role="tablist" aria-label="Detalle de la skill" onKeyDown={e => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        const next = e.key === 'Home' ? 'summary' : e.key === 'End' ? 'content' : tab === 'summary' ? 'content' : 'summary';
        setTab(next);
        e.currentTarget.querySelector<HTMLButtonElement>(`#skill-${next}-tab`)?.focus();
      }}>
        <button role="tab" id="skill-summary-tab" tabIndex={tab === 'summary' ? 0 : -1} aria-selected={tab === 'summary'} aria-controls="skill-panel" onClick={() => setTab('summary')}>Resumen</button>
        <button role="tab" id="skill-content-tab" tabIndex={tab === 'content' ? 0 : -1} aria-selected={tab === 'content'} aria-controls="skill-panel" onClick={() => setTab('content')}>Contenido</button>
      </div>
      <div role="tabpanel" id="skill-panel" aria-labelledby={tab === 'summary' ? 'skill-summary-tab' : 'skill-content-tab'}>
        {tab === 'summary' ? <div className="skills-summary"><section><h3>Descripción</h3><Markdown text={skill.summary ?? description(body)} fontSize={18}/>
          {sections.length > 0 && <><h3>Qué incluye</h3><ul>{sections.map((s, n) => <li key={n}>{s}</li>)}</ul></>}
          <button className="settings-action" onClick={() => setTab('content')}>Ver contenido completo <ChevronRight size={18}/></button></section>
          <aside><h3>Origen</h3><p>{skill.origin === 'own' ? 'Creada por vos' : skill.origin === 'shared' ? `Publicada por ${skill.owner}` : 'Skill de la plataforma'}</p><p className="skills-muted">{editable ? (skill.item?.visibility === 'shared' ? 'Podés editar sus instrucciones; el equipo la usa tal como la guardes.' : 'Podés editar sus instrucciones.') : skill.origin === 'platform' ? 'Se lee del repositorio de la plataforma. Es de solo lectura.' : folder ? 'Incluye código. Se edita desde el chat; acá se consulta.' : 'Disponible para consultar. Sus instrucciones son de solo lectura.'}</p></aside>
        </div> : <div className="skills-content">
          {folder && <ul className="skills-files" aria-label="Archivos de la skill">{fileOrder(Object.keys(folder)).map(n => <li key={n}><button aria-pressed={n === shownFile} onClick={() => { setFile(n); setSource(false); }}>{n}</button></li>)}</ul>}
          <div className="skills-filebar"><span>{folder ? shownFile : 'Instrucciones'}</span>{isMarkdown && <div className="prefs-segmented">
          <button aria-label="Vista previa" aria-pressed={!source} onClick={() => setSource(false)}><Eye size={18}/><span>Vista previa</span></button>
          <button aria-label="Código Markdown" aria-pressed={source} onClick={() => setSource(true)}><Code size={18}/><span>Markdown</span></button></div>}</div>
          <article className="skills-document">{source || !isMarkdown ? <pre>{shownText}</pre> : <Markdown text={isFolderMd || !folder ? withoutFrontmatter(shownText) : shownText} fontSize={18}/>}</article></div>}
      </div>
      {editable && <footer className="skills-delete">{confirmDelete ? <><span>¿Borrar esta skill?</span><button className="settings-action" disabled={busy} onClick={() => setConfirmDelete(false)}>Cancelar</button><button className="settings-action is-danger" disabled={busy} onClick={remove}>{busy ? 'Borrando…' : 'Confirmar borrado'}</button></> : <button className="skills-back" onClick={() => setConfirmDelete(true)}>Borrar skill</button>}</footer>}
    </> : <>
      <div className="skills-toolbar"><div className="prefs-segmented" aria-label="Filtrar skills">{[['all', 'Todas'], ['mine', 'Tuyas'], ['shared', 'Compartidas conmigo'], ['platform', 'De la plataforma']].map(([key, label]) => <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>{label}</button>)}</div>
        <button className="settings-action is-primary" onClick={() => { setCreating(true); setTitle(''); setDraft(SKILL_TEMPLATE); setError(''); }}><Plus size={19}/> Nueva skill</button></div>
      <label className="skills-search"><Search size={20}/><input aria-label="Buscar skills" placeholder="Buscar por nombre o contenido" value={query} onChange={e => setQuery(e.target.value)}/></label>
      <p className="skills-muted" role="status">{visible.length} {visible.length === 1 ? 'skill' : 'skills'}</p>
      {platformError && <p className="skills-muted" role="status">No se pudieron cargar las skills de la plataforma</p>}
      <ul className="skills-list">{visible.map(i => <li key={i.id}><button onClick={() => open(i)}><span className="skills-icon"><BookOpen size={17}/></span><span className="skills-row-body"><strong>{i.title.replace(/_/g, ' ')}</strong><span>{originLabel(i)}{hasCode(i) ? ' · Con código' : ''}{disabled.includes(i.key) ? ' · Desactivada' : ''} · {(i.summary ?? description(i.text)).replace(/[*#`]/g, '')}</span></span><span className="skills-version">v{i.version}</span><ChevronRight size={17}/></button></li>)}</ul>
      {!visible.length && <div className="skills-empty"><BookOpen size={32}/><h3>{rows.length ? 'No hay skills que coincidan' : 'Todavía no hay skills'}</h3><p>{rows.length ? 'Probá otro nombre o cambiá el filtro.' : 'Creá la primera con «Nueva skill».'}</p></div>}
    </>}
  </div>;
}
