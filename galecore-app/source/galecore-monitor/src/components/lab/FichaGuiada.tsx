import React, { useEffect, useState } from 'react';
import { Check, Cog, MessageSquare, Target } from 'lucide-react';
import type { StrategyView } from '../../pages/LabStrategySheet';
import { cachedOverview, loadOverview } from './labOverview';
import { HealthIcon, whenOf, type Overview } from './LabProyecto';
import './FichaGuiada.css';

// Boceto WS-0118 (06/12): la ficha de una estrategia con su tipo, en qué paso está, sus reglas, qué la vigila y qué
// falta para el paso que sigue. Tipos provisorios (Trade / Bot) hasta que el owner decida cómo se separan.
export type Kind = 'trade' | 'bot';
type Rule = NonNullable<NonNullable<StrategyView['current']>['rules']>[number] & { watch?: { symbol: string; metric: string; condition: string; threshold: number } | null };
type Current = NonNullable<StrategyView['current']> & { stage?: string; thesis?: string; symbol?: string; horizon?: string };

const METRIC: Record<string, [string, string]> = {
  price: ['precio', 'con cada precio'], gamma_zero: ['gamma cero', 'al recalcular GEX'], call_wall: ['nivel de calls', 'al recalcular GEX'],
  put_wall: ['nivel de puts', 'al recalcular GEX'], iv_rank: ['IV rank', 'al cierre'],
};
const BLOCK: Record<string, string> = { entry: 'Entrada', invalidation: 'Invalida', monitoring: 'Vigila', exit: 'Salida', risk: 'Riesgo', sizing: 'Tamaño', construction: 'Qué opera', operational: 'Operación', adjustment: 'Ajuste' };
const BOT_BLOCKS = ['construction', 'sizing', 'exit'];

export function kindOf(c: Current, mode?: string | null): Kind {
  return c.stage === 'complete' || mode === 'shadow' || (c.rules || []).some(r => BOT_BLOCKS.includes(r.block)) ? 'bot' : 'trade';
}

/** Los pasos de cada tipo y en cuál está: los anteriores hechos, el actual marcado. */
export function stepsOf(kind: Kind, c: Current, mode?: string | null): { steps: string[]; at: number } {
  const byStage: Record<string, number> = { idea: 0, hypothesis: 1, rules: 2, ready: 3, complete: 3 };
  if (kind === 'trade') return { steps: ['Idea', 'Hipótesis', 'Reglas', '¿La activo?', 'Avisos activos'], at: mode === 'seguimiento' ? 4 : byStage[c.stage || 'idea'] ?? 0 };
  const at = mode === 'shadow' ? 5 : c.approved ? 4 : c.stage === 'complete' ? (c.critique ? 4 : 3) : byStage[c.stage || 'idea'] ?? 0;
  return { steps: ['Idea', 'Hipótesis', 'Reglas completas', 'Crítica', 'Aprobación', 'Simulando'], at: Math.min(at, 5) };
}

function watchText(r: Rule): string {
  if (!r.watch) return '';
  const [metric] = METRIC[r.watch.metric] || [r.watch.metric];
  return `${r.watch.symbol} ${metric} ${r.watch.condition === 'above' ? '≥' : '≤'} ${r.watch.threshold.toLocaleString('es-AR')}`;
}

/** Lo que falta para el paso que sigue, junto y sin nombres de campo. */
export function missingOf(kind: Kind, c: Current): string[] {
  const rules = (c.rules || []) as Rule[];
  const of = (b: string) => rules.filter(r => r.block === b);
  if (kind === 'trade') return [
    ...(!c.hypothesis?.mechanism ? ['Por qué pasaría'] : []),
    ...(!of('entry').length ? ['Qué dispara el aviso'] : of('entry').some(r => r.watch) ? [] : ['La entrada no se vigila sola']),
    ...(!of('invalidation').length ? ['Qué la invalida'] : of('invalidation').some(r => r.watch) ? [] : ['La invalidación no se vigila sola']),
  ];
  return [
    ...(!c.hypothesis?.mechanism ? ['Por qué pasaría'] : []),
    ...['construction', 'exit', 'sizing'].filter(b => !of(b).length).map(b => BLOCK[b]),
    ...(c.stage === 'complete' && !c.critique ? ['Crítica'] : []),
    ...(c.owner_decisions || []).filter(d => d.status !== 'decided').map(d => d.question),
  ];
}

const NEXT: Record<Kind, string[]> = {
  trade: ['Falta por qué pasaría y qué la invalida.', 'Falta la regla que dispara el aviso.', 'Reglas armadas: falta tu ok para activarla.', 'Lista: falta tu «sí» para activar los avisos.', 'GaleCore vigila y te avisa por mail.'],
  bot: ['Falta por qué pasaría y qué la invalida.', 'Falta completar qué opera, cuándo sale y cuánto.', 'Falta que el crítico la lea antes de aprobarla.', 'Criticada: falta tu aprobación para simularla.', 'Aprobada: falta pasarla a simulación.', 'GaleCore la simula con precios reales.'],
};

