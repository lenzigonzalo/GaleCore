import { useCallback, useEffect, useState } from 'react';
import { fetchSpace, saveSpaceItem, SpaceItem } from './space';
import { AgentRun, fetchRuns } from './agents';
import { applyLabAgents } from './lab';
import { Watch, watchText } from './watches';

/**
 * «Vigilando» (WS-0107 tramo 3): lo que el trader tiene mirando por él. Dos cosas distintas con el mismo formato:
 * reglas en código (los `watches` de la pieza `agent/supervisor`: gratis, cada 5 min en rueda) y agentes en la nube
 * con modelo (piezas `agent/<key>` con `runs_on: 'cloud'` y `about`: tienen costo). Formato de los datos: contrato-vigilando.md.
 */

export interface CloudAgent {
  key: string; name: string; about: string[]; project: string | null; from_chat: string | null;
  purpose: { kind: 'strategy' | 'study'; name: string } | null; schedule: string; status: string; objective: string;
}

export type VigilOutcome = 'met' | 'not_met' | 'failed';

export interface Vigil {
  /** Id de la regla, o `agent:<key>`: es el de la pestaña de la ficha. */
  id: string;
  kind: 'rule' | 'agent';
  /** La estrategia si hay; si no, lo que mira. */
  name: string;
  /** Qué mira, corto. */
  what: string;
  symbols: string[];
  /** Con modelo (agente) o regla en código. */
  model: boolean;
  /** «5 min» para reglas; el horario del agente. */
  cadence: string;
  /** Lo gastado en sus últimas corridas; sólo agentes. */
  costUsd: number | null;
  status: string;
  /** Última pasada: hora y resultado. */
  lastAt: string | null;
  outcome: VigilOutcome | null;
  /** `failed`: el sistema no pudo mirar; distinto de «no se cumplió». */
  health: 'ok' | 'failed' | 'none';
  rule?: Watch;
  agent?: CloudAgent;
  runs: AgentRun[];
}

export const RULE_CADENCE = '5 min';
export const agentVigilId = (key: string) => `agent:${key}`;

const parse = (s: string): Record<string, any> => { try { return JSON.parse(s) ?? {}; } catch { return {}; } };

/** Reglas de la pieza del supervisor, de cualquier estado (se publican las activas y las de los últimos 7 días); sin bajas pendientes; `symbol` filtra. */
export function rulesOf(content: unknown, symbol?: string | null): Watch[] {
  const state = content as { watches?: unknown; unwatch?: Record<string, unknown>; unwatch_errors?: Record<string, unknown> } | null;
  const list = state?.watches;
  if (!Array.isArray(list)) return [];
  const sym = symbol?.trim().toUpperCase();
  return list.filter((w): w is Watch => !!w && typeof w.id === 'string' && w.id !== ''
    && (!state?.unwatch?.[w.id] || !!state?.unwatch_errors?.[w.id])
    && (!sym || (typeof w.symbol === 'string' && w.symbol.trim().toUpperCase() === sym)));
}

/** Agentes en la nube con `about`; con `symbol`, sólo los que lo nombran. Sin `about` el agente no aparece en el gráfico. */
export function cloudAgentsAbout(items: SpaceItem[], symbol?: string | null): CloudAgent[] {
  const sym = symbol?.trim().toUpperCase();
  const out: CloudAgent[] = [];
  for (const i of items) {
    if (i.kind !== 'agent') continue;
    const c = parse(i.content);
    if (c.runs_on !== 'cloud' || c.status === 'cancelled' || !Array.isArray(c.about)) continue;
    const about = c.about.filter((s: unknown): s is string => typeof s === 'string' && !!s).map((s: string) => s.toUpperCase());
    if (!about.length || (sym && !about.includes(sym))) continue;
    out.push({ key: i.key, name: String(c.id || i.title || i.key), about, project: c.project ?? null, from_chat: c.from_chat ?? null,
      purpose: c.purpose && typeof c.purpose.name === 'string' ? c.purpose : null, schedule: String(c.schedule ?? ''), status: String(c.status ?? 'active'), objective: String(c.objective ?? '') });
  }
  return out;
}

export function ruleVigil(w: Watch): Vigil {
  const last = w.last ?? null;
  const strategy = w.strategy_name || w.strategy;
  const role = w.role === 'entry' ? 'entrada' : w.role === 'invalidation' ? 'invalidación' : '';
  return { id: w.id, kind: 'rule', name: strategy ? (role ? `${strategy} · ${role}` : strategy) : watchText(w), what: watchText(w), symbols: w.symbol ? [w.symbol.toUpperCase()] : [], model: false,
    cadence: RULE_CADENCE, costUsd: null, status: w.status ?? 'active', lastAt: last?.at ?? null, outcome: last?.outcome ?? null,
    health: !last ? 'none' : last.outcome === 'failed' ? 'failed' : 'ok', rule: w, runs: [] };
}

