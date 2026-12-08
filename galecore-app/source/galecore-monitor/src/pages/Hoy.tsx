import React, { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { fmtCurrency } from '../utils/formatters';
import { fetchSpace, SpaceItem } from '../api/space';
import { useVigilando } from '../api/vigilando';
import { agoText } from '../components/shadow/ficha';
import { Cambios, Cartera, Exposicion, FichaPendiente, fetchCambios, fetchCartera, fetchExposicion, fichasPendientes, hayAgentes } from '../api/hoy';
import type { Tab } from '../components/layout/TabNav';
import { Resumen } from './Resumen';
import { CarteraUnificada } from '../components/hoy/CarteraUnificada';
import { Decision } from '../components/mesa/Decision';
import './Resumen.css';
import './Hoy.css';

/**
 * La Mesa (WS-0118, spec A4): entender el día en menos de un minuto. Franja con patrimonio, cobertura, corte, caja y
 * SPY; «Necesita tu decisión» (lo que prepararon los agentes, abre la Decisión) junto a «Qué cambió»; la cartera; lo que
 * la mesa está siguiendo. Todo viene de la API o del espacio: el front no calcula.
 */

const fecha = () => { const t = new Date().toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' }); return t.charAt(0).toUpperCase() + t.slice(1); };
const dia = (iso?: string | null) => iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toLocaleDateString('es-AR', { day: 'numeric', month: 'numeric' }) : '';
const pct1 = (n: number) => n.toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' %';

function Franja({ cartera, spy }: { cartera: Cartera; spy: Exposicion | null }) {
  const brokers = cartera.brokers ?? [];
  const ok = brokers.filter(b => b.status === 'ok');
  const corte = ok.map(b => b.asOf).filter((d): d is string => !!d).sort()[0];
  return <div className="mesa-franja" aria-label="Patrimonio">
    <div><span>Patrimonio</span><strong>{cartera.totalUsd != null ? fmtCurrency(cartera.totalUsd) : '—'}</strong>
      <small>{ok.length} de {brokers.length} cuentas{corte && ` · corte ${dia(corte)}`}</small></div>
    <div><span>Caja</span><strong>{cartera.cashUsd != null ? fmtCurrency(cartera.cashUsd) : '—'}</strong>
      <small>{cartera.cashPct != null ? pct1(cartera.cashPct) : ''}</small></div>
    <div><span>SPY</span><strong>{spy ? pct1(spy.pctOfPortfolio) : '—'}</strong>
      <small>{spy ? fmtCurrency(spy.totalUsd) : ''}</small></div>
  </div>;
}

export function Hoy({ onNavigate, onAskChat }: { onNavigate: (tab: Tab) => void; onAskChat: (project: string | null, text: string) => void }) {
  const [detail, setDetail] = useState(false);
  const [open, setOpen] = useState<FichaPendiente | null>(null);
  const [pieces, setPieces] = useState<SpaceItem[] | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [cartera, setCartera] = useState<Cartera | null>(null);
  const [carteraError, setCarteraError] = useState(false);
  const [spy, setSpy] = useState<Exposicion | null>(null);
  const [cambios, setCambios] = useState<Cambios | null>(null);
  const vig = useVigilando(null, true);

  const loadFichas = useCallback(() => {
    fetchSpace('agent').then(r => setPieces(r.items)).catch(() => setPieces([]));
  }, []);
  useEffect(() => { loadFichas(); }, [loadFichas]);
  useEffect(() => {
    let active = true;
    fetchCartera().then(c => { if (active) setCartera(c); }).catch(() => { if (active) setCarteraError(true); });
    fetchExposicion('SPY').then(e => { if (active) setSpy(e); }).catch(() => {});
    fetchCambios().then(c => { if (active) setCambios(c); }).catch(() => { if (active) setCambios({ changes: [], note: 'No se pudo leer qué cambió.' }); });
    return () => { active = false; };
  }, []);

  if (detail) return <div className="rs">
    <button className="btn hoy-back" onClick={() => setDetail(false)}><ChevronLeft size={16}/> Mesa</button>
    <Resumen onNavigate={onNavigate}/>
  </div>;
  if (open) return <div className="rs">
    <Decision p={open} onAskChat={onAskChat} onBack={() => setOpen(null)}
      onDone={title => { setNotes(n => [...n, title]); setOpen(null); loadFichas(); }}/>
  </div>;

  const pending = pieces ? fichasPendientes(pieces) : [];
  const siguiendo = [...vig.items].sort((a, b) => Number(b.health === 'failed') - Number(a.health === 'failed'));
  return <div className="rs hoy">
    <h1 className="hoy-title">Mesa · {fecha()}</h1>
    {cartera && cartera.totalUsd != null && <Franja cartera={cartera} spy={spy}/>}

    <div className="mesa-cols">
      <section aria-label="Necesita tu decisión">
        <h2>Necesita tu decisión{pending.length ? ` (${pending.length})` : ''}</h2>
        {notes.map((n, i) => <p className="hoy-note" key={i} role="status">Registrado: {n}</p>)}
        {pieces && !pending.length && <p className="hoy-quiet">{hayAgentes(pieces) ? 'Nada pendiente' : 'Activá Cartera u otro agente, o creá uno desde el chat'}</p>}
        {pending.map(p => <button key={p.agent + '/' + p.ficha.id} className="mesa-row" onClick={() => setOpen(p)}>
          <span className="mesa-row-main">{p.ficha.decision}</span>
          <span className="mesa-row-meta">{p.agent.charAt(0).toUpperCase() + p.agent.slice(1)}{p.ficha.actualizada && ` · ${agoText(p.ficha.actualizada)}`}</span>
          <ChevronRight size={16}/>
        </button>)}
      </section>

      <section aria-label="Qué cambió">
        <h2>Qué cambió</h2>
        {!cambios ? <p className="hoy-quiet">Leyendo…</p>
          : cambios.changes.length
            ? cambios.changes.map((c, i) => <div className="mesa-line" key={i}>
                <span><b>{c.symbol}</b> · {c.kind === 'alta' ? 'entró' : c.kind === 'baja' ? 'salió' : 'cambió'} en {c.broker}</span>
                {c.amountUsd != null && <span>{fmtCurrency(c.amountUsd)}</span>}
              </div>)
            : <p className="hoy-quiet">{cambios.note || 'Sin cambios desde la última foto'}</p>}
      </section>
    </div>

    <section className="rs-card hoy-block" aria-label="Cartera">
      <h2>Cartera</h2>
      {cartera && cartera.totalUsd != null
        ? <CarteraUnificada cartera={cartera} onDetail={() => setDetail(true)}/>
        : <p>{carteraError ? 'No se pudo leer la cartera' : cartera ? 'Sin datos de la cartera' : 'Leyendo la cartera…'}</p>}
    </section>

    <section aria-label="La mesa está siguiendo">
      <h2>La mesa está siguiendo</h2>
      {!siguiendo.length && <p className="hoy-quiet">Nada por ahora</p>}
      {siguiendo.slice(0, 6).map(v => <div className={'mesa-line' + (v.health === 'failed' ? ' fail' : '')} key={v.id}>
        <span><b>{v.name}</b>{v.what && v.what !== v.name && ` · ${v.what}`}</span>
        <span>{v.health === 'failed' ? 'no pudo mirar' : v.lastAt ? `miró ${agoText(v.lastAt)}` : 'sin pasadas'}</span>
      </div>)}
      {siguiendo.length > 6 && <button className="hoy-link mesa-more" onClick={() => onNavigate('agentes')}>Ver las {siguiendo.length}</button>}
    </section>
  </div>;
}
