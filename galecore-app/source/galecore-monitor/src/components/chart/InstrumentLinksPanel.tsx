import { useEffect, useState } from 'react';
import { Bot, FolderOpen, LineChart } from 'lucide-react';
import { fetchInstrumentExposure, fetchInstrumentLinks, Gap, instrumentKind, InstrumentExposure, InstrumentLinks } from '../../api/instrumentLinks';
import { Button } from '../common/Button';
import { HEALTH } from '../lab/LabProyecto';
import { fmtAmount, fmtChangePct } from '../../utils/formatters';

const ACTIVITY_SHOWN = 8;
const RUN_STATUS: Record<string, string> = { ...HEALTH, requested: 'Pedida', error: 'Falló', skipped: 'Salteada', no_report: 'Sin reporte', alert: 'Aviso' };
const when = (iso: string | null) => iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' }) : '—';

interface Read<T> { symbol: string; data?: T; failed?: boolean }

/**
 * Panel «Vínculos» de Mercado (WS-0144 H1): la exposición del trader al subyacente, los proyectos y estrategias que
 * publican el símbolo, los agentes con vínculo explícito a ellos y su actividad. Se lee al abrirlo; al cambiar de
 * símbolo se descarta lo anterior y no se muestra hasta que llega lo nuevo. Una fuente caída es «cobertura parcial».
 */
