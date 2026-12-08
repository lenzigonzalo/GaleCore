import React, { useCallback, useEffect, useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { fmtCurrency } from '../utils/formatters';
import { fetchSpace, SpaceItem } from '../api/space';
import { decideFicha } from '../api/lab';
import { useVigilando } from '../api/vigilando';
import { agoText } from '../components/shadow/ficha';
import { Cartera, FichaPendiente, borradorDeFicha, fetchCartera, fichasPendientes, hayAgentes, resumenVigilando, tituloDeEleccion } from '../api/hoy';
import type { Tab } from '../components/layout/TabNav';
import { Resumen } from './Resumen';
import './Resumen.css';
import './Hoy.css';

/** Pantalla «Hoy» (WS-0107): reemplaza al Inicio. Spec: WS-0107-pruebas/spec-hoy.md. */

const fecha = () => { const t = new Date().toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' }); return t.charAt(0).toUpperCase() + t.slice(1); };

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

export function Hoy({ onNavigate, onAskChat }: { onNavigate: (tab: Tab) => void; onAskChat: (project: string | null, text: string) => void }) {
  const [detail, setDetail] = useState(false);
  const [pieces, setPieces] = useState<SpaceItem[] | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [cartera, setCartera] = useState<Cartera | null>(null);
  const [carteraError, setCarteraError] = useState(false);
  const vig = useVigilando(null, true);

  const loadFichas = useCallback(() => {
    fetchSpace('agent').then(r => setPieces(r.items)).catch(() => setPieces([]));
  }, []);
  useEffect(() => { loadFichas(); }, [loadFichas]);
  useEffect(() => {
    let active = true;
    fetchCartera().then(c => { if (active) setCartera(c); }).catch(() => { if (active) setCarteraError(true); });
    return () => { active = false; };
  }, []);

  if (detail) return <div className="rs">
    <button className="btn hoy-back" onClick={() => setDetail(false)}><ChevronLeft size={16}/> Hoy</button>
    <Resumen onNavigate={onNavigate}/>
  </div>;

  const pending = pieces ? fichasPendientes(pieces) : [];
  const watching = resumenVigilando(vig.items);
  return <div className="rs hoy">
    <h1 className="hoy-title">Hoy · {fecha()}</h1>

    <section aria-label="Te pide decisión">
      <h2>Te pide decisión{pending.length ? ` (${pending.length})` : ''}</h2>
      {notes.map((n, i) => <p className="hoy-note" key={i} role="status">Anotado: {n}</p>)}
      {pieces && pending.map(p => <FichaCard key={p.agent + '/' + p.ficha.id} p={p} onAskChat={onAskChat}
        onDone={title => { setNotes(n => [...n, title]); loadFichas(); }}/>)}
      {pieces && !pending.length && <div className="rs-card hoy-block"><p className="rs-empty">{hayAgentes(pieces) ? 'Nada para decidir' : 'Activá Cartera u otro agente, o creá uno desde el chat'}</p></div>}
    </section>

    <section className="rs-card hoy-block" aria-label="Tu cartera">
      <button className="hoy-link" onClick={() => setDetail(true)}>
        <h2>Tu cartera</h2>
        {cartera && cartera.totalUsd != null
          ? <p><strong>{fmtCurrency(cartera.totalUsd)}</strong>{cartera.cashPct != null && <span> · efectivo {Math.round(cartera.cashPct)} %</span>}</p>
          : <p>{carteraError ? 'No se pudo leer la cartera' : cartera ? 'Sin datos de la cartera' : 'Leyendo la cartera…'}</p>}
      </button>
      {cartera?.sinDatos.map(n => <p key={n}>Sin datos de {n}</p>)}
    </section>

    <section className="rs-card hoy-block" aria-label="Hoy en el mercado">
      <h2>Hoy en el mercado</h2>
      <p>Activá la Mesa para ver el resumen del día</p>
    </section>

    <section className="rs-card hoy-block" aria-label="Vigilando">
      <button className="hoy-link" onClick={() => onNavigate('agentes')}>
        <h2>Vigilando</h2>
        <p><strong>{watching.reglas}</strong> {watching.reglas === 1 ? 'regla' : 'reglas'} · <strong>{watching.agentes}</strong> {watching.agentes === 1 ? 'agente' : 'agentes'}
          {watching.ultimo && <span> (último: {agoText(watching.ultimo.at)}, {watching.ultimo.ok ? 'ok' : 'falló'})</span>}</p>
      </button>
    </section>
  </div>;
}
