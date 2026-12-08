import React, { useState } from 'react';
import { Decision } from './Decision';
import { useFichas } from './useFichas';
import { MesaLayout } from './MesaLayout';
import { useOfferRefs } from '../lab/chatRefs';
import { useMesaStore } from '../../store/useMesaStore';

/**
 * Una decisión de la Mesa abierta como pestaña (WS-0118): la ficha se busca por su id, con el chat de la mesa al
 * costado (las referencias llevan la pregunta). Si ya se resolvió o no está, lo dice en vez de quedar en blanco.
 */
export function DecisionTab({ id, visible = true, onBack }: { id: string; visible?: boolean; onBack: () => void }) {
  const fichas = useFichas();
  const setSide = useMesaStore(s => s.setSide);
  const [done, setDone] = useState<string | null>(null);
  const p = fichas.pending.find(x => x.ficha.id === id);
  const view = 'decision:' + id;
  const main = done ? <div className="rs"><p className="hoy-note" role="status">Registrado: {done}</p><button type="button" className="btn" onClick={onBack}>Volver a Inicio</button></div>
    : !p ? <div className="rs"><p className="hoy-quiet">{!fichas.loaded ? 'Leyendo…' : fichas.error ? 'No se pudo leer la decisión.' : 'Esta decisión ya no está pendiente.'}</p>
      <button type="button" className="btn" onClick={onBack}>Volver a Inicio</button></div>
    : <><button type="button" className="mz-back" onClick={onBack}>‹ Inicio</button><Decision p={p} onAskChat={() => setSide(view, 'chat')} onDone={title => { setDone(title); void fichas.reload(); }}/></>;
  useOfferRefs('decision:' + id, p ? [{ id: 'decision:' + id, kind: 'decisión', label: p.ficha.decision ?? id,
    summary: [p.ficha.decision, ...(p.ficha.alternativas ?? []).map((a, i) => `${i + 1}) ${a.titulo}`)].filter(Boolean).join(' · '), tools: [`space show agent/${p.agent}`] }] : [], visible);
  return <MesaLayout view={view} visible={visible} main={main} panes={[]}/>;
}