export function InstrumentLinksPanel({ symbol, onProject, onStrategy, onAgent, onTrade }: {
  onTrade?: () => void;
  symbol: string;
  onProject: (project: string) => void;
  onStrategy: (project: string, strategy: string) => void;
  onAgent: (project: string, agent: string) => void;
}) {
  const [links, setLinks] = useState<Read<InstrumentLinks>>({ symbol });
  const [exposure, setExposure] = useState<Read<InstrumentExposure>>({ symbol });
  useEffect(() => {
    let live = true;
    setLinks({ symbol }); setExposure({ symbol });
    fetchInstrumentLinks(symbol).then(data => { if (live) setLinks({ symbol, data }); }).catch(() => { if (live) setLinks({ symbol, failed: true }); });
    fetchInstrumentExposure(symbol).then(data => { if (live) setExposure({ symbol, data }); }).catch(() => { if (live) setExposure({ symbol, failed: true }); });
    return () => { live = false; };
  }, [symbol]);
  // Lo leído para otro símbolo no se muestra nunca, ni por un instante.
  const l = links.symbol === symbol ? links : { symbol };
  const x = exposure.symbol === symbol ? exposure : { symbol };

  const gaps: Gap[] = [
    ...(x.failed ? [{ source: 'exposure' as const, label: 'Exposición (API)' }] : []),
    ...(l.failed ? [{ source: 'lab' as const, label: 'Proyectos y agentes (Lab)' }] : []),
    ...(l.data?.gaps ?? []),
  ];
  const projects = l.data?.projects ?? [];
  const strategies = projects.flatMap(p => p.strategies.map(s => ({ ...s, project: p })));
  const agents = projects.flatMap(p => p.agents);
  const agentGap = gaps.some(g => g.source === 'agents' || g.source === 'lab');

  return <aside className="chart-panel instrument-links" aria-label={`Vínculos de ${symbol}`}>
    {gaps.length > 0 && <p className="instrument-links-partial" role="status">Cobertura parcial: falta {gaps.map(g => g.label).join(', ')}.</p>}

    <section aria-label="Exposición">
      {onTrade && <Button compact onClick={onTrade}>Abrir en Trade</Button>}
      <h3>Tu exposición a {symbol}</h3>
      {!x.data && !x.failed && <p className="instrument-links-note" role="status">Consultando…</p>}
      {x.failed && <p className="instrument-links-note">Sin datos: la API no respondió.</p>}
      {x.data && <>
        <p className="instrument-links-total"><b>{fmtAmount(x.data.totalUsd)}</b>{x.data.pctOfPortfolio != null && <span>{fmtChangePct(x.data.pctOfPortfolio).replace(/^\+/, '')} de la cartera</span>}</p>
        <p className="instrument-links-note">Por subyacente: suma acciones, CEDEAR y opciones de {symbol}.</p>
        {x.data.rows.length === 0 && x.data.missing.length === 0 && <p className="instrument-links-note">Sin posiciones en {symbol}.</p>}
        <ul>
          {x.data.rows.map((r, i) => { const k = instrumentKind(r.broker, r.type); return <li key={'r' + i}>
            <span title={`${r.symbol} · ${k.kind} · ${k.venue}${r.method === 'delta' ? ' · por delta' : ''}`}>{r.symbol} · {k.kind} · {k.venue}</span><b>{fmtAmount(r.exposureUsd)}</b></li>; })}
          {x.data.missing.map((m, i) => { const k = instrumentKind(m.broker, null); return <li key={'m' + i} className="instrument-links-missing">
            <span title={m.reason}>{m.symbol} · {k.venue} · sin calcular</span><b title={m.reason} aria-label={`Sin valor: ${m.reason}`}>—</b></li>; })}
        </ul>
      </>}
    </section>

    {!l.data && !l.failed && <p className="instrument-links-note" role="status">Consultando proyectos y agentes…</p>}
    {l.data && projects.length === 0 && gaps.length === 0 && <p className="instrument-links-note">{symbol} no está en tus proyectos ni en los compartidos con vos.</p>}
    {l.data && projects.length === 0 && gaps.length > 0 && <p className="instrument-links-note">Sin vínculos en lo que se pudo leer.</p>}

    {projects.length > 0 && <section aria-label="Proyectos">
      <h3>Proyectos</h3>
      <ul>{projects.map(p => <li key={p.id}><button type="button" onClick={() => onProject(p.id)} aria-label={`Abrir proyecto ${p.label}`}>
        <FolderOpen size={13} aria-hidden="true" /><span className="instrument-links-item"><b>{p.label}</b>
          <small>{p.strategies.length === 1 ? 'Por estrategia' : 'Por estrategias'} · {p.strategies.map(s => s.name).join(', ')}{p.mine ? '' : ' · Compartido con vos'}</small></span>
      </button></li>)}</ul>
    </section>}

    {strategies.length > 0 && <section aria-label="Estrategias">
      <h3>Estrategias</h3>
      <ul>{strategies.map(s => <li key={s.project.id + ':' + s.id}><button type="button" onClick={() => onStrategy(s.project.id, s.id)} aria-label={`Abrir estrategia ${s.name}`}>
        <LineChart size={13} aria-hidden="true" /><span className="instrument-links-item"><b>{s.name}</b><small>de {s.project.label}</small></span>
      </button></li>)}</ul>
    </section>}

    {projects.length > 0 && <section aria-label="Agentes">
      <h3>Agentes</h3>
      {agents.length === 0 && !agentGap && <p className="instrument-links-note">Ningún agente está vinculado a estos proyectos.</p>}
      <ul>{agents.map(a => <li key={a.project + ':' + a.id}><button type="button" onClick={() => onAgent(a.project, a.id)} aria-label={`Abrir agente ${a.name}`}>
        <Bot size={13} aria-hidden="true" /><span className="instrument-links-item"><b>{a.name}</b>
          <small>{a.strategyName ? `de la estrategia ${a.strategyName}` : `del proyecto ${a.projectLabel}`}</small></span>
      </button></li>)}</ul>
    </section>}

    {agents.length > 0 && <section aria-label="Actividad">
      <h3>Actividad</h3>
      {l.data!.activity.length === 0 && !agentGap && <p className="instrument-links-note">Sin corridas ni avisos registrados.</p>}
      <ul>{l.data!.activity.slice(0, ACTIVITY_SHOWN).map(a => <li key={a.key} className="instrument-links-activity">
        <span className="instrument-links-item"><b>{a.kind === 'alert' ? a.text : a.agent.name}</b>
          <small>{when(a.at)} · {RUN_STATUS[a.status] ?? a.status}{a.kind === 'alert' ? ` · ${a.agent.name}` : ''}{a.id ? ` · id ${a.id}` : ''}</small></span>
      </li>)}</ul>
    </section>}
  </aside>;
}
