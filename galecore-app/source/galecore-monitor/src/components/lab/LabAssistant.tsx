import React, { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { SupervisorAlerts, useAgentAlerts, useStrikeAlerts } from '../layout/SupervisorAlerts';
import { cachedOverview, loadOverview } from './labOverview';
import { useAgentProjectRevision } from '../../api/agentProjects';
import { nowRows, Vigil } from '../../api/vigilando';
import './LabVigil.css';
import { HEALTH, HealthIcon, Overview, OverviewAgent, RUNS_ON, STATUS, whenOf } from './LabProyecto';

// Asistente del Chat (WS-0107, paso 2): una ventana con lo que pasa ahora (avisos) y los agentes del proyecto enfocado.
export type AssistantTab = 'now' | 'agents';
const PREF = 'galecore:lab:assistant', SEEN = 'galecore:lab:assistant-seen', VIGIL_SEEN = 'galecore:lab:assistant-vigil-seen';
const DAY_MS = 86_400_000;
/** Ancho mínimo del área de trabajo para que la ventana se acople sola sin tapar nada. */
export const DOCK_MIN = 920;

const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* sólo preferencia */ } };
const readSeen = (): Set<string> => { try { return new Set(JSON.parse(read(SEEN) || '[]')); } catch { return new Set(); } };

/**
 * Estado del asistente. Aparece sola (acoplada) con una única vista —chat o portada— y lugar al costado; si no, el botón la abre flotando.
 * Cerrarla con × la deja cerrada hasta que se abra con el botón. Un aviso nuevo (strike o de un agente) la abre en «Ahora».
 */
