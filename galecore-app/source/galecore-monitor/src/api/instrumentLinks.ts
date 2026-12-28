import apiClient from './client';
import { labRequest } from './lab';
import { AgentAlert, AgentRun, fetchAgentAlerts, fetchRuns } from './agents';
import { withAgentLinks } from '../components/lab/labOverview';
import type { OverviewAgent } from '../components/lab/LabProyecto';

/**
 * Vínculos de un instrumento (WS-0144 H1): qué tiene el trader con un subyacente, leído al abrir el panel desde fuentes
 * que ya existen. Exposición: `/Data/Portfolio/Exposure?underlying=` (la API, por usuario). Proyectos, estrategias y
 * agentes: `/instruments/<S>/links` del Lab (una portada por proyecto visible) más el vínculo agente → proyecto que se
 * guarda desde Agentes (WS-0133). Actividad: corridas y avisos de esos agentes. Nada se infiere del ticker: un agente
 * aparece sólo por su vínculo explícito con el proyecto o la estrategia.
 */

export interface ExposureRow {
  broker: string; account?: string; symbol: string; type?: string; quantity?: number; method: 'value' | 'delta';
  exposureUsd: number; delta?: number; multiplier?: number; underlyingPrice?: number;
}
export interface InstrumentExposure {
  asOf: string; underlying: string; totalUsd: number; portfolioUsd?: number | null; pctOfPortfolio?: number | null;
  rows: ExposureRow[]; missing: { broker: string; symbol: string; reason: string }[]; /** Brokers que no respondieron: el total es parcial. */ unavailable?: string[]; notes: string[];
}

export interface LinkedStrategy { id: string; name: string; stage: string | null; mode: string | null }
export interface LinkedAgent { id: string; name: string; project: string; projectLabel: string; strategy: string | null; strategyName: string | null; status: string; runsOn: string; cloud: boolean }
export interface LinkedProject { id: string; label: string; shared: boolean; mine: boolean; strategies: LinkedStrategy[]; agents: LinkedAgent[] }
export interface Activity { key: string; kind: 'run' | 'alert'; id: string | null; agent: LinkedAgent; at: string | null; status: string; text: string }
/** Fuente que no respondió: el panel dice «cobertura parcial» con su nombre, nunca «sin actividad». */
export interface Gap { source: 'lab' | 'shared' | 'harness' | 'agents' | 'exposure'; label: string }

export interface InstrumentLinks { symbol: string; projects: LinkedProject[]; activity: Activity[]; gaps: Gap[] }

interface LabLinks {
  symbol: string;
  projects: { id: string; label: string; shared: boolean; mine: boolean; strategies: LinkedStrategy[]; strategyIds?: string[]; agents: OverviewAgent[] }[];
  partial: { source: 'shared' | 'harness'; project?: string; label?: string; reason: string }[];
}

/** Opciones, CEDEAR y acciones se distinguen por plaza: IOL opera en BYMA; Tastytrade e IBKR, en EE. UU. */
export function instrumentKind(broker: string, type?: string | null): { kind: string; venue: string } {
  const t = (type ?? '').toUpperCase();
  if (broker === 'iol') return { kind: t.includes('CEDEAR') ? 'CEDEAR' : t.includes('OPCION') ? 'Opción' : 'Acción', venue: 'BYMA' };
  return { kind: t === 'OPT' || t === 'FOP' || t.includes('OPTION') ? 'Opción' : 'Acción/ETF', venue: 'EE. UU.' };
}

export async function fetchInstrumentExposure(symbol: string): Promise<InstrumentExposure> {
  const { data } = await apiClient.get<InstrumentExposure>('/Data/Portfolio/Exposure', { params: { underlying: symbol }, timeout: 45_000 });
  return { ...data, rows: data?.rows ?? [], missing: data?.missing ?? [], unavailable: data?.unavailable ?? [], notes: data?.notes ?? [] };
}

