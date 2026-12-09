import { useEffect, useState } from 'react';
import { AlertTriangle, ArrowUpRight, Bell, CheckCircle2, ChevronLeft, Cog, FileText, LayoutDashboard, Lightbulb, MessageSquare, MinusCircle } from 'lucide-react';
import { WorkspaceProject } from '../../api/lab';
import { useAgentProjectRevision } from '../../api/agentProjects';
import { cachedOverview, loadOverview } from './labOverview';
import { strategyName as prettyName } from '../shadow/panelPresentation';
import './LabMapa.css';

// Portada del proyecto (WS-0107, D-0018): todo lo que el proyecto tiene, leído de GET /workspaces/<id>/overview.
// El panel sólo lee y muestra; no calcula nada. Cada fila abre lo que ya abría el monitor para ese tipo.
export type Health = 'ok' | 'fired' | 'failed' | 'no_data' | 'not_due';
export interface OverviewRun { at: string | null; health: Health; summary: string }
export interface OverviewAgent { id: string; name: string; about?: string[]; from_chat?: string | null; serves?: string | null; schedule: string; runs_on: string; status: string; runs: OverviewRun[]; linked?: boolean }
export interface OverviewStrategy { id: string; name: string; stage: string | null; mode: string | null; symbol?: string | null; from_chat?: string | null; updated: string | null; shared_without_design?: boolean }
export interface OverviewFile { path: string; name: string; modified: string; kind?: 'board' | 'html'; title?: string; about?: string[]; from_chat?: string | null; serves?: string | null; broken?: boolean }
export interface OverviewChat { id: string; title: string; updated: string | null }
export interface Overview { project: string; label?: string | null; agents: OverviewAgent[]; strategies: OverviewStrategy[]; files: OverviewFile[]; boards: OverviewFile[]; chats: OverviewChat[]; agentLinksUnavailable?: boolean }

const STAGES: Record<string, string> = { idea: 'Idea', hypothesis: 'Hipótesis', rules: 'Reglas', ready: 'Lista', complete: 'Completa' };
export const HEALTH: Record<Health, string> = { ok: 'Todo bien', fired: 'Avisó', failed: 'Falló', no_data: 'Sin datos', not_due: 'No le tocaba' };
/** El ícono dice el tipo de archivo (§A16): el nombre va sin la extensión; el tooltip conserva el completo. */
export const stem = (name: string) => name.replace(/\.board\.json$/i, '').replace(/\.[^./]+$/, '') || name;
export const RUNS_ON: Record<string, string> = { pc: 'Esta PC', vps: 'Servidor', cloud: 'Nube' };
export const STATUS: Record<string, string> = { active: 'Activo', paused: 'Pausado' };

/** Hora si es de hoy, fecha si no; vacío si el dato no existe. */
export function whenOf(iso?: string | null, now = new Date()): string {
  if (!iso || Number.isNaN(Date.parse(iso))) return '';
  const d = new Date(iso);
  return d.toDateString() === now.toDateString() ? d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false })
    : d.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}
const fullWhen = (iso?: string | null) => iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' }) : '';

export function HealthIcon({ health, emptyLabel = 'Todavía no corrió' }: { health?: Health; emptyLabel?: string }) {
  const label = health ? HEALTH[health] : emptyLabel;
  const icon = health === 'ok' ? <CheckCircle2 size={15}/> : health === 'fired' ? <Bell size={15}/> : health === 'failed' || health === 'no_data' ? <AlertTriangle size={15}/> : <MinusCircle size={15}/>;
  return <span className={'lab-health ' + (health || 'not_due')} title={label} role="img" aria-label={label}>{icon}</span>;
}

interface Open { chat?: (id: string) => void; design: (strategy: string) => void; file: (path: string) => void; board?: (path: string) => void; agent: (id: string) => void }

function Row({ icon, title, tip, right, chip, label, onClick, extra }: { icon: React.ReactNode; title: string; tip?: string; right?: string; chip?: React.ReactNode; label: string; onClick?: () => void; extra?: React.ReactNode }) {
  return <div className="lab-row">
    <button type="button" className="lab-row-open" onClick={onClick} title={tip} aria-label={label}>
      <span className="lab-row-ico">{icon}</span><span className="lab-row-name">{title}</span>{chip}{right && <span className="lab-row-when">{right}</span>}
    </button>{extra}
  </div>;
}
const Empty = ({ what }: { what: string }) => <div className="lab-row empty">{what}</div>;
const Group = ({ icon, title, count, children }: { icon: React.ReactNode; title: string; count: number; children: React.ReactNode }) =>
  <section className="lab-group" aria-label={title}><h3>{icon}{title}<span>{count}</span></h3>{children}</section>;