/** Costo de las corridas que lo informan; null si ninguna lo trae. */
export function runsCost(runs: AgentRun[]): number | null {
  const costs = runs.map(r => r.cost_usd).filter((c): c is number => typeof c === 'number' && Number.isFinite(c));
  return costs.length ? costs.reduce((a, b) => a + b, 0) : null;
}

const runAt = (r: AgentRun) => r.finished_at ?? r.requested_at ?? r.created_at;

export function agentVigil(a: CloudAgent, runs: AgentRun[]): Vigil {
  const done = [...runs].filter(r => r.status !== 'requested').sort((x, y) => Date.parse(runAt(y)) - Date.parse(runAt(x)))[0];
  const bad = !!done && (done.status === 'error' || done.status === 'no_report');
  const short = a.objective.length > 60 ? a.objective.slice(0, 59).trimEnd() + '…' : a.objective || a.name;
  return { id: agentVigilId(a.key), kind: 'agent', name: a.name, what: a.purpose?.name ? `Para ${a.purpose.name}` : short,
    symbols: a.about, model: true, cadence: a.schedule.replace(/\s*\(America\/New_York\)/, ' NY'), costUsd: runsCost(runs), status: a.status, lastAt: done ? runAt(done) : null,
    outcome: done ? (bad ? 'failed' : 'not_met') : null, health: !done ? 'none' : bad ? 'failed' : 'ok', agent: a, runs };
}

/** Todas las vigilancias del símbolo (o de todos si no se da), las que fallan primero. */
export function buildVigils(content: unknown, items: SpaceItem[], runsByAgent: Record<string, AgentRun[]>, symbol?: string | null): Vigil[] {
  const rules = rulesOf(content, symbol).map(ruleVigil);
  const agents = cloudAgentsAbout(items, symbol).map(a => agentVigil(a, runsByAgent[a.key] ?? []));
  return sortVigils([...rules, ...agents]);
}

export function sortVigils(list: Vigil[]): Vigil[] {
  const rank = (v: Vigil) => (v.health === 'failed' ? 0 : v.status === 'active' ? 1 : 2);
  return [...list].sort((a, b) => rank(a) - rank(b));
}

/**
 * Las vigilancias de un símbolo (o todas), leídas al abrir o con `reload` (sin consultas periódicas, ENGINEERING §6.2). Pide las corridas de
 * los agentes que nombran el símbolo; si algo falla, queda lo que se pudo leer.
 */
export function useVigilando(symbol: string | null | undefined, all = false): { items: Vigil[]; reload: () => void; /** `lectura`: no se pudo leer (`items` es lo anterior); `corridas`: faltan las pasadas de algún agente. */ error: 'lectura' | 'corridas' | null; loaded: boolean } {
  const key = all ? '*' : symbol ?? '';
  const [state, setState] = useState<{ key: string; items: Vigil[]; error: 'lectura' | 'corridas' | null; loaded: boolean }>({ key, items: [], error: null, loaded: false });
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick(t => t + 1), []);
  useEffect(() => {
    if (!symbol && !all) { setState({ key, items: [], error: null, loaded: false }); return; }
    let alive = true;
    const load = async () => {
      try {
        const { items: pieces } = await fetchSpace('agent');
        const sup = pieces.find(i => i.kind === 'agent' && i.key === 'supervisor');
        const content = sup ? parse(sup.content) : {};
        const agents = cloudAgentsAbout(pieces, all ? null : symbol);
        const runs: Record<string, AgentRun[]> = {};
        let failed = false;
        await Promise.all(agents.map(async a => { try { runs[a.key] = await fetchRuns(a.key); } catch { failed = true; /* sin corridas: se muestra igual */ } }));
        if (alive) setState({ key, items: buildVigils(content, pieces, runs, all ? null : symbol), error: failed ? 'corridas' : null, loaded: true });
      } catch { if (alive) setState(s => ({ key, items: s.key === key ? s.items : [], error: 'lectura', loaded: true })); }
    };
    load();
    return () => { alive = false; };
  }, [symbol, all, tick, key]);
  const same = state.key === key;
  return { items: same ? state.items : [], reload, error: same ? state.error : null, loaded: same && state.loaded };
}

