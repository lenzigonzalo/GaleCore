import { useEffect, useState } from 'react';
import { ArgentinaBoard, fetchArgentinaBoard } from '../../api/argentina';
import { exploreApi } from '../../api/explore';
import type { AskChat } from '../../api/hilo';
import type { MarketReadingData } from '../../api/marketReading';
import { fmtChangePct } from '../../utils/formatters';
import { Button } from '../common/Button';
import { Status } from '../common/Status';
import { LecturaFallida } from './LecturaFallida';
import type { Tab } from '../layout/TabNav';
import type { ChatRef } from '../lab/chatRefs';

type Evidence = { text: string; date: string | null; source: string | null };

function argentinaEvidence({ blocks }: ArgentinaBoard): Evidence[] {
  const mep = blocks.dolares?.ok ? blocks.dolares.data?.find(d => d.casa === 'bolsa') : undefined;
  const risk = blocks.riesgoPais?.data;
  const inflation = blocks.inflacion?.data?.mensual;
  const evidence: Evidence[] = [];
  if (mep?.varDiariaPct != null) evidence.push({ text: 'MEP ' + fmtChangePct(mep.varDiariaPct), date: mep.fechaActualizacion, source: blocks.dolares?.source ?? null });
  if (blocks.riesgoPais?.ok && risk?.ok && risk.last != null)
    evidence.push({ text: `Riesgo país ${risk.last.toLocaleString('es-AR')} pb`, date: risk.date, source: risk.source });
  if (blocks.inflacion?.ok && inflation?.ok && inflation.last != null)
    evidence.push({ text: 'Inflación mensual ' + fmtChangePct(inflation.last), date: inflation.date, source: inflation.source });
  return evidence;
}

const dateOf = (date: string | null) => date?.slice(0, 10);

export function ResearchDiario({ onNavigate, onAskChat, portfolio }: {
  onNavigate: (tab: Tab) => void; onAskChat: AskChat; portfolio?: ChatRef;
}) {
  const [world, setWorld] = useState<MarketReadingData | null>(null);
  const [argentina, setArgentina] = useState<ArgentinaBoard | null>(null);
  const [worldFailed, setWorldFailed] = useState(false);
  const [argentinaFailed, setArgentinaFailed] = useState(false);
  const [worldTick, setWorldTick] = useState(0);
  const [argentinaTick, setArgentinaTick] = useState(0);

  useEffect(() => {
    let active = true;
    setWorldFailed(false);
    exploreApi.reading().then(data => { if (active) setWorld(data); }, () => { if (active) setWorldFailed(true); });
    return () => { active = false; };
  }, [worldTick]);
  useEffect(() => {
    const controller = new AbortController();
    setArgentinaFailed(false);
    fetchArgentinaBoard(controller.signal).then(data => {
      if (!controller.signal.aborted) setArgentina(data);
    }, () => { if (!controller.signal.aborted) setArgentinaFailed(true); });
    return () => controller.abort();
  }, [argentinaTick]);

  const local = argentina ? argentinaEvidence(argentina) : [];
  const window = world?.leadingSessions === 1 ? world.last : world?.week;
  const evidence = window?.explanations.find(e => e.id === world?.leading);
  const objection = evidence?.against[0]?.text;
  const gap = world?.missing[0];
  const refs: ChatRef[] = [{ id: 'research:diario', kind: 'dato', label: 'Research diario', at: world?.dataAt ?? argentina?.asOf,
    summary: [
      world ? `Mundo (${world.session ?? 'sin rueda confirmada'}): ${world.headline}` : 'Sin lectura de Mundo',
      objection && `Objeción: ${objection}`,
      gap && `Falta: ${gap}`,
      world?.event && `Fecha a vigilar: ${world.event.name}, ${world.event.date}`,
      local.length ? local.map(item => [item.text, dateOf(item.date), item.source].filter(Boolean).join(' · ')).join('\n') : 'Sin lecturas de Argentina',
    ].filter(Boolean).join('\n'),
    tools: ['galecore get trade.reading', 'galecore get argentina.board'] }];
  if (portfolio) refs.push(portfolio);

  return <section className="rs-card hoy-block" aria-label="Research diario">
    <header className="hoy-cartera-head">
      <h2>Research diario</h2>
      <Button compact onClick={() => onAskChat(null,
        'Prepará el Research diario para Inicio. Contrastá la lectura fechada con las fuentes GaleCore de Mundo y Argentina y con mi cartera. Resumí hasta tres cambios que afecten posiciones reales. Por cada uno, indicá la posición, el dato y la fuente, qué lo contradice y qué fecha o condición vigilar. Si faltan datos o no hay algo para decidir, decilo. Evitá proponer órdenes.', refs)}>
        Abrir en el Lab
      </Button>
    </header>
    <div className="hoy-research-region">
      <button className="hoy-more" onClick={() => onNavigate('macro')}>Mundo</button>
      {worldFailed && <LecturaFallida text="No se pudo actualizar Mundo" onRetry={() => setWorldTick(t => t + 1)} stale={!!world}/>}
      {world ? <>
        <p>{world.headline}</p>
        <p className="hoy-sub">{[world.session, world.quality !== 'completa' && 'Lectura ' + world.quality.replaceAll('_', ' ')].filter(Boolean).join(' · ')}</p>
        {objection && <p>Objeción · {objection}</p>}
        {world.event && <p>Próxima prueba · {world.event.name} · {world.event.date}</p>}
        {gap && <p className="hoy-missing"><Status tone="warning">{gap}</Status></p>}
      </> : !worldFailed && <p>Leyendo Mundo…</p>}
    </div>
    <div className="hoy-research-region">
      <button className="hoy-more" onClick={() => onNavigate('macro-ar')}>Argentina</button>
      {argentinaFailed && <LecturaFallida text="No se pudo actualizar Argentina" onRetry={() => setArgentinaTick(t => t + 1)} stale={!!argentina}/>}
      {local.length > 0 ? <ul className="hoy-rows">{local.map(item => <li key={item.text}>
        <span>{item.text}</span><span>{[dateOf(item.date), item.source].filter(Boolean).join(' · ')}</span>
      </li>)}</ul> : argentina ? <p>Sin datos para el resumen.</p> : !argentinaFailed && <p>Leyendo Argentina…</p>}
    </div>
  </section>;
}
