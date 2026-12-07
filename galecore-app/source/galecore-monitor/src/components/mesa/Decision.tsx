import React, { useState } from 'react';
import { fmtCurrency } from '../../utils/formatters';
import { decideFicha } from '../../api/lab';
import { FichaPendiente, eleccionPropuesta, tituloDeEleccion } from '../../api/hoy';
import { agoText } from '../shadow/ficha';
import './Decision.css';

/**
 * La Decisión de la Mesa (WS-0118, spec A4 «Decisión»): cualquier ficha que prepare la mesa, como pregunta, propuesta
 * en una línea y una tabla de planes con sus números (los calcula el harness; acá sólo se muestran). El trader elige un
 * plan y lo registra con un clic; para cambiarlo, conversa en el chat. Sin formularios.
 */

const pct = (n: number | null) => n == null ? '—' : n.toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' %';
const usd = (n: number | null) => n == null ? '—' : fmtCurrency(n);
const choiceOf = (i: number) => i === 0 ? 'no_tocar' : String(i);

export function Decision({ p, onDone, onAskChat }: { p: FichaPendiente; onDone: (title: string) => void; onAskChat: () => void }) {
  const f = p.ficha;
  const propuesta = eleccionPropuesta(f);
  // Nada viene elegido: la propuesta se marca, pero elegir es del trader (una propuesta ilegible nunca elige por él).
  const [sel, setSel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const impactos = f.impactos ?? [];
  const planes = impactos.length ? impactos.map(i => i.plan) : ['Mantener', ...(f.alternativas ?? []).map(a => a.titulo)];
  const idx = sel == null ? -1 : sel === 'no_tocar' ? 0 : Number(sel);
  const revisar = idx > 0 ? f.alternativas?.[idx - 1]?.revisar_si : idx === 0 ? f.vigilar : null;
  const viable = idx >= 0 && impactos[idx]?.viable !== false;
  const nombre = (c: string) => c === 'no_tocar' ? 'Mantener' : tituloDeEleccion(f, c);

  const registrar = async () => {
    if (sel == null) return;
    const title = nombre(sel);
    setBusy(true); setError('');
    try { await decideFicha(f.id, sel, revisar ? `${title}. Revisar si: ${revisar}` : title); onDone(title); }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo registrar la decisión.'); setBusy(false); }
  };

  return <div className="dec">
    <h1 className="dec-q">{f.decision}</h1>
    <p className="dec-meta">{p.agent.charAt(0).toUpperCase() + p.agent.slice(1)}{f.actualizada && ` · ${agoText(f.actualizada)}`}</p>

    {f.propuesta && !propuesta && <p className="dec-sub" role="status">La propuesta de la mesa no se pudo leer (no corresponde a ninguno de los planes).</p>}
    {f.propuesta && propuesta && <div className="dec-prop">
      <p><b>Propuesta: {nombre(propuesta)}</b> — {f.propuesta.por_que}</p>
      <p className="dec-sub">Objeción: {f.propuesta.resigna} · Cambiaría si: {f.propuesta.elegiria_otra_si}</p>
    </div>}

    <table className="dec-table">
      <thead><tr><th>Plan</th><th>Caja</th><th>SPY</th><th>Si SPY −10 %</th></tr></thead>
      <tbody>{planes.map((plan, i) => {
        const im = impactos[i];
        const c = choiceOf(i);
        return <tr key={c} className={(sel === c ? 'sel ' : '') + (im && !im.viable ? 'off' : '')} onClick={() => setSel(c)}
          aria-selected={sel === c}>
          <td>{plan}{c === propuesta && <span className="dec-tag">propuesta</span>}{im?.nota && <span className="dec-note">{im.nota}</span>}</td>
          <td>{im ? <>{usd(im.caja_usd)} <span className="dec-pct">{pct(im.caja_pct)}</span></> : '—'}</td>
          <td>{im ? pct(im.spy_pct) : '—'}</td>
          <td className="neg">{im ? usd(im.spy_menos10_usd) : '—'}</td>
        </tr>;
      })}</tbody>
    </table>

    <div className="dec-resolve">
      {revisar && <p className="dec-sub">Se revisa si: {revisar}</p>}
      <div className="dec-actions">
        <button className="btn dec-main" disabled={busy || !viable} onClick={registrar}>{sel == null ? 'Elegí un plan para registrar' : `Registrar «${nombre(sel)}»`}</button>
        <button className="btn" disabled={busy} onClick={onAskChat}>Preguntar en el chat</button>
      </div>
      {error && <p className="rs-alert urgent" role="alert">{error}</p>}
    </div>
  </div>;
}