export function FichaGuiada({ strategy, name, projectId, onChat, detail }: { strategy: StrategyView | null; name: string; projectId: string; onChat: () => void; detail?: React.ReactNode }) {
  const [overview, setOverview] = useState<Overview | undefined>(() => cachedOverview<Overview>(projectId));
  useEffect(() => { let on = true; loadOverview<Overview>(projectId).then(v => { if (on) setOverview(v); }).catch(() => {}); return () => { on = false; }; }, [projectId]);
  const c = strategy?.current as Current | undefined;
  if (!c) return null;
  const mode = overview?.strategies?.find(s => s.id === name)?.mode ?? null;
  const kind = kindOf(c, mode);
  const { steps, at } = stepsOf(kind, c, mode);
  const rules = (c.rules || []) as Rule[];
  const shown = kind === 'trade' ? rules.filter(r => ['entry', 'invalidation'].includes(r.block)) : rules.filter(r => r.block !== 'operational');
  const watched = rules.filter(r => r.watch);
  const agents = (overview?.agents || []).filter(a => a.serves === name);
  const missing = missingOf(kind, c);
  const status = mode === 'seguimiento' ? ['on', 'Avisos activos'] : mode === 'shadow' ? ['on', 'Simulando'] : ['off', 'Sin activar'];
  const invalidates = c.hypothesis?.failure_conditions || [];
  return <section className="ficha-guiada" aria-label="Ficha de la estrategia">
    <header className="fg-head">
      <span className={'fg-kind ' + kind} title={kind === 'trade' ? 'Trade: decidís vos, GaleCore avisa' : 'Bot: deciden las reglas, GaleCore simula'}>{kind === 'trade' ? <Target size={15}/> : <Cog size={15}/>}{kind === 'trade' ? 'Trade' : 'Bot'}</span>
      {c.symbol && <span className="fg-tag">{c.symbol}</span>}
      <span className={'fg-status ' + status[0]}>{status[1]}</span>
    </header>
    <ol className="fg-steps" aria-label="Pasos">
      {steps.map((s, i) => <li key={s} className={i < at ? 'done' : i === at ? 'now' : ''} aria-current={i === at ? 'step' : undefined}><span>{i < at ? <Check size={13}/> : i === steps.length - 1 && i === at ? '●' : i + 1}</span>{s}</li>)}
    </ol>
    <div className="fg-next"><span>{NEXT[kind][at]}</span><button type="button" className="fg-chat" onClick={onChat}><MessageSquare size={15}/>Seguir en el chat</button></div>

    <div className="fg-grid">
      <div className="fg-card">
        <h3>Tesis</h3>
        <p>{c.thesis || c.hypothesis?.mechanism || c.purpose}</p>
        {c.thesis && c.hypothesis?.mechanism && <><h3>Por qué pasaría</h3><p>{c.hypothesis.mechanism}</p></>}
        {!!invalidates.length && !rules.some(r => r.block === 'invalidation') && <><h3>Qué la invalida</h3><ul>{invalidates.map((v, i) => <li key={i}>{v}</li>)}</ul></>}
      </div>
      <div className="fg-card">
        <h3>Reglas</h3>
        {shown.length ? <table className="fg-rules"><tbody>{shown.map(r => <tr key={r.id}>
          <th>{BLOCK[r.block] || r.block}</th>
          <td><p>{r.text}</p>{r.watch ? <small className="fg-watch">Vigila GaleCore · {watchText(r)} · {(METRIC[r.watch.metric] || ['', ''])[1]}</small>
            : r.runtime === 'not_applicable' ? null : <small className="fg-nowatch">No se vigila sola{r.runtime_note ? ': ' + r.runtime_note : ''}</small>}</td>
        </tr>)}</tbody></table> : <p className="fg-muted">Todavía sin reglas.</p>}
        {!!missing.length && <div className="fg-missing"><strong>Falta</strong><span>{missing.join(' · ')}</span></div>}
      </div>
    </div>

    <div className="fg-card fg-watching">
      <h3>Qué la vigila</h3>
      <div className="fg-row"><span className="fg-ico"><Target size={15}/></span>
        <span>{watched.length ? `${watched.length} ${watched.length === 1 ? 'regla' : 'reglas'} en código · 0 tokens` : 'Ninguna regla vigilada todavía'}</span>
        <span className="fg-muted">{mode === 'seguimiento' ? 'activas' : 'se activan con tu «sí»'}</span></div>
      {agents.map(a => <div className="fg-row" key={a.id}><span className="fg-ico"><HealthIcon health={a.runs[0]?.health}/></span>
        <span>Agente «{a.name}» · {a.schedule}</span><span className="fg-muted">{a.runs[0] ? 'última ' + whenOf(a.runs[0].at) : 'todavía no corrió'}</span></div>)}
      {!agents.length && <div className="fg-row"><span className="fg-ico"><Cog size={15}/></span><span className="fg-muted">Sin agentes para esta estrategia</span></div>}
    </div>
    {kind === 'bot' && detail && <details className="fg-detail"><summary>Detalle completo del bot (construcción, parámetros, evaluación, crítica)</summary>{detail}</details>}
  </section>;
}