function Portada({ data, name, open, onResults, bare }: { data: Overview; name: string; open: Open; onResults?: (strategy: string) => void; bare?: boolean }) {
  const active = data.strategies.filter(s => s.mode === 'seguimiento' || s.mode === 'shadow').length;
  const failing = data.agents.filter(a => a.runs[0]?.health === 'failed' || a.runs[0]?.health === 'no_data').length;
  const stageChip = (s: OverviewStrategy) => s.shared_without_design ? <span className="lab-stage">No incluida en esta copia</span>
    : s.mode === 'shadow' ? <span className="lab-stage on">Shadow</span>
    : s.mode === 'seguimiento' ? <span className="lab-stage on">Seguimiento</span>
    : s.mode ? <span className="lab-stage">Invalidada</span> : <span className="lab-stage">{STAGES[s.stage || ''] || s.stage}</span>;
  const stratRow = (s: OverviewStrategy) => {
    const n = prettyName(s.name || s.id);
    return <Row key={s.id} icon={<Lightbulb size={16}/>} title={n} label={(s.shared_without_design ? 'Estrategia ' : 'Diseño de ') + n}
      chip={stageChip(s)} right={whenOf(s.updated)} tip={fullWhen(s.updated)} onClick={s.shared_without_design ? undefined : () => open.design(s.id)}
      extra={onResults && !s.shared_without_design && <button type="button" className="lab-row-go" aria-label={'Resultados de ' + n} title="Resultados" onClick={() => onResults(s.id)}><ArrowUpRight size={15}/></button>}/>;
  };
  // D-0017: SHADOW es un modo de bot; las que el overview marca «shadow» van en «Bots», el resto en «Ideas y trades».
  const bots = data.strategies.filter(s => s.mode === 'shadow'), ideas = data.strategies.filter(s => s.mode !== 'shadow');
  return <div className="lab-portada">
    {!bare && <div className="lab-portada-head"><h2>{name}</h2></div>}
    <div className="lab-portada-nums">
      <div><span>Estrategias</span><strong>{data.strategies.length}</strong><span>{active} activas</span></div>
      <div><span>Agentes</span><strong>{data.agents.length}</strong>{failing > 0 && <span className="bad">{failing} con falla</span>}</div>
    </div>
    <div className="lab-groups">
      <Group icon={<MessageSquare size={16}/>} title="Chats" count={data.chats.length}>
        {data.chats.length ? data.chats.map(c => <Row key={c.id} icon={<MessageSquare size={16}/>} title={c.title} label={'Chat ' + c.title} right={whenOf(c.updated)} tip={fullWhen(c.updated)} onClick={() => open.chat?.(c.id)}/>) : <Empty what="Ninguno todavía"/>}
      </Group>
      <Group icon={<LayoutDashboard size={16}/>} title="Tableros" count={data.boards.length}>
        {data.boards.length ? data.boards.map(b => <Row key={b.path} icon={<LayoutDashboard size={16}/>} title={b.title || stem(b.name)} label={'Tablero ' + (b.title || stem(b.name))} right={whenOf(b.modified)} tip={b.name + ' · ' + fullWhen(b.modified)} onClick={() => (open.board ?? open.file)(b.path)}/>) : <Empty what="Ninguno todavía"/>}
      </Group>
      <Group icon={<Lightbulb size={16}/>} title="Estrategias" count={data.strategies.length}>
        {bots.length > 0 && <><div className="lab-sub">Bots</div>{bots.map(stratRow)}</>}
        <div className="lab-sub">Ideas y trades</div>
        {ideas.length ? ideas.map(stratRow) : <Empty what="Ninguna todavía"/>}
      </Group>
      <div className="lab-col">
        <Group icon={<Cog size={16}/>} title="Agentes" count={data.agents.length}>
          {data.agentLinksUnavailable && <Empty what="No se pudieron consultar los vínculos de Agentes."/>}
          {data.agents.length ? data.agents.map(a => <Row key={a.id} icon={<Cog size={16}/>} title={a.name} label={'Agente ' + a.name} tip={a.linked ? 'Vinculado en Agentes' : a.schedule} onClick={() => open.agent(a.id)}
            chip={<HealthIcon health={a.runs[0]?.health} emptyLabel={a.linked ? 'Sin corridas publicadas' : undefined}/>} right={whenOf(a.runs[0]?.at)}/>) : !data.agentLinksUnavailable && <Empty what="Ninguno todavía"/>}
        </Group>
        <Group icon={<FileText size={16}/>} title="Archivos" count={data.files.length}>
          {data.files.length ? data.files.map(f => <Row key={f.path} icon={<FileText size={16}/>} title={stem(f.name)} label={'Informe ' + stem(f.name)} right={whenOf(f.modified)} tip={f.name + ' · ' + fullWhen(f.modified)} onClick={() => open.file(f.path)}/>) : <Empty what="Ninguno todavía"/>}
        </Group>
      </div>
    </div>
  </div>;
}

