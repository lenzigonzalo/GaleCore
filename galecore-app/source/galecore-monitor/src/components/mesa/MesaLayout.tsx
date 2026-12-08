import React, { createContext, useContext, useRef } from 'react';
import { ExternalLink, MessageSquare, PanelRightClose, PanelRightOpen, Plus, X } from 'lucide-react';
import type { ChatRef } from '../lab/LabChatPane';
import { Side, useMesaStore } from '../../store/useMesaStore';
import { cssPx } from '../../utils/appZoom';
import './MesaLayout.css';

/**
 * Lo que la Mesa necesita del espacio de trabajo (WS-0118). Lo provee LabWork: así la Mesa, la Cartera y la Decisión
 * abren pestañas, gráficos y el chat con los mismos mecanismos del Lab, sin conocerlos.
 */
export interface MesaWork {
  /** El chat de la mesa (un hilo del Lab) montado donde se lo pida. */
  renderChat: (opts: { refs: ChatRef[]; onRemoveRef: (id: string) => void; live: boolean }) => React.ReactNode;
  openChatTab: () => void;
  openChart: (symbol: string) => void;
  /** El gráfico del símbolo con sus capas (precio, operaciones, avisos, resultados), para mostrarlo en el lugar. */
  renderChart: (symbol: string) => React.ReactNode;
  openDecision: (id: string) => void;
  openChat: (project: string, id: string) => void;
  openAgentes: () => void;
  /** Chats recientes de todos los proyectos (para «Para retomar»). */
  recientes: { id: string; project: string; projectName: string; title: string; at: number }[];
}
export const MesaContext = createContext<MesaWork | null>(null);
export const useMesaWork = () => useContext(MesaContext);

interface Pane { id: Side; label: string; content: React.ReactNode }

/**
 * Vista con panel derecho (60/40 al empezar): se arrastra el divisor (o flechas), se colapsa y se recuerda por vista.
 * El panel tiene pestañas; todas quedan montadas: cambiar de una a otra no pierde scroll, selección ni borrador.
 */
export function MesaLayout({ view, main, panes, refs = [], visible = true, onDemand = false }: { view: string; main: React.ReactNode; panes: Pane[]; refs?: ChatRef[]; visible?: boolean;
  /** El panel no está hasta que se lo pide (elegir una fila, «Chat»): cerrado, la vista ocupa todo el ancho y no deja riel. */
  onDemand?: boolean }) {
  const work = useMesaWork();
  const box = useRef<HTMLDivElement>(null);
  const ratio = useMesaStore(s => s.ratio[view] ?? (onDemand ? 0.66 : 0.6));
  const chosen = useMesaStore(s => s.side[view]);
  const open = useMesaStore(s => onDemand ? !!s.side[view] : s.sideOpen);
  const chatId = useMesaStore(s => s.chatId);
  const hidden = useMesaStore(s => s.hiddenRefs);
  const { setRatio, setSideOpen, setSide, closeSide, setChatId, hideRef } = useMesaStore.getState();
  const all: Pane[] = work ? [...panes, { id: 'chat', label: 'Chat', content: null }] : panes;
  const active = all.find(p => p.id === chosen)?.id ?? all[0]?.id;
  const shownRefs = refs.filter(r => !hidden.includes(r.id));
  const drag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId) || !box.current) return;
    const r = box.current.getBoundingClientRect();
    setRatio(view, cssPx(e.clientX - r.left) / cssPx(r.width));
  };
  return <div ref={box} className={'ml' + (open ? '' : onDemand ? ' solo' : ' closed')} style={{ '--ml-ratio': `${ratio * 100}%` } as React.CSSProperties}>
    <div className="ml-main">{main}</div>
    {open && <div className="ml-divider" role="separator" tabIndex={0} aria-orientation="vertical" aria-label="Ancho del panel derecho"
      aria-valuemin={40} aria-valuemax={80} aria-valuenow={Math.round(ratio * 100)} title="Arrastrá para ajustar · doble clic: 60/40"
      onPointerDown={e => { if (e.button !== 0) return; e.currentTarget.focus(); e.currentTarget.setPointerCapture(e.pointerId); }} onPointerMove={drag}
      onPointerUp={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); }}
      onDoubleClick={() => setRatio(view, 0.6)}
      onKeyDown={e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); setRatio(view, ratio + (e.key === 'ArrowLeft' ? -0.02 : 0.02)); } }}/>}
    {open ? <aside className="ml-side" aria-label="Panel">
      <div className="ml-tabs" role="tablist">
        {all.map(p => <button key={p.id} type="button" role="tab" aria-selected={active === p.id} className={active === p.id ? 'on' : ''} onClick={() => setSide(view, p.id)}>{p.label}</button>)}
        <span className="ml-spacer"/>
        {active === 'chat' && work && <>
          <button type="button" className="ml-icon" title="Chat nuevo" aria-label="Chat nuevo" onClick={() => setChatId(null)}><Plus size={15}/></button>
          <button type="button" className="ml-icon" title={chatId ? 'Abrir en pestaña' : 'Se puede abrir en pestaña después del primer mensaje'} aria-label="Abrir el chat en pestaña" disabled={!chatId} onClick={work.openChatTab}><ExternalLink size={15}/></button>
        </>}
        <button type="button" className="ml-icon" title={onDemand ? 'Cerrar' : 'Ocultar panel'} aria-label={onDemand ? 'Cerrar el panel' : 'Ocultar panel'} onClick={() => onDemand ? closeSide(view) : setSideOpen(false)}>{onDemand ? <X size={16}/> : <PanelRightClose size={16}/>}</button>
      </div>
      {all.map(p => <div key={p.id} role="tabpanel" className={'ml-pane' + (p.id === 'chat' ? ' chat' : '')} hidden={active !== p.id}>
        {p.id === 'chat' && work ? work.renderChat({ refs: shownRefs, onRemoveRef: hideRef, live: visible && open && active === 'chat' }) : p.content}
      </div>)}
    </aside>
      : !onDemand && <div className="ml-rail">
        <button type="button" className="ml-icon" title="Mostrar panel" aria-label="Mostrar panel" onClick={() => setSideOpen(true)}><PanelRightOpen size={16}/></button>
        {work && <button type="button" className="ml-icon" title="Chat" aria-label="Abrir el chat" onClick={() => setSide(view, 'chat')}><MessageSquare size={16}/></button>}
      </div>}
  </div>;
}