export function useAssistant({ live, stage, single, vigils = [] }: { live: boolean; /** Vigilancias de todos los símbolos (reglas y agentes en la nube): «Ahora» dice cómo les fue desde la última vez que se miró. */ vigils?: Vigil[]; stage: React.RefObject<HTMLElement | null>; /** Una sola vista y es un chat o la portada. */ single: boolean }) {
  const [width, setWidth] = useState(0);
  const [pref, setPref] = useState<string | null>(() => read(PREF));
  const [floating, setFloating] = useState(false);
  const [tab, setTab] = useState<AssistantTab>('now');
  const [seen, setSeen] = useState<Set<string>>(readSeen);
  // Hora de «visto» de las vigilancias: lo que se muestra se mide contra la del arranque; el contador, contra la última vez que se miró.
  const [seenAt, setSeenAt] = useState<number>(() => { const n = Number(read(VIGIL_SEEN)); return Number.isFinite(n) && n > 0 ? n : Date.now() - DAY_MS; });
  const [baseSince] = useState(seenAt);
  const vigilRows = nowRows(vigils, baseSince);
  const vigilNew = nowRows(vigils, seenAt).length;
  const vigilKey = vigilNew + ':' + vigilRows.map(r => r.id).join('|');
  // El área de trabajo cambia de ancho al ampliar, dividir, ocultar la lista (Ctrl+B) o redimensionar la ventana.
  useLayoutEffect(() => {
    const el = stage.current; if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(el); window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, [stage]);
  const room = single && width >= DOCK_MIN;
  const on = room ? pref !== 'closed' : floating;
  const docked = room && on;
  const open = useCallback(() => { setPref('open'); write(PREF, 'open'); setFloating(!room); }, [room]);
  const close = useCallback(() => { setPref('closed'); write(PREF, 'closed'); setFloating(false); }, []);
  // Escape cierra la ventana flotante (no la acoplada, que no estorba).
  useEffect(() => {
    if (!on || docked) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || (e.target as HTMLElement | null)?.closest?.('[role="dialog"], [role="listbox"], [role="combobox"], .wt-menu, .lab-rename')) return;
      setFloating(false);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [on, docked]);

  // Un aviso nuevo (strike o de un agente) abre la ventana en «Ahora», como lo hacía la columna de avisos.
  const onNew = () => { setTab('now'); open(); };
  const { alerts: strike, notice: strikeNotice } = useStrikeAlerts(live, onNew);
  const agentAlerts = useAgentAlerts(live, onNew);
  const ids = [...strike.map(a => 's:' + a.id), ...agentAlerts.map(a => `a:${a.agent_key}:${a.id}`)];
  const unseen = ids.filter(id => !seen.has(id));
  // Lo que se ve en «Ahora» con la ventana abierta queda visto.
  const idsKey = unseen.join('|');
  useEffect(() => {
    if (!on || tab !== 'now' || !unseen.length) return;
    const next = new Set(seen); unseen.forEach(id => next.add(id));
    setSeen(next); write(SEEN, JSON.stringify(Array.from(next).slice(-200)));
  }, [on, tab, idsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!on || tab !== 'now' || !vigilNew) return;
    const now = Date.now(); setSeenAt(now); write(VIGIL_SEEN, String(now));
  }, [on, tab, vigilKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return { on, docked, tab, setTab, count: unseen.length + vigilNew, vigilRows, strike, strikeNotice, agentAlerts, toggle: () => (on ? close() : open()), close };
}

function AgentCard({ agent, onOpen }: { agent: OverviewAgent; onOpen: () => void }) {
  return <div className="wt-asst-agent">
    <button type="button" className="wt-asst-agent-open" aria-label={'Agente ' + agent.name} title="Abrir en la portada del proyecto" onClick={onOpen}>
      <b>{agent.name}</b>
      <span className="wt-asst-meta">{agent.schedule} · {RUNS_ON[agent.runs_on] || agent.runs_on} · {STATUS[agent.status] || agent.status}</span>
    </button>
    {agent.runs.length ? agent.runs.slice(0, 3).map((r, i) => <div className="wt-asst-run" key={i}><HealthIcon health={r.health}/><span>{r.summary || HEALTH[r.health]}</span><small>{whenOf(r.at)}</small></div>)
      : <div className="wt-asst-run none">{agent.linked ? 'Sin corridas publicadas' : 'Todavía no corrió'}</div>}
  </div>;
}

/** Pestaña «Agentes»: los del proyecto enfocado, de la portada (se muestra la última leída y se refresca por detrás). */
function Agents({ projectId, onOpen }: { projectId: string; onOpen: (agent: string) => void }) {
  const [data, setData] = useState<Overview | null>(() => cachedOverview<Overview>(projectId) ?? null);
  const [failed, setFailed] = useState(false);
  const linksRevision = useAgentProjectRevision();
  useEffect(() => {
    let live = true; setFailed(false); setData(cachedOverview<Overview>(projectId) ?? null);
    loadOverview<Overview>(projectId).then(v => { if (live) setData(v); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [projectId, linksRevision]);
  if (!data) return failed ? <p className="wt-asst-empty" role="alert">No se pudieron leer los agentes.</p> : <p className="wt-asst-empty" role="status">Leyendo…</p>;
  const agents = data.agents ?? [];
  return <>{data.agentLinksUnavailable && <p className="wt-asst-empty">No se pudieron consultar los vínculos de Agentes.</p>}
    {agents.length ? agents.map(a => <AgentCard key={a.id} agent={a} onOpen={() => onOpen(a.id)}/>)
      : !data.agentLinksUnavailable && <p className="wt-asst-empty">Este proyecto no tiene agentes todavía</p>}</>;
}

/** La ventana: «Sobre <proyecto>», pestañas Ahora y Agentes. */
export function LabAssistant({ assistant, projectId, projectName, onOpenAgent, onOpenVigil }: {
  assistant: ReturnType<typeof useAssistant>; projectId: string; projectName: string; onOpenAgent: (agent: string) => void; onOpenVigil?: (id: string) => void;
}) {
  const { tab, setTab, docked, count, vigilRows, strike, strikeNotice, agentAlerts, close } = assistant;
  return <aside className={'wt-asst-win' + (docked ? ' dock' : '')} aria-label="Asistente" data-docked={docked}>
    <div className="wt-asst-head"><span>Sobre <b>{projectName}</b></span><button type="button" className="wt-asst-x" aria-label="Cerrar el asistente" title="Cerrar (se vuelve a abrir con «Asistente»)" onClick={close}><X size={15}/></button></div>
    <div className="wt-asst-tabs" role="group" aria-label="Asistente">
      <button type="button" className={tab === 'now' ? 'on' : ''} aria-pressed={tab === 'now'} onClick={() => setTab('now')}>Ahora{count > 0 && <em>{count}</em>}</button>
      <button type="button" className={tab === 'agents' ? 'on' : ''} aria-pressed={tab === 'agents'} onClick={() => setTab('agents')}>Agentes</button>
    </div>
    <div className="wt-asst-body">
      {tab === 'now' && vigilRows.length > 0 && <ul className="wt-asst-vig" aria-label="Vigilando">
        {vigilRows.map(r => <li key={r.id}><button type="button" className={r.failed ? 'bad' : ''} onClick={() => onOpenVigil?.(r.id)}>{r.failed && <AlertTriangle size={13} aria-hidden="true"/>}<span>{r.text}</span></button></li>)}
      </ul>}
      {tab === 'now' ? <SupervisorAlerts embedded strike={strike} strikeNotice={strikeNotice} agents={agentAlerts}/> : <Agents projectId={projectId} onOpen={onOpenAgent}/>}
    </div>
  </aside>;
}