function Chip({ icon, title, label, onClick }: { icon?: React.ReactNode; title: string; label: string; onClick?: () => void }) {
  return onClick ? <button type="button" className="lab-chip" title={title} onClick={onClick}>{icon}{label}</button> : <span className="lab-chip" title={title}>{icon}{label}</span>;
}

export function AgentView({ agent, data, open }: { agent: OverviewAgent; data: Overview; open: Open }) {
  const chat = agent.from_chat ? data.chats.find(c => c.id === agent.from_chat) : undefined;
  const strategy = agent.serves ? data.strategies.find(s => s.id === agent.serves) : undefined;
  const hasHilo = !!(agent.about?.length || chat || strategy);
  return <div className="lab-portada lab-agent">
    <div className="lab-portada-head"><Cog size={20}/><h2>{agent.name}</h2></div>
    {hasHilo && <div className="lab-hilo">
      {agent.about?.map(t => <Chip key={t} title="Sobre" label={t}/>)}
      {chat && <Chip icon={<MessageSquare size={13}/>} title="Salió de este chat" label={chat.title} onClick={open.chat ? () => open.chat!(chat.id) : undefined}/>}
      {strategy && <Chip icon={<Lightbulb size={13}/>} title="Sirve a" label={prettyName(strategy.name || strategy.id)} onClick={() => open.design(strategy.id)}/>}
    </div>}
    <section className="lab-block"><h3>Qué hace</h3>
      <dl>{agent.linked && <><dt>Proyecto</dt><dd>Vinculado en Agentes</dd></>}<dt>Cuándo</dt><dd>{agent.schedule || 'Sin horario publicado'}</dd><dt>Dónde</dt><dd>{RUNS_ON[agent.runs_on] || agent.runs_on}</dd><dt>Estado</dt><dd>{STATUS[agent.status] || agent.status}</dd></dl>
    </section>
    <section className="lab-block"><h3>Corridas</h3>
      {agent.runs.length ? agent.runs.map((r, i) => <div className="lab-row static" key={i}><span className="lab-row-ico"><HealthIcon health={r.health}/></span><span className="lab-row-name">{r.summary || HEALTH[r.health]}</span><span className="lab-row-when" title={fullWhen(r.at)}>{whenOf(r.at)}</span></div>)
        : <Empty what={agent.linked ? 'Sin corridas publicadas' : 'Todavía no corrió'}/>}
    </section>
  </div>;
}

export function LabProyecto({ project, running, onDesign, onResults, onOpenFile, onOpenBoard, onOpenChat, bare, agent: request }: {
  /** Pide abrir la vista de un agente (el asistente); `seq` distingue pedidos repetidos del mismo agente. */ agent?: { id: string; seq: number }; bare?: boolean; onOpenBoard?: (path: string) => void; project: WorkspaceProject; running: boolean; onDesign: (strategy: string) => void; onResults?: (strategy: string) => void; onOpenFile: (path: string) => void; onOpenChat?: (id: string) => void;
}) {
  const filled = (v: Overview): Overview => ({ ...v, agents: v.agents ?? [], strategies: v.strategies ?? [], files: v.files ?? [], boards: v.boards ?? [], chats: v.chats ?? [] });
  const cached = cachedOverview<Overview>(project.id);
  const [data, setData] = useState<Overview | null>(cached ? filled(cached) : null);
  const [error, setError] = useState(false);
  const [agentId, setAgentId] = useState<string | null>(null);
  const linksRevision = useAgentProjectRevision();

  useEffect(() => {
    let active = true;
    setError(false);
    const last = cachedOverview<Overview>(project.id);
    setData(last ? filled(last) : null);  // la última leída al instante; la fresca la reemplaza al llegar
    loadOverview<Overview>(project.id)
      .then(v => { if (active) setData(filled(v)); }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [project.id, running, linksRevision]);
  useEffect(() => setAgentId(null), [project.id]);
  useEffect(() => { if (request) setAgentId(request.id); }, [request?.seq]); // eslint-disable-line react-hooks/exhaustive-deps

  const name = project.label || data?.label || project.id;
  const open: Open = { chat: onOpenChat, design: onDesign, file: onOpenFile, board: onOpenBoard, agent: setAgentId };
  const agent = data && agentId ? data.agents.find(a => a.id === agentId) : undefined;
  return <aside className="lab-mapa lab-proyecto" aria-label="Proyecto">
    {agent && <header className="lab-proyecto-back"><button type="button" onClick={() => setAgentId(null)} aria-label={'Volver a ' + name} title={'Volver a ' + name}><ChevronLeft size={17}/>{name}</button></header>}
    <div className="lab-mapa-design">
      {error && !data && <p className="lab-mapa-empty" role="alert">No se pudo leer el proyecto.</p>}
      {!data && !error && <p className="lab-mapa-empty" role="status">Leyendo…</p>}
      {data && (agent ? <AgentView agent={agent} data={data} open={open}/> : <Portada data={data} name={name} open={open} onResults={onResults} bare={bare}/>)}
    </div>
  </aside>;
}
