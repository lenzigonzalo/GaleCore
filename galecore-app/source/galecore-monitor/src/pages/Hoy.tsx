import React, { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { fmtAmount, fmtChangePct } from '../utils/formatters';
import { NetLiqChart } from '../components/account/NetLiqChart';
import { fetchSpace, SpaceItem } from '../api/space';
import { decideFicha } from '../api/lab';
import { useVigilando, Vigil } from '../api/vigilando';
import { Button } from '../components/common/Button';
import { Status } from '../components/common/Status';
import { uncheckedSince } from '../utils/marketSession';
import { agoText } from '../components/shadow/ficha';
import { HoyAgenda, HoyTrade } from '../components/hoy/HoyBloques';
import { ResearchDiario } from '../components/hoy/ResearchDiario';
import { LecturaFallida } from '../components/hoy/LecturaFallida';
import { Cartera, EvolucionCartera, FichaPendiente, MesNeto, borradorDeFicha, estadoVigilancia, fetchCartera, fetchEvolucion, fichasPendientes, hayAgentes, resumenVigilando, tituloDeEleccion } from '../api/hoy';
import type { Tab } from '../components/layout/TabNav';
import { CarteraDetalle } from '../components/cartera/CarteraDetalle';
import { ChatRef, useOfferRefs, visto } from '../components/lab/chatRefs';
import './Resumen.css';
import './Hoy.css';

/** Pantalla «Hoy» (WS-0107): reemplaza al Inicio. Spec: WS-0107-pruebas/spec-hoy.md. */

/** La serie diaria de la cartera unificada con el mismo gráfico que la cartera por dentro (verde si sube, rojo si baja). */
function Evolucion({ e, dicho }: { e: EvolucionCartera; /** Brokers que la tarjeta ya nombró como caídos. */ dicho: string[] }) {
  const p = e.puntos, m = e.mes;
  return <>{e.avisos.filter(a => !dicho.some(b => a.startsWith(b))).map(a => <p key={a} className="hoy-missing"><Status tone="warning">{a}</Status></p>)}
    {p.length < 2 ? <p className="hoy-evo-empty">Todavía no hay dos días para dibujar.</p>
      // El color es el de la ganancia sin depósitos: una curva que sube por un depósito no es una ganancia.
      : <NetLiqChart points={p.map(x => ({ time: x.date, value: x.totalUsd }))} up={m?.gainUsd == null ? null : m.gainUsd >= 0} label="Valor de la cartera en el mes"/>}
    {m && <RendimientoMes m={m}/>}</>;
}

/** El rendimiento del mes sin depósitos ni retiros; sin número, el motivo. */
function RendimientoMes({ m }: { m: MesNeto }) {
  if (m.twrPct == null) return <p className="hoy-missing"><Status tone="info">Sin rendimiento del mes: {m.reasons[0] ?? 'falta el valor al inicio'}</Status></p>;
  return <><p className="hoy-evo-ret">Mes, sin depósitos ni retiros: {fmtChangePct(m.twrPct)}{m.spyPct != null ? ` · SPY ${fmtChangePct(m.spyPct)}` : ''}</p>
    {m.status !== 'ok' && m.reasons.length > 0 && <p className="hoy-missing"><Status tone="warning">Con reservas: {m.reasons.join(' ')}</Status></p>}</>;
}

function FichaCard({ p, onDone, onAskChat }: { p: FichaPendiente; onDone: (title: string) => void; onAskChat: (project: string | null, text: string) => void }) {
  const f = p.ficha;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);   // «Sabe» y «No mide» van en una línea; un clic los despliega
  const decide = async (choice: string) => {
    const title = tituloDeEleccion(f, choice);
    setBusy(true); setError('');
    try { await decideFicha(f.id, choice, title); onDone(title); }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo anotar la decisión.'); setBusy(false); }
  };
  const alts = f.alternativas ?? [];
  return <article className="rs-card hoy-ficha" aria-label={`Ficha de ${p.agent}`}>
    <header><strong>{p.agent.charAt(0).toUpperCase() + p.agent.slice(1)}</strong>{f.actualizada && <span> · {agoText(f.actualizada)}</span>}</header>
    <h3 className="hoy-decision">{f.decision}</h3>
    {!!f.sabe?.length && <p className={'hoy-line' + (open ? ' open' : '')} onClick={() => setOpen(o => !o)}><b>Sabe:</b> {f.sabe.join(' · ')}</p>}
    {!!f.no_mide?.length && <p className={'hoy-line' + (open ? ' open' : '')} onClick={() => setOpen(o => !o)}><b>No mide:</b> {f.no_mide.join(' · ')}</p>}
    {alts.map((a, i) => <div className="hoy-alt" key={i}>
      <span><b>{a.titulo}</b>{a.cambia ? ` — ${a.cambia}` : ''}</span>
      <button className="btn" disabled={busy} onClick={() => decide(String(i + 1))}>Elegir</button>
    </div>)}
    <div className="hoy-actions">
      <button className="btn" disabled={busy} onClick={() => decide('no_tocar')}>No tocar</button>
      <button className="btn" disabled={busy} onClick={() => decide('no_por_ahora')}>No por ahora</button>
      <button className="btn" disabled={busy} onClick={() => onAskChat(p.project, borradorDeFicha(p))}>Preguntar en el chat</button>
    </div>
    {error && <p className="rs-alert urgent" role="alert">{error}</p>}
  </article>;
}