/**
 * El vínculo explícito de un agente con este símbolo. La portada incluye una tarea si su `project` es el proyecto o si
 * su `strategy` es una del proyecto, pero sólo dice `serves` (la estrategia). Por eso:
 * - vinculado desde Agentes (WS-0133) o sin estrategia: entró por el proyecto → «del proyecto» (`null`);
 * - sirve a una estrategia que publica el símbolo → «de la estrategia» (su id);
 * - sirve a una estrategia ajena al proyecto: sólo pudo entrar por el proyecto → «del proyecto»;
 * - sirve a otra estrategia del proyecto (no a este símbolo): no se puede probar el vínculo con el proyecto → no se
 *   muestra (`undefined`). Nunca se inventa pertenencia.
 */
export function linkOf(agent: Pick<OverviewAgent, 'serves' | 'linked'>, published: Map<string, string>, projectStrategies: Set<string>): string | null | undefined {
  if (agent.linked || !agent.serves) return null;
  if (published.has(agent.serves)) return agent.serves;
  return projectStrategies.has(agent.serves) ? undefined : null;
}

const runAt = (r: AgentRun) => r.finished_at ?? r.fired_at ?? r.requested_at ?? r.created_at;

/** Proyectos, estrategias, agentes y su actividad para el símbolo. Una fuente caída queda en `gaps`, nunca vacía. */
export async function fetchInstrumentLinks(symbol: string): Promise<InstrumentLinks> {
  const lab = await labRequest<LabLinks>('/instruments/' + encodeURIComponent(symbol) + '/links', undefined, 120_000);
  const gaps: Gap[] = lab.partial.map(p => p.source === 'shared'
    ? { source: 'shared', label: 'Proyectos compartidos sin confirmar' }
    : { source: 'harness', label: `Portada de ${p.label || p.project}` });
  const projects: LinkedProject[] = [];
  const activity: Activity[] = [];
  const cloud: LinkedAgent[] = [];
  let linksFailed = false;
  for (const p of lab.projects) {
    const names = new Map(p.strategies.map(s => [s.id, s.name]));
    // Los agentes guardados desde Agentes (WS-0133) son preferencias privadas de quien mira: nunca los de otro usuario.
    const merged = await withAgentLinks(p.id, { project: p.id, agents: p.agents, strategies: [], files: [], boards: [], chats: [] });
    if (merged.agentLinksUnavailable) linksFailed = true;
    const agents: LinkedAgent[] = [];
    for (const a of merged.agents ?? []) {
      if (a.status === 'cancelled') continue;
      const strategy = linkOf(a, names, new Set(p.strategyIds ?? []));
      if (strategy === undefined) continue;
      const agent: LinkedAgent = { id: a.id, name: a.name || a.id, project: p.id, projectLabel: p.label, strategy,
        strategyName: strategy ? names.get(strategy) ?? null : null, status: a.status, runsOn: a.runs_on, cloud: !!a.linked };
      agents.push(agent);
      if (agent.cloud) { cloud.push(agent); continue; }
      for (const run of a.runs ?? []) activity.push({ key: `${p.id}:${a.id}:${run.at}`, kind: 'run', id: null, agent, at: run.at, status: run.health, text: run.summary });
    }
    projects.push({ id: p.id, label: p.label, shared: p.shared, mine: p.mine, strategies: p.strategies, agents });
  }
  if (linksFailed) gaps.push({ source: 'agents', label: 'Agentes vinculados desde Agentes' });

  // Corridas y avisos de los agentes en la nube vinculados: la API los guarda con id (AgentRun, AgentAlert).
  if (cloud.length) {
    let failed = false;
    const [alerts, ...runs] = await Promise.all([
      fetchAgentAlerts().catch(() => { failed = true; return [] as AgentAlert[]; }),
      ...cloud.map(a => fetchRuns(a.id).catch(() => { failed = true; return [] as AgentRun[]; })),
    ]);
    cloud.forEach((agent, i) => {
      for (const r of runs[i] as AgentRun[]) activity.push({ key: 'run:' + r.id, kind: 'run', id: r.id, agent, at: runAt(r), status: r.status, text: r.summary ?? '' });
      for (const al of (alerts as AgentAlert[]).filter(x => x.agent_key === agent.id)) activity.push({ key: `alert:${agent.id}:${al.id}`, kind: 'alert', id: al.id, agent, at: al.created_at, status: 'alert', text: al.title });
    });
    if (failed) gaps.push({ source: 'agents', label: 'Corridas y avisos de GaleCore' });
  }
  activity.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')));
  return { symbol: lab.symbol, projects, activity, gaps };
}
