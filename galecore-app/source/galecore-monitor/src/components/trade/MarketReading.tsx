import React from 'react';
import type { MarketReadingData, ReadingExplanation, ReadingFact, ReadingLeg } from '../../api/marketReading';
import { Button } from '../common/Button';
import { HelpTip } from '../common/HelpTip';
import { Status } from '../common/Status';
import { clock, day, num } from './format';
import './MarketReading.css';

const STATUS: Record<ReadingExplanation['status'], string> = { se_sostiene: 'Se sostiene', en_duda: 'En duda', no_arranca: 'Sin cambios', sin_dato: 'Sin dato' };
const unit = (l: ReadingLeg) => l.unit === 'de 11' ? ' de 11' : l.unit === '%' ? ' %' : ' ' + l.unit;
const move = (l?: ReadingLeg) => !l || l.move == null ? '—' : (l.unit === 'de 11' ? num(l.move, 0) : num(l.move, 2, true)) + unit(l);
const why = (l?: ReadingLeg) => !l || l.move != null ? undefined : l.state === 'viejo' ? `Último dato: ${day(l.asOf)}` : 'Sin dato confiable';

function Facts({ title, facts, mark }: { title: string; facts: ReadingFact[]; mark: string }) {
  return facts.length === 0 ? null : <div className="mr-facts">
    <h4>{title}</h4>
    <ul>{facts.map(f => <li key={f.origin + f.text}><i aria-hidden="true">{mark}</i>{f.text}</li>)}</ul>
  </div>;
}

/** Los movimientos en los dos plazos. En negrita, los que son grandes para su costumbre. */
function Measures({ r }: { r: MarketReadingData }) {
  const week = r.week!, last = r.last!, rows = [week.spy, ...week.legs];
  return <table className="mr-table">
    <thead><tr><th scope="col">Movimiento</th><th scope="col">1 rueda</th><th scope="col">5 ruedas</th><th scope="col">Mediana en 5</th></tr></thead>
    <tbody>{rows.map(l => {
      const one = l.id === 'spy' ? last.spy : last.legs.find(x => x.id === l.id);
      return <tr key={l.id}><th scope="row">{l.name}</th>{[one, l].map((x, i) => <td key={i} className={x?.state === 'fuerte' ? 'strong' : undefined} title={why(x)}>{move(x)}</td>)}
        <td>{l.usual == null ? '—' : '±' + num(l.usual) + unit(l)}</td></tr>;
    })}</tbody>
  </table>;
}

/** La lectura macro básica: una frase, lo que la apoya, lo que la contradice y qué la define. No calcula nada: muestra lo que manda la API. */
export function MarketReading({ reading: r, error, onRetry }: { reading: MarketReadingData | null; error?: string; onRetry?: () => void }) {
  if (!r) return <section className="mr" aria-label="Lectura del mercado" aria-busy={!error}>
    {error ? <div className="mr-error" role="alert"><Status tone="error">{error}</Status>{onRetry && <Button variant="neutral" compact onClick={onRetry}>Reintentar</Button>}</div>
      : <div className="skeleton mr-wait" role="status" aria-label="Leyendo el mercado"/>}
  </section>;
  const from = r.leadingSessions === 1 ? r.last : r.week, lead = from?.explanations.find(e => e.id === r.leading), others = from?.explanations.filter(e => e.id !== r.leading) ?? [];
  const gone = r.week?.legs.filter(l => l.state === 'viejo' || l.state === 'sin_dato').map(l => l.name) ?? [], d = r.decider;
  return <section className="mr" aria-label="Lectura del mercado">
    <h2>{r.headline}</h2>
    {r.detail && <p>{r.detail}</p>}
    {r.quality === 'con_reservas' && <Status tone="warning">Bolsa cerrada · cierre del {day(r.session)}</Status>}
    {gone.length > 0 && <Status tone="warning">Sin contar: {gone.join(', ')}</Status>}
    {r.datesMissing && <Status tone="warning">{r.datesMissing}</Status>}
    {r.event && <h3>{r.event.name} · {day(r.event.date)}{r.event.time && `, ${r.event.time} de Nueva York`}{r.event.beforeExit === false && ' · después de tu salida'}</h3>}
    {r.week && r.last && <details><summary>{lead ? 'Qué la apoya, qué la contradice y qué mirar' : 'Qué mirar'}</summary>
    {lead && <><Facts title="A favor" facts={[{ text: lead.why, origin: 'medida' }, ...lead.for]} mark="+"/><Facts title="En contra" facts={lead.against} mark="−"/></>}
    {d && <div className="mr-block"><h4>Qué cambiaría la lectura</h4><p>{d.text}</p>
      {d.symbol && <p className="mr-levels"><b>{d.symbol} {num(d.last)}</b><span>Abajo {num(d.below)}</span><span>Arriba {num(d.above)}</span>{d.level && <HelpTip term="Niveles">{d.level}</HelpTip>}</p>}</div>}
    {r.event && <div className="mr-block"><h4>Cuando salga {r.event.name}</h4><p>{r.event.tests} Fecha: {r.event.source}.</p></div>}
    {r.chain.length > 0 && <div className="mr-block"><h4>Qué mirar en la cadena</h4><dl>{r.chain.map(c => <React.Fragment key={c.topic}><dt>{c.topic}</dt><dd>{c.text}</dd></React.Fragment>)}</dl></div>}
    <p>Velas diarias de dxFeed, del {day(r.week.from)} al {day(r.week.to)}; leídas a las {clock(r.dataAt)} ARG.</p>
    <details><summary>Otras explicaciones y medidas</summary>
      <ul className="mr-others">{others.map(e => <li key={e.id}><b>{e.title}</b><span>{STATUS[e.status]}</span><p>{e.why}</p>
        {e.status === 'en_duda' || e.status === 'se_sostiene' ? <><Facts title="A favor" facts={e.for} mark="+"/><Facts title="En contra" facts={e.against} mark="−"/></> : null}</li>)}</ul>
      {lead?.sameOrigin.map(t => <p key={t}>{t}</p>)}
      <Measures r={r}/>
      <ul className="mr-notes">{r.assumptions.map(t => <li key={t}>{t}</li>)}</ul>
    </details></details>}
  </section>;
}