/** Lo que se cuenta en «Vigilando», abierto: lo activo arriba; lo pausado, cumplido o vencido aparte. */
/** De qué es cada vigilancia (owner 08/12: «no se entiende a qué está vinculada»): su estrategia y su proyecto. */
function grupoDe(v: Vigil): { key: string; title: string; project: string | null } {
  const strategy = v.rule?.strategy_name || v.rule?.strategy || v.agent?.purpose?.name || null;
  const project = v.rule?.project || v.agent?.project || null;
  return strategy ? { key: 's:' + strategy, title: strategy, project } : { key: 'sueltos', title: 'Avisos sueltos', project: null };
}
const proyectoLegible = (id: string) => id.replace(/[-_]+/g, ' ').replace(/^./, c => c.toUpperCase());
/** Qué hace dentro de su estrategia: la entrada, la invalidación o el agente. */
const papelDe = (v: Vigil) => v.kind === 'agent' ? 'Agente' : v.rule?.role === 'entry' ? 'Entrada' : v.rule?.role === 'invalidation' ? 'Invalidación' : 'Aviso';

/** Qué falló al leer lo que se vigila, con su reintento. */
function VigilandoFalla({ vig }: { vig: ReturnType<typeof useVigilando> }) {
  if (!vig.error) return null;
  return vig.error === 'corridas' ? <LecturaFallida text="No se pudieron leer las pasadas de los agentes" onRetry={vig.reload} stale/>
    : <LecturaFallida text={vig.items.length ? 'No se pudo actualizar lo que se vigila: es la lectura anterior' : 'No se pudo leer lo que se vigila'} onRetry={vig.reload} stale={vig.items.length > 0}/>;
}

