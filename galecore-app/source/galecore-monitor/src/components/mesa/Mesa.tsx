import React, { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { fmtCurrency } from '../../utils/formatters';
import { useVigilando } from '../../api/vigilando';
import { agoText } from '../shadow/ficha';
import { Cambios, Cartera, Historia, eleccionPropuesta, fetchCambios, fetchHistoria, tituloDeEleccion } from '../../api/hoy';
import { NetLiqChart } from '../account/NetLiqChart';
import { Resumen } from '../../pages/Resumen';
import { AGRUPAR, Agrupar, Cuentas, Distribucion, Tabla, filasDe, weight } from '../hoy/CarteraUnificada';
import { AMBITOS, scopeOf, useMesaStore } from '../../store/useMesaStore';
import { useFichas } from './useFichas';
import { MesaLayout, useMesaWork } from './MesaLayout';
import { CuentaDetalle, Detalle, corteDe, refsDe } from './Detalle';
import './Mesa.css';

/**
 * La Mesa (WS-0118): el escritorio diario con el equipo. A la izquierda la situación y la cartera (resumen: la vista
 * completa es Cartera); a la derecha, en pestañas que conservan su estado, lo que preparó la mesa, el detalle de lo
 * elegido y el chat. Montos y exposición vienen de la API; el front sólo suma lo que ya da (subtotal de un ámbito).
 */
const fecha = () => new Date().toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
const dia = (iso?: string | null) => iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toLocaleDateString('es-AR', { day: 'numeric', month: 'numeric' }) : '';
const pct1 = (n: number) => n.toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' %';
const RESUMEN = 8;

/** Encabezado común a Mesa y Cartera: título, ámbito, cobertura y corte. */
export function Encabezado({ titulo, cartera }: { titulo: string; cartera: Cartera | null }) {
  const ambito = useMesaStore(s => s.ambito);
  const setAmbito = useMesaStore(s => s.setAmbito);
  const brokers = cartera?.brokers ?? [];
  const scope = scopeOf(ambito, brokers.map(b => b.id));
  const en = brokers.filter(b => !scope || scope.includes(b.id));
  const ok = en.filter(b => b.status === 'ok');
  const faltan = en.filter(b => b.status !== 'ok').map(b => b.name);
  const corte = corteDe(cartera, scope);
  return <header className="mz-head">
    <h1>{titulo}</h1>
    <div className="mz-scope" role="radiogroup" aria-label="Ámbito">
      {AMBITOS.map(a => <button key={a.id} type="button" role="radio" aria-checked={ambito === a.id} className={ambito === a.id ? 'on' : ''} onClick={() => setAmbito(a.id)}>{a.label}</button>)}
    </div>
    {cartera && <span className={'mz-cover' + (faltan.length ? ' warn' : '')}>
      USD · {ok.length} de {en.length} cuentas{faltan.length ? ` · falta ${faltan.join(', ')}` : ''}{corte ? ` · corte ${dia(corte)}` : ''}</span>}
    <span className="mz-date">{fecha()}</span>
  </header>;
}

/**
 * Situación: el patrimonio del ámbito una sola vez con su evolución (fotos diarias de la API, WS-0120: incluye aportes y
 * retiros, no es rendimiento), la caja y la mayor tenencia (mismo activo sumado entre cuentas).
 */
export function Situacion({ cartera }: { cartera: Cartera }) {
  const ambito = useMesaStore(s => s.ambito);
  const [historia, setHistoria] = useState<Historia | null>(null);
  useEffect(() => { let on = true; fetchHistoria(365).then(h => { if (on) setHistoria(h); }).catch(() => { if (on) setHistoria({ points: [], note: 'No se pudo leer la evolución.' }); }); return () => { on = false; }; }, []);
  const scope = scopeOf(ambito, (cartera.brokers ?? []).map(b => b.id));
  const { rows, total } = filasDe(cartera, scope);
  const caja = rows.filter(r => r.symbol == null).reduce((a, r) => a + r.usd, 0);
  const bySymbol = rows.filter(r => r.symbol).reduce<Record<string, number>>((a, r) => ({ ...a, [r.symbol!]: (a[r.symbol!] ?? 0) + r.usd }), {});
  const top = Object.entries(bySymbol).sort((a, b) => b[1] - a[1])[0];
  // Un día cuenta sólo si tiene dato de todas las cuentas del ámbito (si no, el total sería de menos cuentas).
  const puntos = (historia?.points ?? []).map(p => {
    const bs = p.brokers.filter(x => !scope || scope.includes(x.broker));
    const ok = bs.length > 0 && bs.every(x => x.totalUsd != null);
    return ok ? { time: p.date, value: bs.reduce((a, x) => a + (x.totalUsd ?? 0), 0) } : null;
  }).filter((p): p is { time: string; value: number } => !!p);
  const serie = puntos.length ? [...puntos, { time: new Date().toISOString(), value: total }] : [];
  const desde = serie[0]?.value;
  const delta = desde != null ? total - desde : null;
  return <div className="mz-situ" aria-label="Situación">
    <div className="mz-big"><span>{scope ? 'Subtotal ' + AMBITOS.find(a => a.id === ambito)!.label : 'Patrimonio'}</span><strong>{fmtCurrency(total)}</strong>
      {delta != null && serie.length > 1 && <small className={delta >= 0 ? 'pos' : 'neg'}>{delta >= 0 ? '+' : '−'}{fmtCurrency(Math.abs(delta))} desde el {dia(serie[0].time)} · incluye aportes</small>}</div>
    <div><span>Caja</span><b>{fmtCurrency(caja)}</b><small>{total ? pct1(caja / total * 100) : ''} · sin función definida</small></div>
    {top && <div><span>Mayor tenencia</span><b>{top[0]}</b><small>{weight(top[1], total)} · {fmtCurrency(top[1])}</small></div>}
    <div className="mz-evo">{serie.length > 1
      ? <NetLiqChart points={serie} up={(delta ?? 0) >= 0} label="Evolución del patrimonio"/>
      : <p className="mz-quiet">{historia ? `La evolución se arma con las fotos diarias de la cartera (hay ${puntos.length}).` : 'Leyendo la evolución…'}</p>}</div>
  </div>;
}

export function Mesa({ visible = true }: { visible?: boolean }) {
  const work = useMesaWork();
  const { cartera, carteraError, ambito, sel, cuenta } = useMesaStore();
  const { loadCartera, select, selectCuenta, setSide } = useMesaStore.getState();
  const [tipo, setTipo] = useState<string | null>(null);
  const [agrupar, setAgrupar] = useState<Agrupar>('ninguno');
  const [todas, setTodas] = useState(false);
  useEffect(() => { void loadCartera(); }, [loadCartera]);
  const scope = scopeOf(ambito, (cartera?.brokers ?? []).map(b => b.id));
  const { rows, total } = cartera ? filasDe(cartera, scope) : { rows: [], total: 0 };
  const shown = rows.filter(r => (!tipo || r.type === tipo) && (!cuenta || r.broker === cuenta));
  // Resumidas, las primeras filas; agrupadas o con «Ver todas», la cartera completa (una sola vista que se expande).
  const limite = todas || agrupar !== 'ninguno' ? undefined : RESUMEN;
  const brokerName = (id: string) => cartera?.brokers?.find(b => b.id === id)?.name ?? id;
  const elegirFila = (r: typeof rows[number]) => { select(sel?.key === r.key ? null : r); if (sel?.key !== r.key) setSide('mesa', 'detalle'); };
  const elegirCuenta = (id: string | null) => { select(null); selectCuenta(id); if (id) setSide('mesa', 'detalle'); };

  const main = <div className="mz">
    <Encabezado titulo="Inicio" cartera={cartera}/>
    {cartera && cartera.totalUsd != null ? <>
      <Situacion cartera={cartera}/>
      <section className="mz-sec" aria-label="Cartera">
        <div className="mz-cartera-bar"><h2>Cartera</h2><Cuentas cartera={cartera} scope={scope} filtro={cuenta} onFiltro={elegirCuenta}/></div>
        <Distribucion rows={rows} total={total} filtro={tipo} onFiltro={setTipo}/>
        <div className="mz-controls">
          <label>Agrupar por <select value={agrupar} onChange={e => setAgrupar(e.target.value as Agrupar)}>{AGRUPAR.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}</select></label>
          {(tipo || cuenta) && <button type="button" className="mz-link" onClick={() => { setTipo(null); elegirCuenta(null); }}>Quitar filtros</button>}
          <span className="mz-quiet">Pesos sobre {scope ? 'el subtotal del ámbito' : 'el patrimonio'}</span>
        </div>
        {cuenta === 'tastytrade' ? <div className="mz-account"><Resumen/></div>
          : <Tabla rows={shown} total={total} brokerName={brokerName} agrupar={agrupar} limite={limite} selected={sel?.key ?? null} onSelect={elegirFila}/>}
        {cuenta !== 'tastytrade' && agrupar === 'ninguno' && shown.length > RESUMEN && <button type="button" className="mz-link" onClick={() => setTodas(v => !v)}>
          {todas ? 'Ver menos' : `Ver todas · ${shown.length}`} <ChevronRight size={14}/></button>}
      </section>
    </> : <p className="mz-quiet">{carteraError ? 'No se pudo leer la cartera.' : 'Leyendo la cartera…'}</p>}
  </div>;

  const detalle = !sel && cuenta && cartera
    ? <CuentaDetalle id={cuenta} cartera={cartera} onAsk={() => setSide('mesa', 'chat')} onRow={elegirFila}/>
    : <Detalle row={sel} cartera={cartera} ambito={ambito} onAsk={() => setSide('mesa', 'chat')} onChart={work?.openChart}/>;
  return <MesaLayout view="mesa" visible={visible} main={main} refs={refsDe(ambito, cartera, sel, [], cuenta)} panes={[
    { id: 'mesa', label: 'Novedades', content: <Actividad/> },
    { id: 'detalle', label: 'Detalle', content: detalle },
  ]}/>;
}

/** Lo que preparó y sigue el equipo: asuntos, qué cambió, trabajo para retomar y vigilancia por excepción. */
function Actividad() {
  const work = useMesaWork();
  const fichas = useFichas();
  const vig = useVigilando(null, true);
  const [cambios, setCambios] = useState<Cambios | null>(null);
  useEffect(() => {
    let active = true;
    fetchCambios().then(c => { if (active) setCambios(c); }).catch(() => { if (active) setCambios({ changes: [], note: 'No se pudo leer qué cambió.' }); });
    return () => { active = false; };
  }, []);
  const fallas = vig.items.filter(v => v.health === 'failed');
  const ultima = vig.items.map(v => v.lastAt).filter((d): d is string => !!d).sort().pop();
  return <div className="mz-act">
    <section aria-label="Asuntos">
      <h2>Asuntos{fichas.pending.length ? ` · ${fichas.pending.length}` : ''}</h2>
      {!fichas.loaded && <p className="mz-quiet">Leyendo…</p>}
      {fichas.error && <p className="mz-quiet">No se pudo leer lo que prepararon los agentes. <button type="button" className="mz-inline" onClick={() => void fichas.reload()}>Reintentar</button></p>}
      {fichas.loaded && !fichas.error && !fichas.pending.length && <p className="mz-quiet">{fichas.agents ? 'Nada pendiente.' : 'Ningún agente prepara decisiones todavía.'}</p>}
      {fichas.pending.map(p => {
        const prop = eleccionPropuesta(p.ficha);
        return <button key={p.agent + '/' + p.ficha.id} type="button" className="mz-issue" onClick={() => work?.openDecision(p.ficha.id)}>
          <span className="mz-issue-kind">Para decidir</span>
          <span className="mz-issue-q">{p.ficha.decision}</span>
          {prop && p.ficha.propuesta && <span className="mz-issue-prop">Propuesta: {tituloDeEleccion(p.ficha, prop)} — {p.ficha.propuesta.por_que}</span>}
          <span className="mz-issue-meta">{p.agent.charAt(0).toUpperCase() + p.agent.slice(1)}{p.ficha.actualizada && ` · ${agoText(p.ficha.actualizada)}`}</span>
        </button>;
      })}
    </section>

    <section aria-label="Qué cambió">
      <h2>Qué cambió</h2>
      {!cambios ? <p className="mz-quiet">Leyendo…</p>
        : cambios.changes.length
          ? cambios.changes.map((c, i) => <div className="mz-line" key={i}>
              <span><b>{c.symbol}</b> {c.kind === 'alta' ? 'entró' : c.kind === 'baja' ? 'salió' : 'cambió'} en {c.broker}</span>
              {c.amountUsd != null && <span className="n">{fmtCurrency(c.amountUsd)}</span>}
            </div>)
          : <p className="mz-quiet">{cambios.note || 'Sin cambios desde la última foto.'}</p>}
    </section>

    {work && work.recientes.length > 0 && <section aria-label="Para retomar">
      <h2>Para retomar</h2>
      {work.recientes.slice(0, 4).map(c => <button key={c.id} type="button" className="mz-resume" onClick={() => work.openChat(c.project, c.id)}>
        <span>{c.title}</span><em>{c.projectName} · {agoText(new Date(c.at).toISOString())}</em></button>)}
    </section>}

    <section aria-label="El equipo">
      <h2>El equipo</h2>
      {!vig.items.length ? <p className="mz-quiet">No hay nada vigilado.</p>
        : <p className="mz-team">{vig.items.length} {vig.items.length === 1 ? 'aviso armado' : 'avisos armados'} · {fallas.length ? <b className="warn">{fallas.length} no {fallas.length === 1 ? 'pudo' : 'pudieron'} mirar</b> : 'ninguno falló'}{ultima ? ` · última revisión ${agoText(ultima)}` : ' · sin revisiones todavía'}</p>}
      {fallas.map(v => <div className="mz-line warn" key={v.id}><span><b>{v.name}</b></span><span>no pudo mirar</span></div>)}
      {work && vig.items.length > 0 && <button type="button" className="mz-link" onClick={work.openAgentes}>Ver todo lo que sigue <ChevronRight size={14}/></button>}
    </section>
  </div>;
}
