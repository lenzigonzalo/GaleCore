import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pencil, Save, ArrowLeft, Bot, Check, ChevronDown, ChevronRight, Clock3, Copy, ExternalLink, HelpCircle, Play, Plus, Trash2, X } from 'lucide-react';
import './Agentes.css';
import { DataTable } from '../components/common/DataTable';
import { Status } from '../components/common/Status';
import { Markdown } from '../components/settings/Markdown';
import { deleteSpaceItem, fetchSpace, saveSpaceItem, SpaceItem } from '../api/space';
import { applyLabAgents } from '../api/lab';
import { AgentRun, apiMessage, fetchRuns } from '../api/agents';
import { useAgentProjects } from './agentProjects';
import { AgentFlow, FlowConfig, FlowRun } from './AgentFlow';

/**
 * Agentes (GC-0009): lo que corre solo con las instrucciones del trader — si está prendido, si su último
 * resultado está al día, cuándo corrió, qué encontró — y el botón para prenderlo o apagarlo.
 *
 * Los datos son las piezas `agent` del espacio del trader, que GaleCore-AI publica desde la PC donde corren
 * (cada 5 minutos y después de cada cambio). El monitor no llega a esa PC: prender o apagar escribe un pedido
 * en la pieza (`request`) y GaleCore-AI lo aplica en la próxima pasada. Hasta entonces se muestra como pedido.
 */

interface LastRun {
  at: string; result: string; invoked_by?: string; duration_s?: number; model?: string; cost_usd?: number;
  reason?: string; error?: string; failed: boolean; findings?: string | null; truncated?: boolean;
}
interface Agent {
  id: string; capability: string; status: 'active' | 'paused' | 'cancelled' | 'pending'; schedule: string;
  skills?: string[]; runs_on?: string; trigger_id?: string | null; routine_url?: string | null;   // WS-0079: agente en la nube (rutina de claude.ai)
  strategy?: string | null; objective: string; state: string; state_detail?: string; created_at?: string;
  next_expected_at?: string | null; last_run?: LastRun | null; runs: number; findings?: string | null;
  result_ref?: string | null; request?: AgentRequest; request_error?: string; request_error_at?: string; failed_request?: AgentRequest; capability_error?: string;
  history?: LastRun[]; history_total?: number; model?: string | null; model_default?: string; editable?: boolean; model_editable?: boolean;
  schedule_spec?: ScheduleSpec; delivery?: string[]; tools?: string[] | null; tools_available?: string[] | null;
  skill_scripts?: { skill: string; scripts: { script: string; last_run?: { at: string; ok: boolean; error?: string | null } | null }[] } | null;
}

interface ScheduleSpec { frequency: string; time?: string; days?: string[]; minutes?: number; timezone: string }
interface NewCloudAgentData { name: string; objective: string; schedule_spec: ScheduleSpec; skills?: string[] }

interface AgentSettingsChange { skills?: string[]; objective?: string; model?: string | null; schedule?: ScheduleSpec; schedule_spec?: ScheduleSpec; tools?: string[] | null; delivery?: string[] }
interface AgentRequest { status?: 'active' | 'paused'; settings?: AgentSettingsChange; create?: { id: string; objective: string; schedule_spec: ScheduleSpec; skills?: string[] }; run?: boolean; delete?: boolean; at?: string; approved_at?: string }

/**
 * WS-0133: Claude Code pide la aprobación de una persona para crear, cambiar o ejecutar una rutina de claude.ai.
 * Un clic en esta página es esa aprobación (`approved_at` = `at` del pedido); pausar no la necesita. Lo pedido desde
 * el chat o por el sistema espera el clic en «Aprobar». Misma regla que `agent_cloud.approved` en galecore-ai.
 */
function awaitingApproval(a: Agent): boolean {
  const r = a.request;
  if (a.runs_on !== 'cloud' || !r || !(r.create || r.settings || r.status || r.run || r.delete)) return false;
  if (r.at && r.approved_at === r.at) return false;
  return !(r.status === 'paused' && !r.create && !r.settings && !r.run && !r.delete);
}

/** Qué hace en claude.ai el pedido que espera aprobación, en una frase. */
function approvalText(r: AgentRequest): string {
  if (r.create) return 'crear su rutina en claude.ai';
  if (r.delete) return 'pausar su rutina y sacarlo de la lista';
  if (r.settings && !Object.keys(r.settings).length) return 'reescribir su rutina con la clave nueva de agentes';
  if (r.settings) return 'aplicar los cambios a su rutina';
  if (r.status === 'active') return 'activar su rutina';
  return 'ejecutar su rutina';
}

/** WS-0133: un pedido que no salió de un clic tuyo; aprobarlo lo deja para que el Lab lo aplique tal cual. */
function ApprovalNeeded({ a, busy, onApprove, long }: { a: Agent; busy: boolean; onApprove: () => void; long?: boolean }) {
  return <span className="agents-uncreated" role="status">
    <span>{long && a.request ? `Espera tu aprobación para ${approvalText(a.request)}. Corre con tu cuenta de claude.ai.` : 'Espera tu aprobación'}</span>
    <button type="button" className="agents-text-button" disabled={busy} onClick={onApprove}>Aprobar</button>
  </span>;
}

// BF-0023: sin recarga periódica. La pestaña carga al abrir y, después de un pedido, a los 20 s y a los 90 s.
const APPLY_RELOAD_MS = [20_000, 90_000];
// BF-0036: mientras un pedido aprobado se está aplicando (crear, editar, ejecutar, pausar; el Lab puede tardar si está
// con otro), la pestaña se relee cada 15 s, como mucho 5 min desde el pedido; sin pedidos en curso, nada.
const IN_FLIGHT_RELOAD_MS = 15_000;
const IN_FLIGHT_MAX_MS = 5 * 60_000;
function inFlight(a: Agent, now: number): boolean {
  const at = Date.parse(a.request?.at ?? '');
  return a.runs_on === 'cloud' && a.status !== 'cancelled' && !!a.request && !awaitingApproval(a) && now - at < IN_FLIGHT_MAX_MS;
}

const WHAT: Record<string, string> = {
  supervisor: 'Avisos de estrategias', scheduled_report: 'Informe o vigilancia', strategy_followup: 'Seguimiento de estrategia', market_story: 'Resumen del mercado',
};

const TICKERS = new Set(['spy', 'qqq', 'iwm', 'tlt', 'gex', 'vix', 'pcs', 'rpf']);

