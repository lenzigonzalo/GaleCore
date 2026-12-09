import { useEffect, useState } from 'react';
import { ArrowUpRight, LineChart } from 'lucide-react';
import type { Overview } from './LabProyecto';
import { cachedOverview, loadOverview } from './labOverview';
import { strategyName } from '../shadow/panelPresentation';

export function LabProjectInstruments({ projectId, running, onOpen }: { projectId: string; running: boolean; onOpen: (symbol: string) => void }) {
  const [snapshot, setSnapshot] = useState<Overview | null>(() => cachedOverview<Overview>(projectId) ?? null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    setFailed(false);
    setSnapshot(cachedOverview<Overview>(projectId) ?? null);
    loadOverview<Overview>(projectId)
      .then(data => { if (live) setSnapshot(data); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [projectId, running]);

  const instruments = new Map<string, Set<string>>();
  for (const strategy of snapshot?.strategies ?? []) {
    const symbol = strategy.symbol?.trim().toUpperCase();
    if (!symbol || strategy.shared_without_design) continue;
    const origins = instruments.get(symbol) ?? new Set<string>();
    origins.add(strategyName(strategy.name || strategy.id));
    instruments.set(symbol, origins);
  }

  return <section className="lab-group wt-project-instruments" aria-label="Instrumentos">
    <h3><LineChart size={16} aria-hidden="true" />Instrumentos</h3>
    {failed && <div className="lab-row empty" role="status">No se pudieron actualizar los instrumentos.</div>}
    {!snapshot && !failed && <div className="lab-row empty" role="status">Consultando instrumentos…</div>}
    {snapshot && !failed && instruments.size === 0 && <div className="lab-row empty">Las estrategias de este proyecto todavía no informan instrumentos.</div>}
    {Array.from(instruments).sort(([left], [right]) => left.localeCompare(right)).map(([symbol, origins]) =>
      <div className="lab-row" key={symbol}>
        <button type="button" className="lab-row-open" aria-label={`Abrir gráfico de ${symbol}`} onClick={() => onOpen(symbol)}>
          <span className="lab-row-name"><strong>{symbol}</strong><small>{origins.size === 1 ? 'Por estrategia' : 'Por estrategias'} · {Array.from(origins).join(', ')}</small></span>
          <ArrowUpRight size={16} className="lab-row-ico" aria-hidden="true" />
        </button>
      </div>
    )}
  </section>;
}
