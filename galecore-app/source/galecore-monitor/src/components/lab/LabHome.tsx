import React from 'react';
import { LineChart, MessageSquare, Search } from 'lucide-react';
import { WorkspaceProject } from '../../api/lab';
import { LabProyecto } from './LabProyecto';
import { Pesos } from '../argentina/Pesos';
import { PROJECT } from '../../api/hilo';
import { LabProjectInstruments } from './LabProjectInstruments';

/** Portada del proyecto (WS-0107): quién es, qué se puede abrir y lo que el proyecto ya tiene (datos reales de su overview). */
export function LabHome({ project, name, color, running, onNewChat, onChart, onInstrument, onOpenMenu, onOpenChat, onOpenFile, onOpenBoard, onDesign, onResults, agent, onAsk }: {
  /** Un chat nuevo de este proyecto con la pregunta escrita. */ onAsk?: (text: string) => void;
  agent?: { id: string; seq: number }; project: WorkspaceProject; name: string; color: string; running: boolean;
  onNewChat: () => void; onChart: () => void; onInstrument: (symbol: string) => void; onOpenMenu: () => void;
  onOpenChat: (id: string) => void; onOpenFile: (path: string) => void; onOpenBoard: (path: string) => void; onDesign: (strategy: string) => void; onResults?: (strategy: string) => void;
}) {
  return <div className="wt-home">
    <header className="wt-home-head">
      <i style={{ background: color }}/><h1>{name}</h1>{project.shared && <span className="wt-shared">Compartido</span>}
      <span className="wt-sp"/>
      <button type="button" className="wt-act pri" onClick={onNewChat}><MessageSquare size={14}/>Nuevo chat</button>
      <button type="button" className="wt-act" onClick={onChart}><LineChart size={14}/>Gráfico</button>
      <button type="button" className="wt-act" onClick={onOpenMenu}><Search size={14}/>Abrir…</button>
    </header>
    {project.id === PROJECT.pesos && <Pesos onAsk={onAsk}/>}
    <LabProjectInstruments key={project.id} projectId={project.id} running={running} onOpen={onInstrument}/>
    <LabProyecto bare agent={agent} project={project} running={running} onDesign={onDesign} onResults={onResults} onOpenFile={onOpenFile} onOpenBoard={onOpenBoard} onOpenChat={onOpenChat}/>
  </div>;
}