/** Pausar / reanudar o correr ahora un agente en la nube: un pedido en su pieza, que el Lab aplica (igual que la pantalla Agentes). */
export async function requestAgent(key: string, change: { status?: 'active' | 'paused'; run?: boolean }): Promise<void> {
  const { items } = await fetchSpace('agent');
  const item = items.find(i => i.kind === 'agent' && i.key === key);
  if (!item) throw new Error('No se encontró el agente.');
  const { request_error: _drop, ...rest } = parse(item.content);
  const at = new Date().toISOString();
  const content = change.status ? { ...rest, status: change.status, request: { ...(rest.request ?? {}), status: change.status, at } } : { ...rest, request: { ...change, at } };
  await saveSpaceItem('agent', key, { title: item.title, content: JSON.stringify(content), format: item.format, visibility: item.visibility });
  applyLabAgents().catch(() => {});
}

// ── «Ahora» del asistente: cómo le fue a cada vigilancia desde la última vez que se miró ──

export interface NowRow { id: string; text: string; failed: boolean; at: string }

const NY_HM = new Intl.DateTimeFormat('es-AR', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const NY_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' });   // AAAA-MM-DD

/** Hora de Nueva York (la del gráfico): «11:30» si es de hoy, «03/12 11:30» si no. */
export function clock(at: string, now = new Date()): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return at;
  const day = NY_DAY.format(d), hm = NY_HM.format(d);
  return day === NY_DAY.format(now) ? hm : `${day.slice(8, 10)}/${day.slice(5, 7)} ${hm}`;
}

/** Sólo la hora de Nueva York: «11:30». */
const hm = (at: string) => { const d = new Date(at); return Number.isNaN(d.getTime()) ? at : NY_HM.format(d); };

/** «hoy», «ayer» o «el dd/mm» para una rueda AAAA-MM-DD. */
function dayWord(day: string, now: Date): string {
  return day === NY_DAY.format(now) ? 'hoy' : day === NY_DAY.format(new Date(now.getTime() - 86_400_000)) ? 'ayer' : `el ${day.slice(8, 10)}/${day.slice(5, 7)}`;
}
const num = (n: number) => n.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Renglón de una vigilancia con novedad (la última pasada es posterior a `since`); null si no hay novedad. Falla: «sin dato desde las 10:00».
 * Si no, «NVDA rebote: 78 pasadas ayer, no se cumplió; lo más cerca 172,40 a las 11:30» o «… se cumplió a las 11:30».
 */
export function nowRow(v: Vigil, since: number, now = new Date()): NowRow | null {
  if (!v.lastAt || Date.parse(v.lastAt) <= since || v.status === 'cancelled') return null;
  if (v.health === 'failed') {
    const from = v.rule?.failures?.last_at ?? v.lastAt;
    return { id: v.id, failed: true, at: v.lastAt, text: `${v.name}: sin dato desde ${hm(from)}` };
  }
  const w = v.rule;
  if (!w) {
    const run = [...v.runs].sort((x, y) => Date.parse(runAt(y)) - Date.parse(runAt(x)))[0];
    return { id: v.id, failed: false, at: v.lastAt, text: `${v.name}: ${run?.summary?.trim().split('\n')[0] || 'corrió'}` };
  }
  if (w.met_at && Date.parse(w.met_at.at) > since) return { id: v.id, failed: false, at: w.met_at.at, text: `${v.name}: se cumplió${w.met_at.value != null ? ` en ${num(w.met_at.value)}` : ''} a las ${clock(w.met_at.at, now)}` };
  const day = w.days?.[0];
  const passes = day ? `${day.passes} ${day.passes === 1 ? 'pasada' : 'pasadas'} ${dayWord(day.day, now)}` : 'sin pasadas';
  const near = w.nearest ? `; lo más cerca ${num(w.nearest.value)} a las ${hm(w.nearest.at)}` : '';
  return { id: v.id, failed: false, at: v.lastAt, text: `${v.name}: ${passes}, no se cumplió${near}` };
}

/** Última pasada para el panel: «No se cumplió · 11:30»; la falla del sistema se dice aparte («Falló»). */
export function lastText(v: Vigil, now = new Date()): string {
  if (!v.lastAt) return v.kind === 'agent' ? 'Todavía no corrió' : 'Sin pasadas';
  const at = clock(v.lastAt, now);
  if (v.health === 'failed') return `Falló · ${at}`;
  if (v.kind === 'agent') return `Corrió · ${at}`;
  return `${v.outcome === 'met' ? 'Se cumplió' : 'No se cumplió'} · ${at}`;
}

/** «US$ 0,12»; «< US$ 0,01» si es casi nada. */
export function costText(usd: number): string {
  return usd > 0 && usd < 0.01 ? '< US$ 0,01' : `US$ ${num(usd)}`;
}

/** Los renglones nuevos, fallas primero. */
export function nowRows(list: Vigil[], since: number, now = new Date()): NowRow[] {
  const rows = list.map(v => nowRow(v, since, now)).filter((r): r is NowRow => !!r);
  return rows.sort((a, b) => Number(b.failed) - Number(a.failed) || Date.parse(b.at) - Date.parse(a.at));
}
