import React, { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { fmtAmount } from '../utils/formatters';
import { NetLiqChart } from '../components/account/NetLiqChart';
import { fetchSpace, SpaceItem } from '../api/space';
import { decideFicha } from '../api/lab';
import { useVigilando, Vigil } from '../api/vigilando';
import { Button } from '../components/common/Button';
import { Status } from '../components/common/Status';
import { agoText } from '../components/shadow/ficha';
import { Cartera, FichaPendiente, PuntoCartera, borradorDeFicha, estadoVigilancia, fetchCartera, fetchEvolucion, fichasPendientes, hayAgentes, resumenVigilando, tituloDeEleccion } from '../api/hoy';
import type { Tab } from '../components/layout/TabNav';
import { CarteraDetalle } from '../components/cartera/CarteraDetalle';
import { ChatRef, useOfferRefs, visto } from '../components/lab/chatRefs';
import './Resumen.css';
import './Hoy.css';

/** Pantalla «Hoy» (WS-0107): reemplaza al Inicio. Spec: WS-0107-pruebas/spec-hoy.md. */

/** La serie diaria de la cartera unificada con el mismo gráfico que la cartera por dentro (verde si sube, rojo si baja). */
function Evolucion({ puntos }: { puntos: PuntoCartera[] }) {
  // Sólo las fotos completas: un día con un broker caído suma menos y dibujaría una caída que no existió.
  // Un corte de valuación (p. ej. IOL pasó a valuar en USD) no es rendimiento: se dibuja sólo desde el último corte.
  const corte = puntos.map(p => !p.comparable).lastIndexOf(true);
  const desde = corte >= 0 ? puntos[corte] : null;
  const ok = puntos.slice(Math.max(corte, 0)).filter(p => p.complete);
  const aviso = desde && <p className="hoy-evo-empty">Desde el {desde.date.slice(8, 10)}/{desde.date.slice(5, 7)}: {desde.breakNote ?? 'cambió cómo se valúa un broker.'}</p>;
  if (ok.length < 2) return <>{aviso}<p className="hoy-evo-empty">El gráfico aparece con dos días de fotos completas de todos los brokers.</p></>;
  const points = ok.map(p => ({ time: p.date, value: p.totalUsd }));
  return <>{aviso}<NetLiqChart points={points} up={ok[ok.length - 1].totalUsd >= ok[0].totalUsd} label="Valor de la cartera por día"/></>;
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

function VigilandoLista({ items, onBack, onAgentes }: { items: Vigil[]; onBack: () => void; onAgentes: () => void }) {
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
    {activas.length ? seccion(activas, 'Activas') : <p>Nada activo ahora.</p>}
    {otras.length > 0 && seccion(otras, 'En pausa o terminadas')}
    <Button className="hoy-vig-go" onClick={onAgentes}>Gestionar agentes</Button>
  </div>;
}

/** La cartera unificada como referencia del chat: sólo los números que da la API. */
function refCartera(c: Cartera): ChatRef {
  return { id: 'cartera:todas', kind: 'cartera', label: 'Tu cartera', at: visto(),
    summary: [c.totalUsd != null ? `total ${fmtAmount(c.totalUsd)}` : 'sin total',
      c.cashUsd != null ? `efectivo ${fmtAmount(c.cashUsd)}${c.cashPct != null ? ` (${Math.round(c.cashPct)} %)` : ''}` : '',
      c.sinDatos.length ? `sin datos de ${c.sinDatos.join(', ')}` : ''].filter(Boolean).join(' · '),
    tools: ['galecore get account.portfolio', 'galecore get account.portfolio_history', 'galecore get account.portfolio_changes'] };
}

export function Hoy({ onNavigate, onAskChat }: { onNavigate: (tab: Tab) => void; onAskChat: (project: string | null, text: string) => void }) {
  const [detail, setDetail] = useState(false);
  const [vigilando, setVigilando] = useState(false);
  const [pieces, setPieces] = useState<SpaceItem[] | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [cartera, setCartera] = useState<Cartera | null>(null);
  const [carteraError, setCarteraError] = useState(false);
  const vig = useVigilando(null, true);
  const [evolucion, setEvolucion] = useState<PuntoCartera[] | null>(null);

  const loadFichas = useCallback(() => {
    fetchSpace('agent').then(r => setPieces(r.items)).catch(() => setPieces([]));
  }, []);
  useEffect(() => { loadFichas(); }, [loadFichas]);
  useEffect(() => {
    let active = true;
    fetchCartera().then(c => { if (active) setCartera(c); }).catch(() => { if (active) setCarteraError(true); });
    fetchEvolucion().then(p => { if (active) setEvolucion(p); }).catch(() => { if (active) setEvolucion([]); });
    return () => { active = false; };
  }, []);

  // Contexto del chat (WS-0129): la cartera tal como se ve, para sumarla con el «+» del chat.
  useOfferRefs('inicio:cartera', cartera ? [refCartera(cartera)] : []);

  if (detail) return <div className="rs">
    <button className="btn hoy-back" onClick={() => setDetail(false)}><ChevronLeft size={16}/> Hoy</button>
    <CarteraDetalle onNavigate={onNavigate}/>
  </div>;

  if (vigilando) return <VigilandoLista items={vig.items} onBack={() => setVigilando(false)} onAgentes={() => onNavigate('agentes')}/>;

  const pending = pieces ? fichasPendientes(pieces) : [];
  const watching = resumenVigilando(vig.items);
  // Una decisión pendiente sube arriba, a todo el ancho (guía §2.1: lo urgente primero aunque su región sea secundaria).
  // Sin decisiones va como una tarjeta más (título adentro), alineada con la cartera; con decisiones, arriba con sus fichas.
  const decisiones = pending.length
    ? <section className="hoy-decide" aria-label="Te pide decisión">
        <h2>Te pide decisión ({pending.length})</h2>
        {notes.map((n, i) => <p className="hoy-note" key={i} role="status">Anotado: {n}</p>)}
        {pending.map(p => <FichaCard key={p.agent + '/' + p.ficha.id} p={p} onAskChat={onAskChat}
          onDone={title => { setNotes(n => [...n, title]); loadFichas(); }}/>)}
      </section>
    : <section className="rs-card hoy-block hoy-decide" aria-label="Te pide decisión">
        <h2>Te pide decisión</h2>
        {notes.map((n, i) => <p className="hoy-note" key={i} role="status">Anotado: {n}</p>)}
        <p>{!pieces ? 'Leyendo…' : hayAgentes(pieces) ? 'Nada para decidir' : 'Activá Cartera u otro agente, o creá uno desde el chat'}</p>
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
            : <p>{carteraError ? 'No se pudo leer la cartera' : cartera ? 'Sin datos de la cartera' : 'Leyendo la cartera…'}</p>}
          {cartera?.sinDatos.length ? <p className="hoy-missing"><Status tone="warning">Sin datos de {cartera.sinDatos.join(', ')}</Status></p> : null}
          {evolucion && <Evolucion puntos={evolucion}/>}
        </section>
      </div>
      <div className="hoy-side">
        {!pending.length && decisiones}
        <section className="rs-card hoy-block" aria-label="Vigilando">
          <button className="hoy-link" onClick={() => setVigilando(true)}>
            <h2>Vigilando</h2>
            <p>{watching.reglas + watching.agentes > 0
              ? [watching.reglas ? `${watching.reglas} ${watching.reglas === 1 ? 'regla activa' : 'reglas activas'}` : '',
                 watching.agentes ? `${watching.agentes} ${watching.agentes === 1 ? 'agente activo' : 'agentes activos'}` : ''].filter(Boolean).join(' · ')
              : 'Nada activo ahora'}</p>
            {watching.ultimo && <p className="hoy-sub"><Status tone={watching.ultimo.ok ? 'ok' : 'error'}>Última pasada {agoText(watching.ultimo.at)}{watching.ultimo.ok ? '' : ', falló'}</Status></p>}
            {watching.inactivas > 0 && <p className="hoy-sub">{watching.inactivas} en pausa o terminadas</p>}
          </button>
        </section>
      </div>
    </div>
  </div>;
}