function VigilandoLista({ vig, onBack, onAgentes }: { vig: ReturnType<typeof useVigilando>; onBack: () => void; onAgentes: () => void }) {
  const items = vig.items;
  const row = (v: Vigil, n = 1) => {
    const e = estadoVigilancia(v);
    const meta = [v.kind === 'agent' ? v.cadence : `cada ${v.cadence}`, v.lastAt && `última pasada ${agoText(v.lastAt)}`].filter(Boolean).join(' · ');
    return <li key={v.id} className="hoy-vig-row">
      <span className="hoy-vig-role">{papelDe(v)}</span>
      <span className="hoy-vig-what">{v.kind === 'agent' ? v.name : v.what}{n > 1 && <span className="hoy-vig-n"> ×{n}</span>}</span>
      <span className="hoy-vig-meta">{meta}</span>
      <Status tone={e.tone}>{e.text}</Status>
    </li>;
  };
  // Agrupa por estrategia; dentro, las terminadas iguales en una fila con «×N».
  const seccion = (list: Vigil[], label: string) => {
    const groups: { key: string; title: string; project: string | null; symbols: Set<string>; rows: { v: Vigil; n: number }[] }[] = [];
    for (const v of list) {
      const g = grupoDe(v);
      let group = groups.find(x => x.key === g.key);
      if (!group) { group = { ...g, symbols: new Set(), rows: [] }; groups.push(group); }
      v.symbols.forEach(sym => group!.symbols.add(sym));
      const same = group.rows.find(r => r.v.status !== 'active' && r.v.what === v.what && r.v.status === v.status && r.v.kind === v.kind);
      if (same) same.n++; else group.rows.push({ v, n: 1 });
    }
    groups.sort((a, b) => (a.key === 'sueltos' ? 1 : 0) - (b.key === 'sueltos' ? 1 : 0));
    return <section className="rs-card hoy-vig-card" aria-label={label}>
      <h2>{label} <span className="hoy-vig-count">{list.length}</span></h2>
      {groups.map(g => <div key={g.key} className="hoy-vig-group">
        <h3>{g.title}<span>{[g.symbols.size ? Array.from(g.symbols).join(', ') : '', g.project ? `proyecto ${proyectoLegible(g.project)}` : ''].filter(Boolean).join(' · ')}</span></h3>
        <ul className="hoy-vig-list">{g.rows.map(r => row(r.v, r.n))}</ul>
      </div>)}
    </section>;
  };
  const activas = items.filter(v => v.status === 'active'), otras = items.filter(v => v.status !== 'active');
  return <div className="rs hoy">
    <button className="btn hoy-back" onClick={onBack}><ChevronLeft size={16}/> Hoy</button>
    <h1 className="hoy-title">Vigilando</h1>
    <VigilandoFalla vig={vig}/>
    {activas.length ? seccion(activas, 'Activas') : vig.error === 'lectura' ? null : <p>{vig.loaded ? 'Nada activo ahora.' : 'Leyendo…'}</p>}
    {otras.length > 0 && seccion(otras, 'En pausa o terminadas')}
    <Button className="hoy-vig-go" onClick={onAgentes}>Gestionar agentes</Button>
  </div>;
}

/** La cartera unificada como referencia del chat: sólo los números que da la API. */
function refCartera(c: Cartera | null): ChatRef {
  return { id: 'cartera:todas', kind: 'cartera', label: 'Tu cartera', at: visto(),
    summary: c ? [c.totalUsd != null ? `total ${fmtAmount(c.totalUsd)}` : 'sin total',
      c.cashUsd != null ? `efectivo ${fmtAmount(c.cashUsd)}${c.cashPct != null ? ` (${Math.round(c.cashPct)} %)` : ''}` : '',
      c.sinDatos.length ? `sin datos de ${c.sinDatos.join(', ')}` : '', c.mepDudoso ? 'MEP dudoso' : ''].filter(Boolean).join(' · ')
      : 'Sin datos de cartera en Inicio al preparar el borrador.',
    tools: ['galecore get account.portfolio', 'galecore get account.portfolio_history', 'galecore get account.portfolio_changes'] };
}

