import React, { useState } from 'react';
import { ArrowRight, Check } from 'lucide-react';

/**
 * Conexiones de un agente (WS-0133, etapa 2): qué lo dispara, qué usa y dónde deja el resultado.
 *
 * Sólo con lo que se publica (decisión del owner, 14/12): la configuración del agente y, por corrida, quién la
 * disparó, el modelo y si dejó informe. Al elegir una corrida, cada paso dice si esa corrida lo acredita; lo que la
 * corrida no registra (qué skills o herramientas usó de verdad) queda «Sin datos», nunca se deduce del texto libre.
 */

export interface FlowRun {
  at: string; invoked_by?: string | null; model?: string | null; failed: boolean; result?: string;
  has_report: boolean; cost?: string | null; duration_s?: number | null;
}

export interface FlowConfig {
  trigger: string;              // «Días hábiles, 16:30 NY»
  agent: string;                // nombre del agente
  model?: string | null;        // modelo configurado, si se publica
  uses: { label: string; kind: 'Skill' | 'Método' | 'Herramienta' | 'Capacidad' }[];
  delivery: { key: string; label: string }[];
}

type Mark = 'config' | 'run' | 'none';

function Step({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="agents-flow-step" aria-label={title}><h3>{title}</h3><ul>{children}</ul></section>;
}

function Node({ mark, label, detail }: { mark: Mark; label: string; detail?: string | null }) {
  return <li className={`agents-flow-node ${mark}`}>
    {mark === 'run' && <Check size={16} aria-label="Registrado en la corrida" />}
    <span><strong>{label}</strong>{detail && <span>{detail}</span>}</span>
  </li>;
}

const origin = (by?: string | null) => (by === 'scheduler' || by === 'vps' || by === 'schedule' ? 'Programada' : by ? 'Manual' : null);

function runLabel(r: FlowRun, when: (iso: string) => string): string {
  return `${when(r.at)} · ${r.failed ? 'No se completó' : 'Completada'}`;
}

export function AgentFlow({ config, runs, when }: { config: FlowConfig; runs: FlowRun[]; when: (iso: string) => string }) {
  const [pick, setPick] = useState<number | null>(runs.length ? 0 : null);
  const run = pick === null ? null : runs[pick] ?? null;
  const by = run ? origin(run.invoked_by) : null;
  return <div className="agents-flow">
    <div className="agents-flow-bar">
      <label>Ver
        <select value={pick ?? ''} onChange={e => setPick(e.target.value === '' ? null : Number(e.target.value))}>
          <option value="">Sólo configuración</option>
          {runs.map((r, i) => <option key={r.at + i} value={i}>{runLabel(r, when)}</option>)}
        </select>
      </label>
      <span className="agents-flow-legend"><i className="config" />Configurado{run && <><Check size={16} aria-hidden="true" />Registrado en la corrida</>}</span>
    </div>
    <div className="agents-flow-steps">
      <Step title="Disparador">
        <Node mark={run && by === 'Programada' ? 'run' : 'config'} label="Programado" detail={config.trigger} />
        {run && by === 'Manual' && <Node mark="run" label="Manual" detail="Ejecutada a pedido" />}
        {run && !by && <Node mark="none" label="Sin datos" detail="La corrida no dice quién la disparó" />}
      </Step>
      <ArrowRight className="agents-flow-arrow" size={18} aria-hidden="true" />
      <Step title="Agente">
        <Node mark={run ? 'run' : 'config'} label={config.agent}
          detail={run ? [run.model, run.duration_s != null ? `${Math.round(run.duration_s)} s` : null, run.cost].filter(Boolean).join(' · ') || null : config.model} />
      </Step>
      <ArrowRight className="agents-flow-arrow" size={18} aria-hidden="true" />
      <Step title="Usa">
        {config.uses.length ? config.uses.map(u => <Node key={u.kind + u.label} mark="config" label={u.label} detail={u.kind} />)
          : <Node mark="none" label="Sin datos" detail="No se publicó qué usa" />}
        {run && config.uses.length > 0 && <li className="agents-flow-note">La corrida no registra qué usó</li>}
      </Step>
      <ArrowRight className="agents-flow-arrow" size={18} aria-hidden="true" />
      <Step title="Entrega">
        {config.delivery.map(d => {
          const proved = !!run && d.key === 'historial' && run.has_report;
          return <Node key={d.key} mark={proved ? 'run' : run && d.key === 'historial' ? 'none' : 'config'} label={d.label}
            detail={run && d.key === 'historial' ? (run.has_report ? 'Dejó informe' : 'Sin informe') : run && !proved ? 'Sin datos' : null} />;
        })}
      </Step>
    </div>
  </div>;
}