/** «gamma-spy-diaria» → «Gamma SPY diaria»: el id es lo único legible cuando la tarea no tiene un tipo conocido. */
function humanize(id: string): string {
  const words = id.split(/[-_]+/).filter(Boolean).map(w => (TICKERS.has(w.toLowerCase()) ? w.toUpperCase() : w.toLowerCase()));
  const text = words.join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** La frecuencia como la publica la PC, en castellano: «(America/New_York)» → «, hora de Nueva York». */
function scheduleText(schedule?: string): string {
  if (!schedule) return 'Sin frecuencia publicada';
  const text = schedule
    .replace(/^de lunes a viernes/i, 'lun a vie').replace(/ a las /, ', ')
    .replace(/\s*\(America\/New_York\)/, ' NY').replace(/\s*\(America\/Argentina\/Buenos_Aires\)/, ' ARG').replace(/ Nueva York\)/, ' NY)');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Lo que costó una corrida: «US$ 0,12», «< US$ 0,01», «Sin costo» (0, sin modelo) o nada si no se informó. */
function costText(usd?: number | null): string | null {
  if (usd == null) return null;
  if (usd === 0) return 'Sin costo';
  if (usd < 0.01) return '< US$ 0,01';
  return `US$ ${usd.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const muted: React.CSSProperties = { fontSize: 13, color: 'var(--text-muted)' };

const parse = (s: string): Agent | null => { try { return JSON.parse(s); } catch { return null; } };

function when(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const weekday = d.toLocaleDateString('es-AR', { weekday: 'short' }).replace('.', '');
  return `${weekday} ${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}, ${hhmm(d)}`;
}

function hhmm(d: Date): string {
  return d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}

// Margen para que una corrida programada arranque y se publique (GaleCore-AI publica cada 5 min).
const SILENCE_MS = 40 * 60_000;

/**
 * El estado lo calcula la PC al publicar: con la PC apagada no se publica nada y lo guardado se vuelve viejo
 * (un «Al día» del viernes sigue ahí el lunes). Si ya pasó la próxima corrida esperada y no llegó nada nuevo,
 * se dice eso en vez del estado guardado.
 */
function silent(a: Agent): boolean {
  if (a.status !== 'active' || !a.next_expected_at) return false;
  const next = new Date(a.next_expected_at).getTime();
  return !Number.isNaN(next) && Date.now() > next + SILENCE_MS;
}

/** El botón de prender/apagar, o el pedido que espera aplicarse en la PC. */
function Toggle({ a, onRequest, busy }: { a: Agent; onRequest: (status: 'active' | 'paused') => void; busy: boolean }) {
  if (a.status === 'cancelled') return <span style={muted}>Cancelado</span>;
  // El supervisor (WS-0007) corre con la publicación de cada 5 minutos: no es una tarea que se prenda o apague.
  if (a.capability === 'supervisor') return <span style={muted}>Siempre activo</span>;
  // WS-0106: en la nube el estado se escribe directo (sin pedido); un pedido viejo de estado no muestra «Pausando…».
  const pending = a.runs_on !== 'cloud' && a.request && a.request.status !== a.status ? a.request.status : null;
  // WS-0133: en la nube, sin rutina y con un pedido en curso (crear o Reintentar), se está creando; nunca «Activo».
  if (a.request?.create || (a.runs_on === 'cloud' && !a.trigger_id && a.request && !a.request.delete)) return <span style={{ ...muted, color: 'var(--text-secondary)' }}>Creando…</span>;
  if (pending || a.request?.settings) {
    return (
      <span style={{ ...muted, color: 'var(--text-secondary)' }}>
        {a.status === 'active' ? 'Activo' : 'En pausa'} · {a.request?.settings ? 'Cambios pendientes' : pending === 'active' ? 'Activación pendiente' : 'Pausa pendiente'}
      </span>
    );
  }
  // Un agente en la nube sin rutina no corre aunque su estado diga activo: se muestra así y se vuelve a pedir.
  if (a.runs_on === 'cloud' && !a.trigger_id && !a.request) return <span className="agents-uncreated">
    <span>Sin crear</span><button type="button" className="agents-text-button" disabled={busy} onClick={() => onRequest('active')}>Reintentar</button>
  </span>;
  const on = a.status === 'active';
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={on ? 'Pausar tarea' : 'Activar tarea'}
      className="agents-toggle" disabled={busy}
      onClick={() => onRequest(on ? 'paused' : 'active')}>
      <span>{on ? 'Activo' : 'En pausa'}</span><i aria-hidden="true"><span /></i>
    </button>
  );
}

const DAY_LABELS: [string, string][] = [['mon', 'Lun'], ['tue', 'Mar'], ['wed', 'Mié'], ['thu', 'Jue'], ['fri', 'Vie'], ['sat', 'Sáb'], ['sun', 'Dom']];
const ZONES: [string, string][] = [['America/New_York', 'Nueva York'], ['America/Argentina/Buenos_Aires', 'Buenos Aires']];
function slug(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').split('-').slice(0, 8).join('-').slice(0, 48).replace(/-+$/, '');
}

const FREQ_OPTIONS: [string, string][] = [['daily', 'Todos los días'], ['weekdays', 'De lunes a viernes'], ['days', 'Días elegidos'], ['market_hours', 'Cada 1 h en rueda']];
const MARKET_SCHEDULE: ScheduleSpec = { frequency: 'market_hours', minutes: 60, timezone: 'America/New_York' };
const isEditableSchedule = (sp?: ScheduleSpec) => !sp || ['daily', 'weekdays', 'days'].includes(sp.frequency);

/** Cuándo corre: todos los días, de lunes a viernes, días elegidos (a una hora y zona) o cada 1 h en rueda. */
function ScheduleFields({ value, onChange, market }: { value: ScheduleSpec; onChange: (v: ScheduleSpec) => void; market?: boolean }) {
  const days = value.days ?? [];
  const toggle = (d: string) => onChange({ ...value, days: days.includes(d) ? days.filter(x => x !== d) : [...days, d] });
  return <fieldset className="agents-fieldset"><legend>Cuándo corre</legend>
    <select aria-label="Frecuencia" value={value.frequency} onChange={e => onChange(e.target.value === 'market_hours' ? MARKET_SCHEDULE
      : { ...value, frequency: e.target.value, time: value.time ?? '09:00', minutes: undefined, days: e.target.value === 'days' ? (days.length ? days : ['mon']) : undefined })}>
      {FREQ_OPTIONS.filter(([v]) => market || v !== 'market_hours').map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
    {value.frequency === 'days' && <div className="agents-days" role="group" aria-label="Días">{DAY_LABELS.map(([d, l]) => <label key={d} className={days.includes(d) ? 'on' : ''}><input type="checkbox" checked={days.includes(d)} onChange={() => toggle(d)} />{l}</label>)}</div>}
    {value.frequency !== 'market_hours' && <div className="agents-when"><label>Hora<input type="time" value={value.time ?? '09:00'} onChange={e => onChange({ ...value, time: e.target.value })} required /></label>
      <label>Zona<select value={value.timezone} onChange={e => onChange({ ...value, timezone: e.target.value })}>{ZONES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label></div>}
  </fieldset>;
}

/** Skills del espacio (propias y compartidas), con código o sólo markdown; el agente baja la carpeta completa. */
interface SkillOption { key: string; title: string; description: string; code: boolean; shared: boolean }
const SKILLS_MAX = 5;

/** Descripción de una skill: `description` del frontmatter de su SKILL.md (skill-folder/1) o primera línea de texto de la pieza. */
function skillInfo(i: SpaceItem): { description: string; code: boolean } {
  let md = i.content ?? '';
  let code = false;
  if (i.format === 'json') {
    try {
      const files = (JSON.parse(i.content) as { files?: Record<string, string> }).files ?? {};
      md = typeof files['SKILL.md'] === 'string' ? files['SKILL.md'] : '';
      code = Object.keys(files).some(f => /^scripts\/[^/]+\.py$/.test(f));
    } catch { md = ''; }
  }
  const front = /^---\s*\r?\n([\s\S]*?)\r?\n---/.exec(md);
  if (front) {
    const d = /^description:\s*(.+)$/m.exec(front[1]);
    return { description: d ? d[1].trim().replace(/^["']|["']$/g, '') : '', code };
  }
  const line = md.split(/\r?\n/).map(l => l.trim()).find(l => l && !l.startsWith('#') && l !== '---');
  return { description: line ?? '', code };
}

function skillOptions(items: SpaceItem[]): SkillOption[] {
  const out: SkillOption[] = [];
  for (const i of items) if (i.kind === 'skill' && !out.some(o => o.key === i.key)) out.push({ key: i.key, title: i.title, ...skillInfo(i), shared: !i.isOwn });
  return out;
}

/** Selector con buscador: varias a la vez, sólo las que todavía no están elegidas, hasta el tope. */
function SkillPicker({ options, taken, onAdd, onClose }: { options: SkillOption[]; taken: string[]; onAdd: (keys: string[]) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<string[]>([]);
  const room = SKILLS_MAX - taken.length;
  const needle = q.trim().toLowerCase();
  const rows = options.filter(o => !taken.includes(o.key) && (!needle || `${o.title} ${o.description}`.toLowerCase().includes(needle)));
  const toggle = (k: string) => setSel(sel.includes(k) ? sel.filter(x => x !== k) : [...sel, k]);
  return <div className="agents-modal-backdrop" onClick={e => { e.stopPropagation(); onClose(); }}>
    <div className="agents-modal" role="dialog" aria-modal="true" aria-labelledby="skill-picker-title" onClick={e => e.stopPropagation()}
      onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <div className="agents-modal-title"><h2 id="skill-picker-title">Añadir skill</h2><button type="button" aria-label="Cerrar" onClick={onClose}><X size={20} /></button></div>
      <input className="agents-skill-search" type="search" aria-label="Buscar skill" placeholder="Buscar" autoFocus value={q} onChange={e => setQ(e.target.value)} />
      <ul className="agents-skill-list">{rows.map(o => {
        const on = sel.includes(o.key);
        const off = !on && sel.length >= room;
        return <li key={o.key}><label className={`agents-skill-row${on ? ' on' : ''}${off ? ' off' : ''}`}>
          <input type="checkbox" checked={on} disabled={off} onChange={() => toggle(o.key)} aria-label={o.title} />
          <span className="agents-skill-text"><strong>{o.title}</strong>{o.description && <span>{o.description}</span>}</span>
          {o.code && <em className="agents-skill-tag">Con cálculo</em>}{o.shared && <em className="agents-skill-tag">Compartida</em>}
        </label></li>;
      })}</ul>
      <div className="agents-edit-actions"><button className="agents-primary" type="button" disabled={!sel.length} onClick={() => onAdd(sel)}>
        {room <= 0 ? `Máximo ${SKILLS_MAX}` : sel.length >= room ? `Añadir (${sel.length}, máximo ${SKILLS_MAX})` : `Añadir (${sel.length})`}</button>
        <button className="agents-text-button" type="button" onClick={onClose}>Cancelar</button></div>
    </div></div>;
}

function SkillFields({ value, options, onChange }: { value: string[]; options: SkillOption[]; onChange: (v: string[]) => void }) {
  const [adding, setAdding] = useState(false);
  const full = value.length >= SKILLS_MAX;
  return <fieldset className="agents-fieldset"><legend>Skills</legend>
    {!!value.length && <ul className="agents-skill-chosen">{value.map(k => {
      const o = options.find(x => x.key === k) ?? { key: k, title: k, description: '', code: false, shared: false };
      return <li key={k}><span className="agents-skill-text"><strong>{o.title}</strong>{o.description && <span>{o.description}</span>}</span>
        <button type="button" aria-label={`Quitar ${o.title}`} onClick={() => onChange(value.filter(x => x !== k))}><X size={16} /></button></li>;
    })}</ul>}
    <button className="agents-text-button" type="button" disabled={full} onClick={() => setAdding(true)}><Plus size={14} />Añadir skill</button>
    {adding && <SkillPicker options={options} taken={value} onAdd={keys => { onChange([...value, ...keys].slice(0, SKILLS_MAX)); setAdding(false); }} onClose={() => setAdding(false)} />}
  </fieldset>;
}

function DeliveryFields({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const lib = value.includes('biblioteca');
  return <fieldset className="agents-fieldset"><legend>Dónde deja el resultado</legend>
    <label className="agents-check"><input type="checkbox" checked disabled />Historial de corridas</label>
    <label className="agents-check"><input type="checkbox" checked={lib} onChange={() => onChange(lib ? ['historial'] : ['historial', 'biblioteca'])} />Informe en el proyecto Biblioteca del chat</label>
  </fieldset>;
}

const toolLabel = (rule: string) => rule.replace(/^Bash\(python -B -m galecore_ai\.adapters\.cli /, '').replace(/:\*\)$/, '').replace(/^Bash\(python -B /, 'script ');

const DELIVERY_LABELS: Record<string, string> = { historial: 'Historial de corridas', biblioteca: 'Biblioteca del chat' };

/** La ruta configurada de un agente, sólo con lo que publica (WS-0133, etapa 2). */
function flowConfig(a: Agent, title: string, skills: SkillOption[]): FlowConfig {
  const uses: FlowConfig['uses'] = (a.skills ?? []).map(k => ({ label: skills.find(o => o.key === k)?.title ?? humanize(k), kind: 'Skill' as const }));
  if (a.skill_scripts) uses.push({ label: humanize(a.skill_scripts.skill), kind: 'Método' });
  (a.tools ?? a.tools_available ?? []).filter(r => r !== 'Read').forEach(r => uses.push({ label: toolLabel(r), kind: 'Herramienta' }));
  if (!uses.length && WHAT[a.capability]) uses.push({ label: WHAT[a.capability], kind: 'Capacidad' });
  return {
    trigger: scheduleText(a.schedule), agent: title, uses,
    model: a.model_editable ? a.model || `Automático · ${a.model_default || 'según la tarea'}` : a.model ?? null,
    delivery: (a.delivery ?? ['historial']).map(k => ({ key: k, label: DELIVERY_LABELS[k] ?? humanize(k) })),
  };
}

const failedRun = (run: LastRun) => run.failed || ['FAILED', 'ERROR', 'INCOMPLETE'].includes(run.result);

/** Las corridas publicadas, recientes primero; sólo el último resultado si la PC todavía no publica el historial. */
function runRows(a: Agent): LastRun[] {
  // Old publishers only expose last_run. Never attach the prior good report to an incomplete attempt.
  return a.history ?? (a.last_run ? [{ ...a.last_run, findings: failedRun(a.last_run) ? null : a.findings }] : []);
}

const flowRun = (run: LastRun): FlowRun => ({ at: run.at, invoked_by: run.invoked_by, model: run.model, failed: failedRun(run),
  has_report: !!run.findings, cost: costText(run.cost_usd), duration_s: run.duration_s });

/** Las herramientas de lectura de la skill: se pueden quitar, nunca sumar. */
function ToolFields({ available, value, onChange }: { available: string[]; value: string[]; onChange: (v: string[]) => void }) {
  const rules = available.filter(r => r !== 'Read');
  return <fieldset className="agents-fieldset"><legend>Herramientas que usa</legend>
    {rules.map(r => <label className="agents-check" key={r}><input type="checkbox" checked={value.includes(r)} onChange={() => onChange(value.includes(r) ? value.filter(x => x !== r) : [...value, r])} /><code>{toolLabel(r)}</code></label>)}
    <small>Sólo lectura. Podés quitar herramientas; no se suman fuera de la skill.</small>
  </fieldset>;
}

function taskTitle(a: Agent, title: string): string {
  if (a.runs_on === 'cloud') return a.id;
  if (title && title !== a.id && !title.startsWith(a.id + ' (') && !title.includes('_')) return title.replace(/\s*\([^)]*\)$/, '');
  return WHAT[a.capability] ? `${WHAT[a.capability]}${a.strategy ? ' · ' + a.strategy.split('_')[0].toUpperCase() : ''}` : humanize(a.id);
}

const SLUG = /^[a-z0-9]+(?:[-_][a-z0-9]+)+$/;

function agentPurpose(a: Agent, skills: SkillOption[] = []) {
  const opening = a.objective?.trim().split(/\r?\n|(?<=[.!?])\s/, 1)[0];
  // Una clave suelta («contagio-detector») no es un propósito: se muestra como la skill o como texto legible.
  if (opening && SLUG.test(opening)) return skills.find(skill => skill.key === opening)?.title ?? humanize(opening);
  if (opening && opening.length <= 112 && !/^(?:[-*#>`]|\d+\.)|[`*_]/.test(opening)) return opening;
  return WHAT[a.capability] ?? skills.find(skill => a.skills?.includes(skill.key))?.title;
}

function resultLabel(run: LastRun): string {
  if (run.failed || run.result === 'FAILED' || run.result === 'ERROR') return 'No se completó';
  if (run.result === 'INCOMPLETE') return 'Análisis incompleto';
  if (run.result === 'DEGRADED') return 'Requiere atención';
  return 'Completada';
}

function resultTone(run: LastRun): string {
  const label = resultLabel(run);
  return label === 'Completada' ? '' : label === 'Requiere atención' ? 'agents-warn' : 'agents-failed';
}

/** Qué está pasando con el agente ahora; no dice si está habilitado (eso es el interruptor) ni cómo le fue (la última ejecución). */
function AgentActivity({ a, runs }: { a: Agent; runs?: AgentRun[] | null }) {
  if (a.request?.run && !a.request_error) return <Status tone="info">Ejecución pedida</Status>;
  if (isCloud(a)) {
    if (!a.trigger_id) return <Status tone="off">Sin rutina</Status>;
    if (a.status === 'paused') return <Status tone="off">Sin actividad</Status>;
    if (runs?.[0]?.status === 'requested') return <Status tone="info">Ejecución pedida</Status>;
    return <Status tone="info">Programado</Status>;
  }
  if (silent(a) || a.state === 'MISSED') return <Status tone="warning">Corrida sin confirmar</Status>;
  if (a.state === 'RUNNING') return <Status tone="running">En ejecución</Status>;
  if (a.status === 'paused' || ['CURRENT', 'NOT_DUE_YET', 'FAILED'].includes(a.state)) return <Status tone="off">Sin actividad</Status>;
  if (a.state === 'DUE_NOW') return <Status tone="info">Esperando inicio</Status>;
  return <Status tone="off">Sin datos</Status>;
}

const CLOUD_RUN_TONE: Record<string, 'ok' | 'error' | 'warning' | 'off'> = { ok: 'ok', error: 'error', no_report: 'warning', skipped: 'off' };

/**
 * La última ejecución. «Nunca ejecutado», «sin datos» (no se pudo leer) y «No se completó» son tres cosas distintas:
 * en la nube las corridas no están en la pieza, se leen aparte (`runs`: undefined = leyendo, null = no se pudo leer).
 */
function LastRunSummary({ a, runs }: { a: Agent; runs?: AgentRun[] | null }) {
  if (isCloud(a)) {
    if (runs === undefined) return <span className="agents-secondary">Consultando…</span>;
    if (runs === null) return <span className="agents-secondary">Sin datos · no se pudo leer</span>;
    const last = runs.find(r => r.status !== 'requested');
    if (!last) return <span className="agents-secondary">{runs.length ? 'Ejecución pedida' : 'Nunca ejecutado'}</span>;
    const at = last.finished_at ?? last.created_at;
    return <div className="agents-run-summary">
      <Status tone={CLOUD_RUN_TONE[last.status] ?? 'off'}>{RUN_LABELS[last.status] ?? last.status}</Status>
      <time dateTime={at}>{when(at)}</time>
    </div>;
  }
  const run = a.last_run;
  if (!run) return <span className="agents-secondary">{a.runs === 0 ? 'Nunca ejecutado' : 'Sin datos'}</span>;
  const label = resultLabel(run);
  return <div className="agents-run-summary">
    <Status tone={label === 'Completada' ? 'ok' : label === 'No se completó' ? 'error' : 'warning'}>{label}</Status>
    <time dateTime={run.at}>{when(run.at)}</time>
  </div>;
}

function AgentProject({ a, item, catalog, onOpenProject }: {
  a: Agent; item: SpaceItem; catalog: ReturnType<typeof useAgentProjects>; onOpenProject?: (id: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const id = catalog.matchedLink(item.key, a.created_at)?.projectId ?? '';
  const project = catalog.projects.find(p => p.id === id);
  const save = async () => {
    if (draft === null || saving) return;
    setSaving(true);
    setError(false);
    try { await catalog.save(item, a.created_at, draft); setDraft(null); }
    catch { setError(true); }
    finally { setSaving(false); }
  };
  return <section>
    <div className="agents-section-heading"><h2>Proyecto</h2>{item.isOwn && draft === null && !catalog.error && !catalog.loading && (id || catalog.projects.length > 0) &&
      <button className="agents-text-button" onClick={() => setDraft(id)}>{id ? 'Cambiar proyecto' : 'Vincular proyecto'}</button>}
    </div>
    {project && !catalog.error && onOpenProject
      ? <button className="agents-name agents-project-link" onClick={() => onOpenProject(project.id)}>{project.label}<ChevronRight size={15} /></button>
      : <p>{catalog.loading ? 'Consultando proyectos…' : project?.label ?? (id ? 'Proyecto no disponible' : catalog.error ? 'Vínculo no verificado' : 'Sin proyecto vinculado')}</p>}
    {a.strategy && <p>Estrategia: {humanize(a.strategy)}</p>}
    {catalog.error && <p className="agents-error" role="alert">{catalog.error} <button className="agents-text-button" onClick={() => void catalog.load()}>Reintentar proyectos</button></p>}
    {draft !== null && <div className="agents-edit-form">
      <label htmlFor="agent-project">Proyecto vinculado</label>
      <select id="agent-project" value={draft} onChange={e => setDraft(e.target.value)} disabled={saving}>
        <option value="">Sin proyecto</option>
        {id && !project && <option value={id} disabled>Proyecto no disponible</option>}
        {catalog.projects.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
      </select>
      {error && <p className="agents-error" role="alert">No se pudo guardar el vínculo. Probá de nuevo.</p>}
      <div className="agents-edit-actions"><button className="agents-primary" disabled={saving || draft === id} onClick={() => void save()}>Guardar proyecto</button><button className="agents-text-button" disabled={saving} onClick={() => { setDraft(null); setError(false); }}>Cancelar</button></div>
    </div>}
  </section>;
}

function RunHistory({ a }: { a: Agent }) {
  const rows = runRows(a);
  const groups = new Map<string, LastRun[]>();
  rows.forEach(run => {
    const date = new Date(run.at);
    const long = Number.isNaN(date.getTime()) ? 'Fecha no informada' : date.toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
    const day = long.charAt(0).toUpperCase() + long.slice(1);
    groups.set(day, [...(groups.get(day) || []), run]);
  });
  return <section className="agents-history agents-panel"><h2>Corridas</h2>
    {!rows.length && <p className="agents-empty">Esta tarea todavía no corrió.</p>}
    {Array.from(groups, ([day, runs]) => <section className="agents-day" key={day}><h3>{day}</h3>{runs.map((run, i) => <details className="agents-run-group" key={run.at + i}>
      <summary><span className="agents-run-time">{Number.isNaN(new Date(run.at).getTime()) ? '' : hhmm(new Date(run.at))}</span><span className={`agents-run-copy ${resultTone(run)}`}><strong>{resultLabel(run)}</strong></span>{run.model && <span className="agents-run-model">{run.model}</span>}<ChevronDown size={17} /></summary>
      <div className="agents-result">
        {run.findings ? <Markdown text={run.findings} fontSize={15} /> : <p className="agents-secondary">{run.result === 'INCOMPLETE' ? 'Se guardaron los datos de la corrida, pero no se pudo generar un análisis válido.' : 'Esta corrida no tiene un informe disponible.'}</p>}
        {run.truncated && <p className="agents-secondary">Vista resumida. El informe completo queda guardado en GaleCore-AI.</p>}
        {(run.error || run.reason) && <details className="agents-technical"><summary>Detalles de la corrida</summary><p>{run.error || run.reason}</p></details>}
        <div className="agents-run-meta"><span>{run.invoked_by === 'scheduler' || run.invoked_by === 'vps' ? 'Automática' : run.invoked_by ? 'Manual' : 'Origen no informado'}</span>{run.duration_s != null && <span>{Math.round(run.duration_s)} s</span>}{costText(run.cost_usd) && <span>{costText(run.cost_usd)}</span>}</div>
      </div>
    </details>)}</section>)}
    <p className="agents-history-note">{a.history_total ?? a.runs} {(a.history_total ?? a.runs) === 1 ? 'corrida registrada.' : 'corridas registradas.'}{a.history && (a.history_total ?? a.runs) > rows.length ? ` Mostrando las últimas ${rows.length}.` : ''}{!a.history && a.runs > 1 ? ' El historial anterior todavía no se publicó desde tu PC.' : ''}</p>
  </section>;
}

const sameList = (x: string[], y: string[]) => x.length === y.length && x.every(v => y.includes(v));

function AgentSettings({ a, busy, onSave }: { a: Agent; busy: boolean; onSave: (settings: AgentSettingsChange) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [objective, setObjective] = useState(a.objective);
  const [model, setModel] = useState(a.model || '');
  const [schedule, setSchedule] = useState<ScheduleSpec>(a.schedule_spec ?? { frequency: 'daily', time: '09:00', timezone: 'America/New_York' });
  const [tools, setTools] = useState<string[]>(a.tools ?? []);
  const [delivery, setDelivery] = useState<string[]>(a.delivery ?? ['historial']);
  const pending = !!a.request;
  const scheduleEditable = a.editable && a.capability !== 'supervisor' && isEditableSchedule(a.schedule_spec) && !!a.schedule_spec;
  const edit = () => { setObjective(a.objective); setModel(a.model || ''); if (a.schedule_spec) setSchedule(a.schedule_spec); setTools(a.tools ?? []); setDelivery(a.delivery ?? ['historial']); setEditing(true); };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const change: AgentSettingsChange = {};
    if (objective.trim() !== a.objective.trim()) change.objective = objective.trim();
    if (a.model_editable && model !== (a.model || '')) change.model = model || null;
    if (scheduleEditable && JSON.stringify(schedule) !== JSON.stringify(a.schedule_spec)) change.schedule = schedule;
    if (a.tools_available && !sameList(tools, a.tools ?? [])) change.tools = sameList(tools, a.tools_available) ? null : tools;
    if (a.delivery && !sameList(delivery, a.delivery)) change.delivery = delivery;
    if (!Object.keys(change).length) { setEditing(false); return; }
    void onSave(change).then(saved => { if (saved) setEditing(false); });
  };
  return <section><div className="agents-section-heading"><h2>Cuándo corre</h2>{!editing && a.editable && <button className="agents-text-button" onClick={edit} disabled={busy || pending}><Pencil size={14} />Editar</button>}</div>
    <p><Clock3 size={18} />{scheduleText(a.schedule)}</p>
    {a.status === 'active' && !silent(a) && a.next_expected_at && <small>Próxima corrida: {when(a.next_expected_at)}</small>}
    {editing ? <form className="agents-edit-form" onSubmit={submit}>
      {scheduleEditable && <ScheduleFields value={schedule} onChange={setSchedule} />}
      <label htmlFor="agent-objective">Qué debe hacer</label><textarea id="agent-objective" value={objective} onChange={e => setObjective(e.target.value)} rows={7} maxLength={12000} required />
      {a.tools_available && a.tools_available.length > 1 && <ToolFields available={a.tools_available} value={tools} onChange={setTools} />}
      {a.delivery && <DeliveryFields value={delivery} onChange={setDelivery} />}
      {a.model_editable && <><label htmlFor="agent-model">Modelo</label><select id="agent-model" value={model} onChange={e => setModel(e.target.value)}><option value="">Automático ({a.model_default || 'según la tarea'})</option><option value="haiku">Haiku</option><option value="sonnet">Sonnet</option><option value="opus">Opus</option></select><small>Los cambios se aplican en las próximas corridas.</small></>}
      <div className="agents-edit-actions"><button className="agents-primary" type="submit" disabled={!objective.trim() || (schedule.frequency === 'days' && !(schedule.days?.length)) || busy || pending}><Save size={14} />Guardar cambios</button><button className="agents-text-button" type="button" onClick={() => setEditing(false)}>Cancelar</button></div>
    </form> : <details className="agents-instructions"><summary>Instrucciones y modelo</summary><p className="agents-objective">{a.objective || 'Sin instrucciones publicadas.'}</p><p><Bot size={18} />{a.model_editable ? a.model || `Automático · ${a.model_default || 'según la tarea'}` : a.capability === 'supervisor' || a.model_editable === false ? 'Ejecución por código' : a.last_run?.model || 'Modelo no publicado'}</p>
      {a.tools_available && <p className="agents-secondary">Herramientas: {(a.tools ?? a.tools_available).filter(r => r !== 'Read').map(toolLabel).join(', ') || 'ninguna'}</p>}
      {a.skill_scripts && <div className="agents-secondary"><p>Método: {humanize(a.skill_scripts.skill)}</p>{a.skill_scripts.scripts.map(sc => <p key={sc.script}>{sc.script} · {sc.last_run ? `${sc.last_run.ok ? 'OK' : 'Falló'} · ${when(sc.last_run.at)}${sc.last_run.ok ? '' : sc.last_run.error ? ` · ${sc.last_run.error.split('\n').pop()?.slice(0, 120)}` : ''}` : 'Sin corridas'}</p>)}</div>}
      {a.delivery?.includes('biblioteca') && <p className="agents-secondary">Deja un informe en el proyecto Biblioteca del chat.</p>}</details>}
    {!a.editable && a.capability !== 'supervisor' && <small>La edición estará disponible cuando tu PC publique la configuración de esta tarea.</small>}
  </section>;
}

function AgentDetail({ a, title, skills, publishedAt, onRequest, onSave, busy, actionError, project, onBack }: {
  a: Agent; title: string; skills: SkillOption[]; publishedAt: string; onRequest: (s: 'active' | 'paused') => void; onSave: (settings: AgentSettingsChange) => Promise<boolean>; busy: boolean; actionError?: string; project: React.ReactNode; onBack: () => void;
}) {
  const purpose = agentPurpose(a);
  return <>
    <div className="agents-breadcrumb"><button onClick={onBack}><ArrowLeft size={15} />Agentes</button><span>/</span><span>{title}</span></div>
    <header className="agents-detail-heading"><div><h1>{title}</h1>{purpose && <p>{purpose}</p>}<AgentActivity a={a} /></div><div><Toggle a={a} busy={busy} onRequest={onRequest} />{actionError && <p className="agents-error" role="alert">{actionError}</p>}</div></header>
    {a.request && <p className="agents-notice" role="status">{a.request.settings ? 'Cambios enviados.' : 'Pedido enviado.'} Tu PC los aplicará en hasta 5 minutos; tiene que estar encendida.</p>}
    {a.request_error && <RequestErrorNotice a={a} busy={busy} />}
    {a.capability_error && <p className="agents-error" role="alert">{a.capability_error}</p>}
    {silent(a) && <p className="agents-notice">Sin noticias de tu PC desde {when(publishedAt)}. El resultado guardado es anterior a la corrida esperada.</p>}
    <div className="agents-overview agents-settings agents-panel">
      <AgentSettings a={a} busy={busy} onSave={onSave} />
      {project}
    </div>
    <section className="agents-panel"><h2>Conexiones</h2><AgentFlow config={flowConfig(a, title, skills)} runs={runRows(a).map(flowRun)} when={when} /></section>
    <RunHistory a={a} />
  </>;
}

const isCloud = (a: Agent) => a.runs_on === 'cloud';

/** La frecuencia de una especificación, para mostrarla mientras la rutina todavía no se creó. */
function specText(sp: ScheduleSpec): string {
  const days = (sp.days ?? []).map(d => DAY_LABELS.find(x => x[0] === d)?.[1] ?? d).join(', ');
  if (sp.frequency === 'market_hours') return `Cada ${(sp.minutes ?? 60) / 60} h en rueda, L–V 9:30–16:00 NY`;
  const cadence = sp.frequency === 'weekdays' ? 'De lunes a viernes' : sp.frequency === 'days' ? days : 'Todos los días';
  return `${cadence}, ${sp.time ?? '09:00'} ${ZONES.find(z => z[0] === sp.timezone)?.[1] ?? sp.timezone}`;
}

function NewCloudAgent({ existing, skills, onCreate, onClose }: { existing: string[]; skills: SkillOption[]; onCreate: (c: NewCloudAgentData) => Promise<boolean>; onClose: () => void }) {
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [what, setWhat] = useState('');
  const [schedule, setSchedule] = useState<ScheduleSpec>({ frequency: 'daily', time: '09:00', timezone: 'America/New_York' });
  const [saving, setSaving] = useState(false);
  const closeRef = React.useRef<HTMLButtonElement>(null);
  useEffect(() => { closeRef.current?.focus(); }, []);
  const id = slug(name);
  const taken = !!id && existing.includes(id);
  const valid = !!id && !taken && !!what.trim() && (schedule.frequency !== 'days' || !!schedule.days?.length);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    void onCreate({ name: name.trim(), objective: what.trim(), schedule_spec: schedule, ...(picked.length ? { skills: picked } : {}) }).then(ok => { setSaving(false); if (ok) onClose(); });
  };
  return <div className="agents-modal-backdrop" onClick={onClose}><div className="agents-modal" role="dialog" aria-modal="true" aria-labelledby="agent-new-title" onClick={e => e.stopPropagation()} onKeyDown={e => { if (e.key === 'Escape') onClose(); }}>
    <div className="agents-modal-title"><h2 id="agent-new-title">Nuevo agente</h2><button ref={closeRef} aria-label="Cerrar" onClick={onClose}><X size={20} /></button></div>
    <form className="agents-edit-form" onSubmit={submit}>
      <label htmlFor="agent-name">Nombre</label><input id="agent-name" value={name} onChange={e => setName(e.target.value)} maxLength={60} required />
      {taken && <small className="agents-failed">Ya existe un agente con ese nombre.</small>}
      <label htmlFor="agent-new-objective">Qué hace</label><textarea id="agent-new-objective" value={what} onChange={e => setWhat(e.target.value)} rows={6} maxLength={12000} required />
      <ScheduleFields value={schedule} onChange={setSchedule} market />
      <SkillFields value={picked} options={skills} onChange={setPicked} />
      <div className="agents-edit-actions"><button className="agents-primary" type="submit" disabled={!valid || saving}><Save size={14} />Crear</button><button className="agents-text-button" type="button" onClick={onClose}>Cancelar</button></div>
    </form>
  </div></div>;
}

const RUN_LABELS: Record<string, string> = { ok: 'Completada', error: 'No se completó', skipped: 'Omitida', requested: 'Pedida', no_report: 'No reportó' };

type Cond = { nombre: string; estado: 'cumplida' | 'pendiente' | 'fallida' };
const COND_LABELS: Record<Cond['estado'], string> = { cumplida: 'Cumplida', pendiente: 'Pendiente', fallida: 'Fallida' };

type Corrida = NonNullable<NonNullable<AgentRun['result']>['corridas']>[number];

/** Los cálculos bien hechos de una corrida (ok y con salida); vacío si la corrida no terminó ok. */
function goodCorridas(run: AgentRun): { c: Corrida; out: Record<string, unknown> }[] {
  if (run.status === 'error') return [];
  const out: { c: Corrida; out: Record<string, unknown> }[] = [];
  for (const c of run.result?.corridas ?? []) {
    if (c.ok === true && c.salida && typeof c.salida === 'object' && !Array.isArray(c.salida)) out.push({ c, out: c.salida as Record<string, unknown> });
  }
  return out;
}

const text = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? v.toLocaleString('es-AR', { maximumFractionDigits: 4 }) : '');
const label = (name: string): string => name.replace(/_/g, ' ');

/** La convención de las skills con código (valores, condiciones, cambios...); lo que no está en ella no se muestra. */
function SkillOutput({ out }: { out: Record<string, unknown> }) {
  const valores = out.valores && typeof out.valores === 'object' && !Array.isArray(out.valores)
    ? Object.entries(out.valores as Record<string, unknown>).filter(([, v]) => text(v) !== '') : [];
  const condiciones = (Array.isArray(out.condiciones) ? out.condiciones : [])
    .filter((c): c is Cond => !!c && typeof (c as Cond).nombre === 'string' && (c as Cond).estado in COND_LABELS);
  const cambios = (Array.isArray(out.cambios) ? out.cambios : []).filter((c): c is string => typeof c === 'string' && c !== '');
  const evaluado = typeof out.evaluado_en === 'string' ? out.evaluado_en : null;
  const vela = typeof out.ultima_vela === 'string' ? out.ultima_vela : null;
  const calidad = typeof out.calidad === 'string' ? out.calidad : null;
  return <>
    {(evaluado || vela || calidad) && <div className="agents-run-meta">
      {evaluado && <span>Evaluado {when(evaluado)}</span>}{vela && <span>Última vela {when(vela)}</span>}{calidad && <span>Datos: {calidad}</span>}
    </div>}
    {valores.length > 0 && <table className="agents-values"><tbody>
      {valores.map(([k, v]) => <tr key={k}><th scope="row">{label(k)}</th><td>{text(v)}</td></tr>)}
    </tbody></table>}
    {condiciones.length > 0 && <ul className="agents-conditions">
      {condiciones.map(c => <li key={c.nombre} className={`agents-cond-${c.estado}`}><i aria-hidden="true" /><span>{c.nombre}</span><b>{COND_LABELS[c.estado]}</b></li>)}
    </ul>}
    {cambios.length > 0 && <ul className="agents-changes">{cambios.map((c, i) => <li key={i}>{c}</li>)}</ul>}
  </>;
}

/** Último resultado de un agente con skills (WS-0099 C): un bloque por cálculo de la última corrida, o «Sin evaluar» con la última buena. */
function CloudResult({ runs, titles }: { runs: AgentRun[]; titles: Record<string, string> }) {
  const done = runs.filter(r => r.status !== 'requested');   // recientes primero
  const last = done[0];
  if (!last) return null;
  const failed = last.status === 'error' || !!last.result?.corridas?.some(c => c.ok === false) || !!last.result?.error;
  const shown = failed ? done.find(r => goodCorridas(r).length) : last;
  const blocks = shown ? goodCorridas(shown) : [];
  if (!failed && !blocks.length) return null;
  const bad = last.result?.corridas?.find(c => c.ok === false);
  const reason = bad?.error || last.result?.error || (last.summary ?? '').replace(/^Sin evaluar:\s*/i, '').split('\n')[0] || 'La corrida falló.';
  return <section className="agents-last-result"><h2>Último resultado</h2>
    {failed && <p className="agents-failed"><strong>Sin evaluar</strong> · {reason}</p>}
    {failed && shown && <h3>Última corrida buena: {when(shown.finished_at ?? shown.created_at)}</h3>}
    {blocks.map(({ c, out }, i) => <div key={i} className="agents-skill-run">
      <h3>{titles[c.skill ?? ''] ?? c.skill ?? 'Skill'}{c.script ? ` · ${c.script}` : ''}</h3>
      <SkillOutput out={out} />
    </div>)}
  </section>;
}

function CloudRuns({ runs, error }: { runs: AgentRun[] | null; error: string | null }) {
  return <section className="agents-history agents-panel"><h2>Corridas</h2>
    {error && <p className="agents-error" role="alert">{error}</p>}
    {runs && !runs.length && <p className="agents-empty">Este agente todavía no corrió.</p>}
    {(runs ?? []).map(run => {
      const at = run.finished_at ?? run.requested_at ?? run.created_at;
      const tone = run.status === 'error' || run.status === 'no_report' ? 'agents-failed' : '';
      return <details className="agents-run-group" key={run.id}>
        <summary><span className="agents-run-time">{when(at)}</span><span className={`agents-run-copy ${tone}`}><strong>{RUN_LABELS[run.status] ?? run.status}</strong></span><ChevronDown size={17} /></summary>
        <div className="agents-result">
          {run.summary ? <Markdown text={run.summary} fontSize={15} /> : <p className="agents-secondary">{run.status === 'no_report' ? 'La corrida no reportó su resultado.' : run.status === 'requested' ? 'Esperando el reporte de la corrida.' : 'Sin resumen.'}</p>}
          {run.session_url && <p><a href={run.session_url} target="_blank" rel="noreferrer"><ExternalLink size={14} /> Ver la sesión en claude.ai</a></p>}
          <div className="agents-run-meta"><span>{run.origin === 'schedule' ? 'Programada' : 'Manual'}</span>{costText(run.cost_usd) && <span>{costText(run.cost_usd)}</span>}{run.reason_code && <span>{run.reason_code}</span>}</div>
        </div>
      </details>;
    })}
  </section>;
}

function CloudSettings({ a, skills, busy, onSave }: { a: Agent; skills: SkillOption[]; busy: boolean; onSave: (settings: AgentSettingsChange) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [picked, setPicked] = useState<string[]>(a.skills ?? []);
  const [objective, setObjective] = useState(a.objective);
  const [schedule, setSchedule] = useState<ScheduleSpec>(a.schedule_spec ?? { frequency: 'daily', time: '09:00', timezone: 'America/New_York' });
  const pending = !!a.request;
  const edit = () => { setObjective(a.objective); setPicked(a.skills ?? []); if (a.schedule_spec) setSchedule(a.schedule_spec); setEditing(true); };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const change: AgentSettingsChange = {};
    if (objective.trim() !== a.objective.trim()) change.objective = objective.trim();
    if (JSON.stringify(schedule) !== JSON.stringify(a.schedule_spec)) change.schedule_spec = schedule;
    if (JSON.stringify(picked) !== JSON.stringify(a.skills ?? [])) change.skills = picked;
    if (!Object.keys(change).length) { setEditing(false); return; }
    void onSave(change).then(saved => { if (saved) setEditing(false); });
  };
  return <section><div className="agents-section-heading"><h2>Cuándo corre</h2>{!editing && <button className="agents-text-button" onClick={edit} disabled={busy || pending}><Pencil size={14} />Editar</button>}</div>
    <p><Clock3 size={18} />{scheduleText(a.schedule)}</p>
    {editing ? <form className="agents-edit-form" onSubmit={submit}>
      <ScheduleFields value={schedule} onChange={setSchedule} market />
      <label htmlFor="agent-objective">Qué hace</label><textarea id="agent-objective" value={objective} onChange={e => setObjective(e.target.value)} rows={7} maxLength={12000} required />
      <SkillFields value={picked} options={skills} onChange={setPicked} />
      <div className="agents-edit-actions"><button className="agents-primary" type="submit" disabled={!objective.trim() || (schedule.frequency === 'days' && !(schedule.days?.length)) || busy || pending}><Save size={14} />Guardar cambios</button><button className="agents-text-button" type="button" onClick={() => setEditing(false)}>Cancelar</button></div>
    </form> : <details className="agents-instructions"><summary>Instrucciones</summary><p className="agents-objective">{a.objective || 'Sin instrucciones.'}</p></details>}
  </section>;
}

/** Un error guardado, sin lo que no se muestra: claves y valores sensibles (también en JSON o con espacios), trazas y lo que pase de 300 caracteres. */
function sanitizeError(raw: string): string {
  return raw.replace(/\r/g, '').split('\n').filter(l => !/^\s*(?:at\s|Traceback|File ")/.test(l)).join(' ')
    .replace(/\b(?:sk-|ghp_|gca_)[\w-]+|\bBearer\s+[\w.-]+/g, '***')
    .replace(/(["']?\b\w*(?:key|token|secret|passw(?:or)?d)\w*["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/gi, '$1***')
    .replace(/\s+/g, ' ').trim().slice(0, 300);
}

/** Qué pedido falló y cómo se repite exactamente ese pedido; sin pedido guardado (errores anteriores) no se sabe y no se ofrece. */
function failedOperation(a: Agent): { what: string; retry?: { label: string; change: AgentRequest } } {
  const f = a.failed_request;
  if (!f || !isCloud(a)) return { what: 'No se pudo aplicar el último pedido.' };
  // Se repite el pedido entero (todas sus claves): uno combinado, como crear de nuevo la rutina perdida y después ejecutar, no se parte.
  const { at: _at, approved_at: _ok, ...change } = f;
  const same = (label: string) => ({ label, change });
  if (f.delete) return { what: 'No se pudo borrar el agente.', retry: same('Volver a pedir el borrado') };
  if (f.run && (f.create || f.settings || f.status)) {
    // Sin rutina el pedido combinado la crea de nuevo; con rutina sólo actualiza y ejecuta: el texto dice lo que hará.
    return f.create || !a.trigger_id
      ? { what: 'No se pudo recrear la rutina para ejecutar el agente.', retry: same('Volver a crear la rutina y ejecutar') }
      : { what: 'No se pudieron aplicar los cambios para ejecutar el agente.', retry: same('Volver a aplicar los cambios y ejecutar') };
  }
  if (f.run) return { what: 'No se pudo ejecutar el agente.', retry: same('Volver a ejecutar') };
  if (f.create) return { what: 'No se pudo crear la rutina en claude.ai.' };
  if (f.settings) return { what: 'No se aplicaron los cambios a la rutina.', retry: same('Volver a enviar los cambios') };
  if (f.status === 'paused') return { what: 'Quedó en pausa en GaleCore, pero no se pudo apagar la rutina en claude.ai.', retry: same('Volver a pausar la rutina') };
  if (f.status === 'active') return { what: 'No se pudo activar la rutina en claude.ai.', retry: same('Volver a activar') };
  return { what: 'No se pudo aplicar el último pedido.' };
}

/** Qué le pasó al pedido, qué hacer y cuándo fue. Sin fecha guardada no se sabe si es de hoy o viejo, y se dice. */
function errorView(a: Agent) {
  const raw = a.request_error;
  if (!raw) return null;
  const at = a.request_error_at ? `Falló ${when(a.request_error_at)}` : 'Falló antes (sin fecha guardada)';
  const op = failedOperation(a);
  let action: string;
  if (/\b(?:HTTP\s+)?(?:502|503|504)\b|timeout|tiempo/i.test(raw)) action = 'El servicio no respondió: probá de nuevo en unos minutos.';
  else if (/aprobaci[oó]n|permisos negados/i.test(raw)) action = 'Claude Code pidió una aprobación que no llegó: tu clic es la aprobación.';
  else if (/\bLab\b/.test(raw)) action = 'Volvé a aplicarlo; si se repite, hay que revisar el login de Claude en el servidor.';
  else action = 'Si se repite, mirá el detalle técnico.';
  const hint = op.retry ? '' : ' Repetilo desde el interruptor o el botón que corresponda.';
  return { short: op.what, action: action + hint, detail: sanitizeError(raw), at, retry: op.retry };
}

/** La lista sólo avisa (una línea, que lleva al detalle); el detalle explica y deja repetir el mismo pedido. */
function RequestErrorNotice({ a, onRetry, busy, onOpen }: { a: Agent; onRetry?: (change: AgentRequest) => void; busy?: boolean; onOpen?: () => void }) {
  const v = errorView(a);
  if (!v) return null;
  if (onOpen) return <button type="button" className="agents-error-compact" title={`${v.short} ${v.at}`} aria-label="No se aplicó el último pedido" onClick={onOpen}>No se aplicó</button>;
  return <div className="agents-request-error" role="alert">
    <p className="agents-error"><strong>{v.short}</strong> {v.action}</p>
    <p className="agents-secondary">{v.at}.</p>
    {onRetry && v.retry && <button type="button" className="agents-text-button" disabled={busy} onClick={() => onRetry(v.retry!.change)}>{v.retry.label}</button>}
    <details className="agents-technical"><summary>Detalle técnico</summary><p>{v.detail}</p></details>
  </div>;
}

function ConfirmDelete({ title, onConfirm, onClose }: { title: string; onConfirm: () => Promise<void>; onClose: () => void }) {
  const [saving, setSaving] = useState(false);
  const cancelRef = React.useRef<HTMLButtonElement>(null);
  useEffect(() => { cancelRef.current?.focus(); }, []);
  return <div className="agents-modal-backdrop" onClick={onClose}><div className="agents-modal" role="dialog" aria-modal="true" aria-labelledby="agent-delete-title" onClick={e => e.stopPropagation()} onKeyDown={e => { if (e.key === 'Escape') onClose(); }}>
    <div className="agents-modal-title"><h2 id="agent-delete-title">Borrar «{title}»</h2><button aria-label="Cerrar" onClick={onClose}><X size={20} /></button></div>
    <p>Se pausa la rutina en claude.ai y el agente sale de la lista. La rutina pausada se puede borrar desde claude.ai.</p>
    <div className="agents-edit-actions"><button className="agents-primary" disabled={saving} onClick={() => { setSaving(true); void onConfirm().finally(() => { setSaving(false); onClose(); }); }}><Trash2 size={14} />Borrar</button><button ref={cancelRef} className="agents-text-button" onClick={onClose}>Cancelar</button></div>
  </div></div>;
}

function CloudDetail({ a, item, title, skills, onChange, onDelete, onApprove, busy, actionError, project, onBack }: {
  a: Agent; item: SpaceItem; title: string; skills: SkillOption[]; onChange: (r: AgentRequest) => Promise<boolean>; onDelete: () => Promise<void>; onApprove: () => Promise<void>; busy: boolean; actionError?: string; project: React.ReactNode; onBack: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [runs, setRuns] = useState<AgentRun[] | null>(null);
  const [runsError, setRunsError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [starting, setStarting] = useState(false);
  const loadRuns = useCallback(async () => {
    try { setRuns(await fetchRuns(item.key)); setRunsError(null); } catch (e) { setRunsError(apiMessage(e, 'No se pudieron leer las corridas.')); }
  }, [item.key]);
  useEffect(() => { void loadRuns(); }, [loadRuns]);
  const run = async () => {
    setStarting(true); setNotice(null);
    try {
      if (await onChange({ run: true })) setNotice({ text: 'Ejecución pedida: arranca en uno o dos minutos.' });
    } catch (e) {
      setNotice({ text: apiMessage(e, 'No se pudo ejecutar el agente.'), error: true });
    } finally { setStarting(false); }
  };
  const ready = !!a.trigger_id && a.status !== 'pending';
  const purpose = agentPurpose(a, skills);
  return <>
    <div className="agents-breadcrumb"><button onClick={onBack}><ArrowLeft size={15} />Agentes</button><span>/</span><span>{title}</span></div>
    <header className="agents-detail-heading"><div><h1>{title}</h1>{purpose && <p>{purpose}</p>}{!!a.skills?.length && <p>Skills: {a.skills.map(k => skills.find(o => o.key === k)?.title ?? k).join(', ')}</p>}<AgentActivity a={a} runs={runs} /></div>
      <div className="agents-actions"><button className="agents-primary" onClick={run} disabled={!ready || starting || busy}><Play size={14} />Ejecutar</button><Toggle a={a} busy={busy} onRequest={status => { void onChange({ status }); }} />{!a.request?.delete && <button className="agents-text-button" disabled={busy} onClick={() => setConfirming(true)}><Trash2 size={14} />Borrar</button>}</div></header>
    {awaitingApproval(a) ? <p><ApprovalNeeded a={a} busy={busy} long onApprove={() => { void onApprove(); }} /></p>
      : a.request?.delete ? <p className="agents-notice" role="status">Borrando… En claude.ai la rutina queda apagada; desde ahí se puede borrar.</p> : a.request && (!a.trigger_id || Object.keys(a.request).some(k => !['status', 'at', 'approved_at'].includes(k))) && <p className="agents-notice" role="status">{a.request.create || !a.trigger_id ? 'Creando la rutina.' : a.request.run ? 'Ejecución pedida.' : 'Cambios enviados.'} Se aplica en uno o dos minutos.</p>}
    {actionError && <p className="agents-error" role="alert">{actionError}</p>}
    {a.request_error && <RequestErrorNotice a={a} busy={busy} onRetry={change => { void onChange(change); }} />}
    {a.capability_error && <p className="agents-error" role="alert">{a.capability_error}</p>}
    {notice && <p className={notice.error ? 'agents-error' : 'agents-notice'} role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
    <div className="agents-overview agents-settings agents-panel">
      <CloudSettings a={a} skills={skills} busy={busy} onSave={settings => onChange({ settings })} />
      {project}
    </div>
    <section className="agents-panel"><h2>Conexiones</h2><AgentFlow key={runs ? 'runs' : 'config'} config={flowConfig(a, title, skills)} when={when}
      runs={(runs ?? []).filter(r => ['ok', 'error', 'no_report'].includes(r.status)).map(r => ({ at: r.finished_at ?? r.created_at, invoked_by: r.origin, failed: r.status !== 'ok',
        has_report: !!r.summary, cost: costText(r.cost_usd) }))} /></section>
    <CloudRuns runs={runs} error={runsError} />
    {!!a.skills?.length && runs && <CloudResult runs={runs} titles={Object.fromEntries(skills.map(o => [o.key, o.title]))} />}
    {confirming && <ConfirmDelete title={title} onConfirm={onDelete} onClose={() => setConfirming(false)} />}
  </>;
}

const apiHost = () => { try { return new URL(process.env.REACT_APP_API_BASE_URL ?? '').host; } catch { return ''; } };

/** Botón Copiar reutilizado: pasa a «Copiada» ~2 s; si el portapapeles falla, avisa. */
function CopyButton({ text, label = 'Copiar' }: { text: string; label?: string }) {
  const [state, setState] = useState<'idle' | 'done' | 'fail'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const t = setTimeout(() => setState('idle'), state === 'done' ? 2000 : 4000);
    return () => clearTimeout(t);
  }, [state]);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setState('done'); } catch { setState('fail'); }
  };
  return <span className="agents-copy">
    <button type="button" className="agents-text-button" onClick={copy} aria-label={state === 'done' ? 'Copiada' : label}>
      {state === 'done' ? <><Check size={14} />Copiada</> : <><Copy size={14} />Copiar</>}
    </button>
    {state === 'fail' && <span className="agents-copy-fail" role="status">Seleccionala y copiala a mano</span>}
  </span>;
}

/** Qué es un agente, cómo se crea y la única configuración de la primera vez. */
function Help() {
  const API_HOST = apiHost();
  return <section className="agents-help" aria-label="Ayuda">
    <div className="agents-help-block"><h2>Qué es un agente</h2>
      <p>Hace una tarea tuya a su hora, por ejemplo un resumen del mercado de lunes a viernes a las 19:15. Corre en claude.ai con tu cuenta, sin tu PC prendida, y deja el resultado acá, en Corridas.</p>
    </div>
    <div className="agents-help-block"><h2>Cómo crear uno</h2>
      <p>Pedíselo al chat, por ejemplo «creame un agente que de lunes a viernes a las 9 me resuma el mercado», o tocá Nuevo agente y completá nombre, qué hace y cuándo. En menos de un minuto aparece acá.</p>
    </div>
    <details className="agents-help-block">
      <summary><h2>Primera vez</h2></summary>
      <p>Los agentes corren en tu cuenta de claude.ai, así que la primera vez hay que conectarla. Se hace una sola vez.</p>
      <ol className="agents-help-substeps">
        <li>En claude.ai/code, en la configuración del entorno (el selector junto al cuadro de texto), permití {API_HOST ? <>el dominio <code>{API_HOST}</code></> : 'el dominio de la API'} en los dominios permitidos.{API_HOST && <CopyButton text={API_HOST} label={`Copiar ${API_HOST}`} />} <a className="agents-primary agents-help-link" href="https://claude.ai/code" target="_blank" rel="noopener noreferrer"><ExternalLink size={14} />Abrir claude.ai</a></li>
        <li>Copiá el link de ese entorno y pegalo en el chat: «este es el entorno de mis agentes: …».</li>
        <li>Claude tiene que estar conectado en Configuración › Proveedores de IA: con él se crean y se editan las rutinas.</li>
      </ol>
    </details>
  </section>;
}

export function Agentes({ onOpenProject }: { onOpenProject?: (id: string) => void }) {
  const [items, setItems] = useState<SpaceItem[] | null>(null);
  const [skills, setSkills] = useState<SkillOption[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionErrors, setActionErrors] = useState<Record<string, string | undefined>>({});
  const [cloudRuns, setCloudRuns] = useState<Record<string, AgentRun[] | null>>({});
  const [creating, setCreating] = useState(false);
  const [help, setHelp] = useState(false);
  const projectCatalog = useAgentProjects();

  const load = useCallback(async () => {
    try {
      const [agentsSpace, skillsSpace] = await Promise.all([fetchSpace('agent'), fetchSpace('skill')]);
      setItems(agentsSpace.items.filter((i) => i.kind === 'agent'));
      setSkills(skillOptions([...skillsSpace.items, ...(skillsSpace.shared ?? [])]));
      setError(null);
    } catch (e: any) {
      setError(e?.response?.status === 401 ? 'Tu sesión venció: volvé a entrar.' : 'No se pudo leer tus agentes de GaleCore.');
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    const now = Date.now();
    if (!items?.some(i => { const a = parse(i.content); return !!a && inFlight(a, now); })) return;
    const timer = setTimeout(() => { load(); }, IN_FLIGHT_RELOAD_MS);
    return () => clearTimeout(timer);
  }, [items, load]);

  // Las ejecuciones de la nube no están en la pieza: la lista las lee una vez al mostrarse (no hay recarga periódica).
  useEffect(() => {
    if (selected !== null || !items) return;
    let live = true;
    const read = async (key: string) => {
      let r: AgentRun[] | null;
      try { r = (await fetchRuns(key)) ?? []; } catch { r = null; }
      if (live) setCloudRuns(m => ({ ...m, [key]: r }));
    };
    for (const i of items) {
      const a = parse(i.content);
      if (a?.runs_on === 'cloud') void read(i.key);   // el historial sigue aunque la rutina se haya perdido
    }
    return () => { live = false; };
  }, [items, selected]);

  const agents = (items ?? [])
    .map((i) => ({ item: i, a: parse(i.content) }))
    // El supervisor es de la plataforma (Configuración → Plataforma), no una tarea del usuario (WS-0057 A).
    .filter((x): x is { item: SpaceItem; a: Agent } => !!x.a && !!x.a.id && x.a.status !== 'cancelled' && x.a.capability !== 'supervisor')
    .sort((x, y) => (x.a.status === y.a.status ? x.a.id.localeCompare(y.a.id) : x.a.status === 'active' ? -1 : 1));
  const current = agents.find((x) => x.item.key === selected);
  const project = current && <AgentProject key={current.item.key} a={current.a} item={current.item} catalog={projectCatalog} onOpenProject={onOpenProject} />;

  // BF-0023: avisa al Lab (best-effort, sólo piezas de la nube) y recarga a los 20 s y a los 90 s para mostrar lo aplicado.
  // BF-0036: a los 20 s le vuelve a avisar: si el primer aviso se perdió, el pedido no queda colgado (sin pedidos, el Lab no hace nada).
  const reloadTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const clearReloads = () => { reloadTimers.current.forEach(clearTimeout); reloadTimers.current = []; };
  useEffect(() => () => { reloadTimers.current.forEach(clearTimeout); }, []);
  const notifyLab = () => {
    applyLabAgents().catch(() => {});
    clearReloads();
    reloadTimers.current = APPLY_RELOAD_MS.map((ms, i) => setTimeout(() => { if (i === 0) applyLabAgents().catch(() => {}); load(); }, ms));
  };

  const create = async (c: NewCloudAgentData) => {
    try {
      const at = new Date().toISOString();
      const content = {
        id: c.name, runs_on: 'cloud', capability: 'routine', status: 'pending', objective: c.objective, schedule_spec: c.schedule_spec,
        schedule: specText(c.schedule_spec), model: 'claude-sonnet-5', trigger_id: null, routine_url: null, created_at: at,
        ...(c.skills ? { skills: c.skills } : {}),
        request: { create: { id: c.name, objective: c.objective, schedule_spec: c.schedule_spec, ...(c.skills ? { skills: c.skills } : {}) }, at, approved_at: at },
      };
      await saveSpaceItem('agent', slug(c.name), { title: c.name, format: 'json', visibility: 'private', content: JSON.stringify(content) });
      notifyLab();
      await load();
      return true;
    } catch {
      setError('No se pudo guardar el pedido. Probá de nuevo.');
      return false;
    }
  };

  const request = async (item: SpaceItem, a: Agent, change: AgentRequest) => {
    setBusy(item.key);
    setActionErrors(errors => ({ ...errors, [item.key]: undefined }));
    try {
      const { request_error: _drop, request_error_at: _at, failed_request: _failed, ...rest } = a;
      // WS-0133: este clic es la aprobación del pedido (ver `awaitingApproval`).
      const at = new Date().toISOString();
      let content: Record<string, unknown> = { ...rest, request: { ...change, at, approved_at: at } };
      if (isCloud(a) && change.status && !change.settings && !change.run && !change.create && !change.delete) {
        // WS-0106: el estado vale al instante (la rutina lo consulta antes de correr) y el pedido queda para que el Lab
        // apague o prenda la rutina en claude.ai: en pausa no arranca ni consume.
        content = { ...rest, status: change.status, request: { ...(rest.request ?? {}), status: change.status, at, approved_at: at } };
      }
      await saveSpaceItem('agent', item.key, {
        title: item.title, format: 'json', visibility: item.visibility,
        content: JSON.stringify(content),
      });
      if (isCloud(a)) notifyLab();
      await load();
      return true;
    } catch {
      const action = change.status === 'paused' ? 'pausar el agente' : change.status === 'active' ? 'activar el agente'
        : change.settings ? 'guardar los cambios' : 'guardar el pedido';
      setActionErrors(errors => ({ ...errors, [item.key]: `No se pudo ${action}. Probá de nuevo.` }));
      return false;
    } finally {
      setBusy(null);
    }
  };

  // WS-0133: aprueba los pedidos tal cual (no los cambia) y avisa al Lab una sola vez.
  const approve = async (targets: { item: SpaceItem; a: Agent }[]) => {
    let saved = 0;
    for (const { item, a } of targets) {
      setBusy(item.key);
      setActionErrors(errors => ({ ...errors, [item.key]: undefined }));
      const at = a.request?.at ?? new Date().toISOString();
      const { request_error: _drop, request_error_at: _at, failed_request: _failed, ...rest } = a;
      try {
        await saveSpaceItem('agent', item.key, {
          title: item.title, format: 'json', visibility: item.visibility,
          content: JSON.stringify({ ...rest, request: { ...a.request, at, approved_at: at } }),
        });
        saved += 1;
      } catch {
        setActionErrors(errors => ({ ...errors, [item.key]: 'No se pudo aprobar el pedido. Probá de nuevo.' }));
      }
    }
    setBusy(null);
    if (saved) notifyLab();
    await load();
  };
  const waiting = agents.filter(({ a }) => awaitingApproval(a));

  const remove = async (item: SpaceItem, a: Agent) => {
    setBusy(item.key);
    try {
      if (a.trigger_id) {
        // BF-0036: sale de la lista al instante (cancelled) y la API ya frena su rutina; el Lab la apaga en claude.ai y
        // después borra la pieza.
        const { request_error: _e, request_error_at: _t, failed_request: _f, ...rest } = a;
        const at = new Date().toISOString();
        await saveSpaceItem('agent', item.key, { title: item.title, format: 'json', visibility: item.visibility,
          content: JSON.stringify({ ...rest, status: 'cancelled', request: { delete: true, at, approved_at: at } }) });
        notifyLab();
      } else await deleteSpaceItem('agent', item.key);
      setSelected(null);
      await load();
    } catch {
      setError('No se pudo borrar el agente. Probá de nuevo.');
    } finally { setBusy(null); }
  };

  return <div className="agents-page">
    {error && <div className="agents-error" role="alert">{error}<button className="agents-text-button" onClick={load}>Reintentar</button></div>}
    {current && isCloud(current.a) ? <CloudDetail key={current.item.key} a={current.a} item={current.item} skills={skills} title={taskTitle(current.a, current.item.title)}
      onApprove={() => approve([current])} busy={busy === current.item.key} actionError={actionErrors[current.item.key]} project={project} onChange={change => request(current.item, current.a, change)} onDelete={() => remove(current.item, current.a)} onBack={() => setSelected(null)} />
      : current ? <AgentDetail key={current.item.key} a={current.a} skills={skills} title={taskTitle(current.a, current.item.title)}
      publishedAt={current.item.updatedAt} busy={busy === current.item.key} actionError={actionErrors[current.item.key]} project={project} onRequest={status => request(current.item, current.a, { status })} onSave={settings => request(current.item, current.a, { settings })} onBack={() => setSelected(null)} /> : <>
      <div className="agents-list-heading"><h1>Agentes</h1>
        <div className="agents-actions"><button className="agents-text-button" aria-expanded={help} onClick={() => setHelp(h => !h)}><HelpCircle size={16} />Ayuda</button>
          {waiting.length > 1 && <button className="agents-text-button" disabled={!!busy} onClick={() => { void approve(waiting); }}>Aprobar todos ({waiting.length})</button>}
          <button className="agents-text-button agents-new" onClick={() => setCreating(true)}><Plus size={16} />Nuevo agente</button>
          </div></div>
      {help && <Help />}
      <>
        {items === null && !error && <p className="agents-empty" role="status">Cargando agentes…</p>}
        {items !== null && agents.length === 0 && <div className="agents-empty-state"><h2>Todavía no tenés agentes</h2><p>Un agente hace una tarea tuya a su hora, sin que tengas nada abierto.</p><button className="agents-text-button" onClick={() => setCreating(true)}>Nuevo agente <ChevronRight size={15} /></button></div>}
        {agents.length > 0 && <div className="agents-table"><DataTable label="Agentes" rows={agents} rowKey={({ item }) => item.key} columns={[
          { key: 'name', header: 'Agente', render: ({ item, a }) => {
            const id = projectCatalog.matchedLink(item.key, a.created_at)?.projectId;
            const linked = projectCatalog.projects.find(p => p.id === id);
            return <><button className="agents-name" onClick={() => setSelected(item.key)}>{taskTitle(a, item.title)}</button>
              {linked && <div className="agents-linked-label">{linked.label}</div>}</>;
          } },
          { key: 'purpose', header: 'Propósito', render: ({ a }) => { const p = agentPurpose(a, skills) ?? (isCloud(a) ? 'Rutina programada' : 'Ver instrucciones'); return <span className="agents-one-line" tabIndex={0} title={a.objective?.trim() || p}>{p}</span>; } },
          { key: 'schedule', header: 'Cuándo corre', render: ({ a }) => scheduleText(a.schedule) },
          { key: 'activity', header: 'Actividad', render: ({ item, a }) => <AgentActivity a={a} runs={cloudRuns[item.key]} /> },
          { key: 'run', header: 'Última ejecución', render: ({ item, a }) => <LastRunSummary a={a} runs={cloudRuns[item.key]} /> },
          { key: 'status', header: 'Habilitación', render: ({ item, a }) => <>
            <Toggle a={a} busy={busy === item.key} onRequest={status => request(item, a, { status })} />
            {awaitingApproval(a) && <ApprovalNeeded a={a} busy={busy === item.key} onApprove={() => { void approve([{ item, a }]); }} />}
            {actionErrors[item.key] && <p className="agents-error" role="alert">{actionErrors[item.key]}</p>}
            {a.request_error && <RequestErrorNotice a={a} onOpen={() => setSelected(item.key)} />}
          </> },
        ]} /></div>}
      </>
    </>}
    {creating && <NewCloudAgent existing={(items ?? []).map(i => i.key)} skills={skills} onCreate={create} onClose={() => setCreating(false)} />}
  </div>;
}