export function Hoy({ onNavigate, onAskChat, onSymbol, onTrade, onBrokers }: { /** Configuración → Brokers, para reconectar el que falta. */ onBrokers?: () => void; onNavigate: (tab: Tab) => void; onAskChat: (project: string | null, text: string) => void; onSymbol?: (symbol: string) => Promise<void>; onTrade?: () => void }) {
  const [detail, setDetail] = useState(false);
  const [vigilando, setVigilando] = useState(false);
  const [pieces, setPieces] = useState<SpaceItem[] | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [cartera, setCartera] = useState<Cartera | null>(null);
  const [carteraError, setCarteraError] = useState(false), [carteraTick, setCarteraTick] = useState(0);
  const vig = useVigilando(null, true);
  const [evolucion, setEvolucion] = useState<EvolucionCartera | null>(null);
  const [evolucionError, setEvolucionError] = useState(false), [evolucionTick, setEvolucionTick] = useState(0);
  const [piecesError, setPiecesError] = useState(false);

  // Si falla, queda lo último leído: nunca una lista vacía que parezca «no hay nada».
  const loadFichas = useCallback(() => {
    setPiecesError(false);
    fetchSpace('agent').then(r => setPieces(r.items)).catch(() => setPiecesError(true));
  }, []);
  useEffect(() => { loadFichas(); }, [loadFichas]);
  useEffect(() => {
    let active = true;
    setCarteraError(false);
    fetchCartera().then(c => { if (active) setCartera(c); }).catch(() => { if (active) setCarteraError(true); });
    return () => { active = false; };
  }, [carteraTick]);
  useEffect(() => {
    let active = true;
    setEvolucionError(false);
    fetchEvolucion().then(p => { if (active) setEvolucion(p); }).catch(() => { if (active) setEvolucionError(true); });
    return () => { active = false; };
  }, [evolucionTick]);

  // Contexto del chat (WS-0129): la cartera tal como se ve, para sumarla con el «+» del chat.
  useOfferRefs('inicio:cartera', cartera ? [refCartera(cartera)] : []);

  if (detail) return <div className="rs">
    <button className="btn hoy-back" onClick={() => setDetail(false)}><ChevronLeft size={16}/> Hoy</button>
    <CarteraDetalle onNavigate={onNavigate} onSymbol={onSymbol}/>
  </div>;

  if (vigilando) return <VigilandoLista vig={vig} onBack={() => setVigilando(false)} onAgentes={() => onNavigate('agentes')}/>;

  const pending = pieces ? fichasPendientes(pieces) : [];
  const watching = resumenVigilando(vig.items);
  // Una decisión pendiente sube arriba, a todo el ancho (guía §2.1: lo urgente primero aunque su región sea secundaria).
  // Sin decisiones va como una tarjeta más (título adentro), alineada con la cartera; con decisiones, arriba con sus fichas.
  const piecesFail = piecesError && <LecturaFallida text={pieces ? 'No se pudieron actualizar las decisiones pendientes' : 'No se pudieron leer las decisiones pendientes'} onRetry={loadFichas} stale={!!pieces}/>;
  const decisiones = pending.length
    ? <section className="hoy-decide" aria-label="Te pide decisión">
        <h2>Te pide decisión ({pending.length})</h2>
        {piecesFail}
        {notes.map((n, i) => <p className="hoy-note" key={i} role="status">Anotado: {n}</p>)}
        {pending.map(p => <FichaCard key={p.agent + '/' + p.ficha.id} p={p} onAskChat={onAskChat}
          onDone={title => { setNotes(n => [...n, title]); loadFichas(); }}/>)}
      </section>
    : <section className="rs-card hoy-block hoy-decide" aria-label="Te pide decisión">
        <h2>Te pide decisión</h2>
        {notes.map((n, i) => <p className="hoy-note" key={i} role="status">Anotado: {n}</p>)}
        {piecesFail || <p>{!pieces ? 'Leyendo…' : hayAgentes(pieces) ? 'Nada para decidir' : 'Activá Cartera u otro agente, o creá uno desde el chat'}</p>}
      </section>;
  return <div className="rs hoy">
    <h1 className="hoy-title">Hoy</h1>
    {pending.length > 0 && decisiones}
    <div className="hoy-grid">
      <div className="hoy-main">
        <section className="rs-card hoy-block hoy-cartera" aria-label="Tu cartera">
          <header className="hoy-cartera-head"><h2>Tu cartera</h2><button className="hoy-more" onClick={() => setDetail(true)}>Ver detalle <ChevronRight size={15}/></button></header>
          {cartera && cartera.totalUsd != null
            ? <div className="hoy-total"><strong>{fmtAmount(cartera.totalUsd)}</strong>
                {cartera.cashUsd != null && <span>Efectivo {fmtAmount(cartera.cashUsd)}{cartera.cashPct != null ? ` (${Math.round(cartera.cashPct)} %)` : ''}</span>}</div>
            : !carteraError && <p>{!cartera ? 'Leyendo la cartera…' : cartera.sinDatos.length ? '' : 'Sin datos de la cartera'}</p>}
          {carteraError ? <LecturaFallida text={cartera?.totalUsd != null ? 'No se pudo actualizar la cartera' : 'No se pudo leer la cartera'} onRetry={() => setCarteraTick(t => t + 1)} stale={cartera?.totalUsd != null}/>
            : cartera && cartera.totalUsd == null && cartera.sinDatos.length > 0 ? <LecturaFallida text="No se pudo leer la cartera" onRetry={() => setCarteraTick(t => t + 1)}/> : null}
          {cartera?.mepDudoso && <p className="hoy-missing"><Status tone="warning">{['MEP dudoso: el total puede no ser correcto.', cartera.mepDudoso.motivo,
            cartera.mepDudoso.totalSano != null ? `Con el último MEP sano: ${fmtAmount(cartera.mepDudoso.totalSano)}` : ''].filter(Boolean).join(' ')}</Status></p>}
          {cartera?.viejos?.length ? <p className="hoy-missing"><Status tone="warning">Incluye un cierre viejo: {cartera.viejos.join(', ')}</Status></p> : null}
          {cartera?.sinDatos.length ? <p className="hoy-missing"><Status tone="warning">{cartera.totalUsd != null ? 'Total parcial: sin' : 'Sin'} datos de {cartera.sinDatos.join(', ')}</Status>
            {onBrokers && <Button compact className="hoy-brokers" onClick={onBrokers}>Revisar en Brokers</Button>}</p> : null}
          {evolucionError && <LecturaFallida text="No se pudo leer la evolución" onRetry={() => setEvolucionTick(t => t + 1)} stale={!!evolucion}/>}
          {evolucion && <Evolucion e={evolucion} dicho={cartera?.sinDatos ?? []}/>}
        </section>
        <ResearchDiario onNavigate={onNavigate} onAskChat={onAskChat} portfolio={refCartera(cartera)}/>
      </div>
      <div className="hoy-side">
        {onTrade && <HoyTrade onOpen={onTrade}/>}
        {!pending.length && decisiones}
        <section className="rs-card hoy-block" aria-label="Vigilando">
          <button className="hoy-link" onClick={() => setVigilando(true)}>
            <h2>Vigilando</h2>
            {(vig.items.length > 0 || vig.error !== 'lectura') && <p>{vig.loaded === false ? 'Leyendo…' : watching.reglas + watching.agentes > 0
              ? [watching.reglas ? `${watching.reglas} ${watching.reglas === 1 ? 'regla activa' : 'reglas activas'}` : '',
                 watching.agentes ? `${watching.agentes} ${watching.agentes === 1 ? 'agente activo' : 'agentes activos'}` : ''].filter(Boolean).join(' · ')
              : 'Nada activo ahora'}</p>}
            {watching.sinRevisar && <p className="hoy-sub"><Status tone="warning">{watching.sinRevisar.n === 1 ? '1 regla' : `${watching.sinRevisar.n} reglas`}: {uncheckedSince(watching.sinRevisar.desde).toLowerCase()}</Status></p>}
            {watching.fallaron > 0 && <p className="hoy-sub"><Status tone="error">{watching.fallaron === 1 ? 'Una falló' : `${watching.fallaron} fallaron`} en la última pasada</Status></p>}
            {watching.ultimo?.ok && !watching.sinRevisar && <p className="hoy-sub"><Status tone={watching.ultimo.vieja ? 'off' : 'ok'}>Última pasada {agoText(watching.ultimo.at)}</Status></p>}
            {watching.inactivas > 0 && <p className="hoy-sub">{watching.inactivas} en pausa o terminadas</p>}
          </button>
          <VigilandoFalla vig={vig}/>
        </section>
        <HoyAgenda/>
      </div>
    </div>
  </div>;
}
