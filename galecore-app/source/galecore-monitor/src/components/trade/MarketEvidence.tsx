import React from 'react';
import type { Metric, Situation } from '../../api/trade';
import { num, tone } from './format';
import { Spark } from './charts';

export const metricName = (m: Metric) => m.id === 'vol.prima' ? 'VIX 30d − RV SPY 21r' : m.name;
export const amount = (m: Metric) => m.value == null ? '—' : num(m.value, m.unit === 'de 11' ? 0 : 2) + (m.unit ? ' ' + m.unit : '');
export const deltaUnit = (m: Metric) => m.unit === '%' ? 'pp' : m.unit === 'de 11' ? 'sect.' : m.unit;

// Comparaciones de contexto, sin atribuir dirección ni causalidad.
const contrasts: Record<string, string[]> = {
  'vol.vvix': ['vol.vix', 'vol.corta'], 'vol.prima': ['vol.vix', 'vol.rv21', 'vol.rv10'],
  'vol.rv21': ['vol.rv10', 'vol.vix'], 'macro.corr': ['macro.bonos', 'precio.ret5'],
  'macro.dolar': ['macro.bonos', 'macro.oro'], 'precio.ret5': ['interna.sectores', 'interna.iguales'],
};
export function evidenceIds(s: Situation) {
  const id = s.metrics[0];
  const context = contrasts[id] ?? (id?.startsWith('vol.') ? ['vol.vix', 'vol.rv21'] : ['precio.ret5', 'vol.vix']);
  return Array.from(new Set([...s.metrics, ...context]));
}

// Dirección del último cambio respecto del extremo que activó la situación.
// No estima un percentil anterior ni reclasifica la señal del servidor.
function evolution(s: Situation, m?: Metric) {
  if (s.new) return 'Nueva';
  const d = m?.change1;
  if (!d || !/\.(alto|bajo)$/.test(s.id)) return 'Persistente';
  return (d > 0) === s.id.endsWith('.alto') ? 'Se intensifica' : 'Se normaliza';
}

export function Evidence({ s, metrics, open, toggle, active, select }: {
  s: Situation; metrics: Metric[]; open: boolean; toggle: () => void; active: string; select: (id: string) => void;
}) {
  const find = (id: string) => metrics.find(m => m.id === id);
  const m = find(s.metrics[0]);
  const title = s.metrics.length === 1 && m ? metricName(m) : s.title;
  const after = s.after;
  return <li className={'tr-sit tr-evidence' + (open ? ' open' : '')}>
    <button type="button" aria-expanded={open} onClick={toggle}>
      <strong>{title}</strong><b className="num">{m && amount(m)}</b>
      <span title="Dirección del valor en la última rueda respecto del extremo de activación">
        {s.new ? <em>Nueva</em> : evolution(s, m) + ' · ' + s.sessionsActive + ' ruedas'}
      </span>
      <span className="num">{s.percentile != null && 'P' + num(s.percentile, 0)} {m && <span className={tone(m.change1)}>Δ {num(m.change1, 2, true)}</span>}</span>
    </button>
    {open && <div className="tr-proof">
      {(!m || s.metrics.length > 1) && <p>{s.fact}</p>}
      {m && s.metrics.length === 1 && <p>{m.definition}</p>}
      <h4>Contraste · Δ 1 rueda</h4>
      {evidenceIds(s).map(id => {
        const item = find(id);
        return item && <button type="button" key={id} aria-pressed={active === id} onClick={() => select(id)} title={item.definition}>
          <span>{metricName(item)}</span><Spark values={item.series} label={item.name}/>
          <b>{amount(item)}</b><span className={tone(item.change1)}>{num(item.change1, 2, true)} {item.change1 != null && deltaUnit(item)}</span>
        </button>;
      })}
      <p><b>Observar</b> · {s.watch}</p>
      <details><summary>Lecturas y antecedentes</summary>
        <p>{s.readingA}</p><p>{s.readingB}</p>
        {after && <p>{after.episodes} casos · {after.sessions} ruedas · {after.medianPct == null ? 'Muestra insuficiente' :
          'SPY ' + num(after.lowPct) + ' % a ' + num(after.highPct) + ' % · mediana ' + num(after.medianPct) + ' %'}</p>}
      </details>
    </div>}
  </li>;
}
