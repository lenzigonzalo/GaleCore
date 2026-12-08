import React, { useCallback, useEffect, useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { calcChange, fmtAmount, fmtChangePct, fmtQuote } from '../utils/formatters';
import { useMarketStore } from '../store/useMarketStore';
import { FigureStrip } from '../components/common/FigureStrip';
import { fetchMarketDataBatch } from '../api/marketdata';
import { applyMarketData } from '../components/ticker/TickerGrid';
import { fetchSpace, SpaceItem } from '../api/space';
import { decideFicha } from '../api/lab';
import { useVigilando, Vigil } from '../api/vigilando';
import { Button } from '../components/common/Button';
import { DataTable } from '../components/common/DataTable';
import { Status } from '../components/common/Status';
import { agoText } from '../components/shadow/ficha';
import { Cartera, FichaPendiente, PuntoCartera, borradorDeFicha, estadoVigilancia, fetchCartera, fetchEvolucion, fichasPendientes, hayAgentes, resumenVigilando, tituloDeEleccion } from '../api/hoy';
import type { Tab } from '../components/layout/TabNav';
import { Resumen } from './Resumen';
import './Resumen.css';
import './Hoy.css';

/** Pantalla «Hoy» (WS-0107): reemplaza al Inicio. Spec: WS-0107-pruebas/spec-hoy.md. */

/** Lo que se mira del mercado en Inicio: llega en vivo por el socket de la plataforma (no se consulta aparte). */
const MERCADO = ['SPY', 'QQQ', 'IWM', 'TLT'];
const diaMes = (iso: string) => { const [, m, d] = iso.slice(0, 10).split('-'); return m && d ? `${d}/${m}` : iso; };

/** Evolución del total por día (fotos de la API), una línea sin ejes: el valor exacto está arriba y en el detalle. */
function Evolucion({ puntos }: { puntos: PuntoCartera[] }) {
  const vals = puntos.map(p => p.totalUsd), min = Math.min(...vals), span = Math.max(...vals) - min || 1;
  const line = puntos.map((p, i) => `${(i / (puntos.length - 1)) * 100},${34 - ((p.totalUsd - min) / span) * 32}`).join(' ');
  const first = puntos[0], last = puntos[puntos.length - 1];
  return <figure className="hoy-evo" aria-label={`Evolución desde el ${diaMes(first.date)}: de ${fmtAmount(first.totalUsd)} a ${fmtAmount(last.totalUsd)}`}>
    <svg viewBox="0 0 100 36" preserveAspectRatio="none" aria-hidden="true"><polyline points={line}/></svg>
    <figcaption>Desde el {diaMes(first.date)}</figcaption>
  </figure>;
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
function VigilandoLista({ items, onBack, onAgentes }: { items: Vigil[]; onBack: () => void; onAgentes: () => void }) {
  const activas = items.filter(v => v.status === 'active'), otras = items.filter(v => v.status !== 'active');
  const columns = [
    { key: 'name', header: 'Qué mira', render: (v: Vigil) => <><strong className="hoy-vig-name">{v.name}</strong>{v.what && v.what !== v.name && <span className="hoy-vig-what">{v.what}</span>}</> },
    { key: 'kind', header: 'Tipo', render: (v: Vigil) => v.kind === 'agent' ? 'Agente' : 'Regla' },
    { key: 'cadence', header: 'Cada', render: (v: Vigil) => v.cadence || '—' },
    { key: 'last', header: 'Última pasada', render: (v: Vigil) => v.lastAt ? agoText(v.lastAt) : '—' },
    { key: 'status', header: 'Estado', render: (v: Vigil) => { const e = estadoVigilancia(v); return <Status tone={e.tone}>{e.text}</Status>; } },
  ];
  return <div className="rs hoy">
    <button className="btn hoy-back" onClick={onBack}><ChevronLeft size={16}/> Hoy</button>
    <h1 className="hoy-title">Vigilando</h1>
    {activas.length ? <DataTable label="Vigilancias activas" columns={columns} rows={activas} rowKey={v => v.id}/> : <p>Nada activo ahora.</p>}
    {otras.length > 0 && <><h2 className="hoy-vig-sub">En pausa o terminadas</h2><DataTable compact label="Vigilancias en pausa o terminadas" columns={columns} rows={otras} rowKey={v => v.id}/></>}
    <Button className="hoy-vig-go" onClick={onAgentes}>Gestionar agentes</Button>
  </div>;
}

export function Hoy({ onNavigate, onAskChat }: { onNavigate: (tab: Tab) => void; onAskChat: (project: string | null, text: string) => void }) {
  const [detail, setDetail] = useState(false);
  const [vigilando, setVigilando] = useState(false);
  const [pieces, setPieces] = useState<SpaceItem[] | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [cartera, setCartera] = useState<Cartera | null>(null);
  const [carteraError, setCarteraError] = useState(false);
  const vig = useVigilando(null, true);
  const tickers = useMarketStore(s => s.tickers);
  const [evolucion, setEvolucion] = useState<PuntoCartera[] | null>(null);

  const loadFichas = useCallback(() => {
    fetchSpace('agent').then(r => setPieces(r.items)).catch(() => setPieces([]));
  }, []);
  useEffect(() => { loadFichas(); }, [loadFichas]);
  useEffect(() => {
    let active = true;
    fetchCartera().then(c => { if (active) setCartera(c); }).catch(() => { if (active) setCarteraError(true); });
    fetchEvolucion().then(p => { if (active) setEvolucion(p); }).catch(() => { if (active) setEvolucion([]); });
    // Cierre previo y último una vez al abrir (como el watchlist); después actualiza el socket, sin consultas periódicas.
    fetchMarketDataBatch(MERCADO).then(r => { if (active) r.forEach(applyMarketData); }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  if (detail) return <div className="rs">
    <button className="btn hoy-back" onClick={() => setDetail(false)}><ChevronLeft size={16}/> Hoy</button>
    <Resumen onNavigate={onNavigate}/>
  </div>;

  if (vigilando) return <VigilandoLista items={vig.items} onBack={() => setVigilando(false)} onAgentes={() => onNavigate('agentes')}/>;

  const pending = pieces ? fichasPendientes(pieces) : [];
  const watching = resumenVigilando(vig.items);
  // Una decisión pendiente sube arriba, a todo el ancho (guía §2.1: lo urgente primero aunque su región sea secundaria).
  const decisiones = <section className="hoy-decide" aria-label="Te pide decisión">
    <h2>Te pide decisión{pending.length ? ` (${pending.length})` : ''}</h2>
    {notes.map((n, i) => <p className="hoy-note" key={i} role="status">Anotado: {n}</p>)}
    {pieces && pending.map(p => <FichaCard key={p.agent + '/' + p.ficha.id} p={p} onAskChat={onAskChat}
      onDone={title => { setNotes(n => [...n, title]); loadFichas(); }}/>)}
    {!pending.length && <div className="rs-card hoy-block"><p>{!pieces ? 'Leyendo…' : hayAgentes(pieces) ? 'Nada para decidir' : 'Activá Cartera u otro agente, o creá uno desde el chat'}</p></div>}
  </section>;
  return <div className="rs hoy">
    <h1 className="hoy-title">Hoy</h1>
    {pending.length > 0 && decisiones}
    <div className="hoy-grid">
      <div className="hoy-main">
        <section className="rs-card hoy-block" aria-label="Tu cartera">
          <button className="hoy-link" onClick={() => setDetail(true)}>
            <h2>Tu cartera</h2>
            {cartera && cartera.totalUsd != null
              ? <FigureStrip label="Cartera" figures={[{ label: 'Total', value: fmtAmount(cartera.totalUsd), main: true },
                  { label: 'Efectivo', value: cartera.cashPct != null ? `${Math.round(cartera.cashPct)} %` : undefined, missing: 'Sin dato de efectivo' }]}/>
              : <p>{carteraError ? 'No se pudo leer la cartera' : cartera ? 'Sin datos de la cartera' : 'Leyendo la cartera…'}</p>}
          </button>
          {cartera?.sinDatos.length ? <p className="hoy-missing"><Status tone="warning">Sin datos de {cartera.sinDatos.join(', ')}</Status></p> : null}
          {evolucion && evolucion.length >= 2 && <Evolucion puntos={evolucion}/>}
        </section>
        <section className="rs-card hoy-block" aria-label="Mercado">
          <h2>Mercado</h2>
          <FigureStrip label="Índices" figures={MERCADO.map(sym => {
            const t = tickers[sym], c = t && t.price > 0 && t.prevClose ? calcChange(t.price, t.prevClose) : null;
            return { label: sym, value: t && t.price > 0 ? fmtQuote(t.price) : undefined, delta: c ? fmtChangePct(c.pct) : undefined, missing: 'Sin cotización todavía' };
          })}/>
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
