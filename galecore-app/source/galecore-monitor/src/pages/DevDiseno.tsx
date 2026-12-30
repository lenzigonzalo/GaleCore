import React, { useEffect, useRef, useState } from 'react';
import { Pencil, Trash2, Copy, Pause } from 'lucide-react';
import { Button } from '../components/common/Button';
import { ContextMenu, MenuButton, MenuItem } from '../components/common/ContextMenu';
import { HelpTip } from '../components/common/HelpTip';
import { RefChip } from '../components/common/RefChip';
import { Segmented } from '../components/common/Segmented';
import { ChoiceChips } from '../components/common/ChoiceChips';
import { Switch } from '../components/common/Switch';
import { Status } from '../components/common/Status';
import { Tag } from '../components/common/Tag';
import { FigureStrip } from '../components/common/FigureStrip';
import { DataTable } from '../components/common/DataTable';
import { fmtAmount, fmtChangePct, fmtPp } from '../utils/formatters';
import { TwoStep } from '../components/trade/TwoStep';
import { AgentFlow, FlowConfig, FlowRun } from './AgentFlow';
import './Agentes.css';
import './DevDiseno.css';

// Muestras del diagrama de Agentes: un nombre largo, varias skills y tres corridas con datos distintos.
const FLOW: FlowConfig = {
  trigger: 'Lun a vie, 16:30 NY', agent: 'Contagio sectorial entre semiconductores y software (nombre largo)', model: 'claude-sonnet-5',
  uses: [{ label: 'contagio-detector', kind: 'Skill' }, { label: 'Cotizaciones de GaleCore', kind: 'Capacidad' }],
  delivery: [{ key: 'historial', label: 'Historial de corridas' }, { key: 'aviso', label: 'Aviso en el monitor' }],
};
const FLOW_RUNS: FlowRun[] = [
  { at: '2026-12-16T21:30:00Z', invoked_by: 'scheduler', model: 'claude-sonnet-5', failed: false, has_report: true, cost: 'US$ 0,12', duration_s: 54 },
  { at: '2026-12-15T21:30:00Z', invoked_by: null, model: null, failed: true, has_report: false },
];
const flowWhen = (iso: string) => new Date(iso).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' });

/**
 * Catálogo vivo de la guía (§11): `/dev/diseno`, sólo en desarrollo, fuera de la navegación y sin sesión ni datos
 * reales. Renderiza los mismos componentes, tokens y formatos de la app; si cambia un componente, cambia su muestra.
 */
const COLORS: [string, string][] = [
  ['--canvas', 'Lienzo'], ['--surface', 'Superficie'], ['--control', 'Control'], ['--elevated', 'Elevado'],
  ['--hover', 'Hover'], ['--pressed', 'Presionado'], ['--separator', 'Separador'], ['--control-border', 'Borde de control'],
  ['--text-1', 'Texto principal'], ['--text-2', 'Texto secundario'], ['--text-3', 'Texto auxiliar'], ['--text-off', 'Deshabilitado'],
  ['--interaction', 'Interacción'], ['--focus', 'Foco'], ['--positive', 'Positivo'], ['--negative', 'Negativo'],
  ['--error', 'Error de sistema'], ['--warning', 'Atención'], ['--info', 'Información'], ['--success', 'Éxito'], ['--series-1', 'Serie 1'],
];
const TEXT_ON = ['--text-1', '--text-2', '--text-3', '--text-off', '--interaction', '--positive', '--negative', '--error', '--warning', '--info', '--success'];
const TYPE: [string, string, string][] = [
  ['--font-figure', 'Cifra dominante', '128.460,25 USD'], ['--font-page', 'Título de vista', 'Cartera'],
  ['--font-indicator', 'Indicador', '+0,68 %'], ['--font-section', 'Título de sección', 'Posiciones abiertas'],
  ['--font-body', 'Lectura', 'El VIX subió con el S&P: más cobertura que pánico.'],
  ['--font-row', 'Fila o control', 'SPY 720 PUT · 19 dic'], ['--font-label', 'Etiqueta', 'Última actualización'],
];

/** Contraste WCAG entre dos colores CSS resueltos (`rgb(...)` o `#rrggbb`). */
function contrast(a: string, b: string): number | null {
  const rgb = (c: string) => {
    const hex = c.match(/^#([0-9a-f]{6})$/i);
    if (hex) return [0, 2, 4].map(i => parseInt(hex[1].slice(i, i + 2), 16));
    const m = c.match(/rgba?\(([^)]+)\)/);
    return m ? m[1].split(',').slice(0, 3).map(Number) : null;
  };
  const lum = (c: number[]) => {
    const [r, g, bl] = c.map(v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const x = rgb(a), y = rgb(b);
  if (!x || !y) return null;
  const [l1, l2] = [lum(x), lum(y)].sort((m, n) => n - m);
  return (l1 + 0.05) / (l2 + 0.05);
}

function useToken(name: string) {
  const [v, setV] = useState('');
  useEffect(() => { setV(getComputedStyle(document.documentElement).getPropertyValue(name).trim()); }, [name]);
  return v;
}

function Swatch({ name, label }: { name: string; label: string }) {
  const value = useToken(name), canvas = useToken('--canvas'), surface = useToken('--surface');
  const isText = TEXT_ON.includes(name);
  const c1 = isText ? contrast(value, canvas) : null, c2 = isText ? contrast(value, surface) : null;
  return <div className="dd-swatch">
    <span className="dd-chip" style={{ background: `var(${name})` }}/>
    <div><strong>{label}</strong><code>{name}</code><small>{value}{c1 && ` · ${c1.toFixed(1)}:1 lienzo · ${c2?.toFixed(1)}:1 superficie`}</small></div>
  </div>;
}

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return <section className="dd-section" id={id}><h2>{title}</h2>{children}</section>;
}

interface Row { id: string; instrumento: string; cuenta: string; cantidad: number; precio: number | null; resultado: number | null; estado: 'ok' | 'warning' | 'off' }
const ROWS: Row[] = [
  { id: 'a', instrumento: 'SPY 720 PUT · 19 dic', cuenta: 'IBKR', cantidad: -2, precio: 4.35, resultado: 182, estado: 'ok' },
  { id: 'b', instrumento: 'NVDA', cuenta: 'IOL', cantidad: 150, precio: 178.42, resultado: -668, estado: 'ok' },
  { id: 'c', instrumento: 'Bono AL30 · cupón con nombre de emisión muy largo para probar el corte', cuenta: 'IOL', cantidad: 120000, precio: null, resultado: null, estado: 'warning' },
  { id: 'd', instrumento: 'QQQ 600 CALL · 16 ene', cuenta: 'Tastytrade', cantidad: 1, precio: 12.9, resultado: 1284460.25, estado: 'off' },
];

export function DevDiseno() {
  const [variant, setVariant] = useState<'auto' | 'manual'>('manual');
  const [picked, setPicked] = useState<string[]>(['Opciones', 'ETF']);
  const [range, setRange] = useState<'5m' | '15m' | '1h' | '1d'>('1h');
  const [on, setOn] = useState(true);
  const [pending, setPending] = useState(false);
  const [sel, setSel] = useState<string | null>('b');
  const [chips, setChips] = useState(['SPY', 'Cuenta IBKR']);
  const [log, setLog] = useState('Ninguna todavía');
  const [ctx, setCtx] = useState<{ x: number; y: number } | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const items: MenuItem[] = [
    { label: 'Renombrar', icon: <Pencil size={16}/>, onSelect: () => setLog('Renombrar') },
    { label: 'Duplicar', icon: <Copy size={16}/>, onSelect: () => setLog('Duplicar'), shortcut: 'Ctrl+D' },
    { label: 'Pausar bot (no abre posiciones nuevas)', icon: <Pause size={16}/>, onSelect: () => setLog('Pausar') },
    { label: 'Sin permiso', onSelect: () => {}, disabled: true },
    'separator',
    { label: 'Eliminar tablero', icon: <Trash2 size={16}/>, danger: true, onSelect: () => setLog('Eliminar') },
  ];
  const toggle = (next: boolean) => { setPending(true); setTimeout(() => { setOn(next); setPending(false); }, 900); };

  return <div className="dd">
    <header className="dd-head">
      <h1>Catálogo de diseño</h1>
      <nav aria-label="Secciones">{['color', 'tipo', 'espacio', 'recursos', 'tabla', 'angosto'].map(s => <a key={s} href={'#' + s}>{s}</a>)}</nav>
    </header>

    <Section id="color" title="Color (§3)">
      <div className="dd-grid">{COLORS.map(([n, l]) => <Swatch key={n} name={n} label={l}/>)}</div>
      <p className="dd-note">Texto informativo ≥ 4,5:1; indicadores y bordes necesarios ≥ 3:1 (§3.3).</p>
    </Section>

    <Section id="tipo" title="Tipografía y cifras (§4)">
      {TYPE.map(([v, l, sample]) => <div key={v} className="dd-type"><small>{l} · <code>{v}</code></small><span style={{ fontSize: `var(${v})` }}>{sample}</span></div>)}
      <div className="dd-type"><small>Cifras tabulares: deben medir lo mismo</small><span className="dd-nums"><span>111,11</span><span>888,88</span></span></div>
      <div className="dd-type"><small>Formatos (§7.2)</small><span>{fmtAmount(128460.25)} · {fmtAmount(-668)} · {fmtChangePct(0.68)} · {fmtChangePct(-2.41)} · {fmtPp(-0.8)} · {fmtAmount(null)}</span></div>
    </Section>

    <Section id="espacio" title="Espacio, radios y superficies (§2.3, §5)">
      <div className="dd-spaces">{[1, 2, 3, 4, 5, 6, 7].map(i => <span key={i}><i style={{ width: `var(--space-${i})` }}/>{`--space-${i}`}</span>)}</div>
      <div className="dd-radii">{['control', 'panel', 'large'].map(r => <span key={r} style={{ borderRadius: `var(--radius-${r})` }}>{`--radius-${r}`}</span>)}</div>
    </Section>

    <Section id="recursos" title="Recursos (§6, §11)">
      <h3>Botón</h3>
      <div className="dd-row">
        <Button variant="primary">Activar Mesa</Button><Button>Configurar</Button><Button variant="destructive">Eliminar</Button>
        <Button variant="ghost">Cancelar</Button><Button variant="primary" pending>Guardando</Button><Button disabled>Sin conexión</Button>
        <Button variant="primary" disabled>Deshabilitado</Button><Button compact>Compacto</Button>
      </div>
      <h3>Menú contextual</h3>
      <div className="dd-row">
        <MenuButton label="Acciones del tablero" items={items}/>
        <div ref={area} className="dd-target" onContextMenu={e => { e.preventDefault(); setCtx({ x: e.clientX, y: e.clientY }); }}>Clic derecho acá</div>
        <span className="dd-log">Última acción: {log}</span>
        <ContextMenu anchor={ctx} items={items} onClose={() => setCtx(null)}/>
      </div>
      <h3>Ayuda contextual</h3>
      <p className="dd-row">Máxima caída <HelpTip term="Máxima caída">Mayor descenso desde un máximo previo hasta un mínimo posterior, en el período elegido. Ej.: de 10.000 a 8.500 USD = −15,00 %.</HelpTip></p>
      <h3>Chip de referencia</h3>
      <div className="dd-row">
        <RefChip kind="instrumento" label="SPY" onOpen={() => setLog('Abrir SPY')}/>
        <RefChip kind="tablero" label="Gamma de SPY por vencimiento" onOpen={() => setLog('Abrir tablero')}/>
        <RefChip kind="estrategia" label="RPF · Disparo por prima real con un nombre bastante largo"/>
        <RefChip kind="cartera" label="Tu cartera" hint="total 20.870,18 USD"/>
        <RefChip kind="dato" label="Brecha CCL · Dólares" onRemove={() => setLog('Quitar dato')}/>
        {chips.map(c => <RefChip key={c} kind={c.startsWith('Cuenta') ? 'cuenta' : 'grafico'} label={c} onRemove={() => setChips(chips.filter(x => x !== c))}/>)}
      </div>
      <h3>Selector segmentado</h3>
      <div className="dd-row">
        <Segmented label="Modo" value={variant} onChange={setVariant} options={[{ value: 'auto', label: 'Auto' }, { value: 'manual', label: 'Manual' }]}/>
        <Segmented label="Intervalo" value={range} onChange={setRange} options={[{ value: '5m', label: '5m' }, { value: '15m', label: '15m' }, { value: '1h', label: '1h' }, { value: '1d', label: '1D', disabled: 'Sin velas diarias para este símbolo' }]}/>
      </div>
      <h3>Selección múltiple</h3>
      <div className="dd-row">
        <ChoiceChips label="Instrumentos" selected={picked} onToggle={(x) => setPicked(picked.includes(x) ? picked.filter(y => y !== x) : [...picked, x])}
          options={['Acciones', 'ETF', 'Opciones', 'Futuros', 'CEDEAR', 'Bonos argentinos', 'ON', 'Treasuries', 'FCI', 'Cauciones', 'Cripto', 'Monedas'].map(l => ({ value: l, label: l, hint: `Qué es ${l}` }))}/>
        <ChoiceChips label="Deshabilitado" selected={['NYSE']} onToggle={() => {}} disabled options={[{ value: 'NYSE', label: 'NYSE' }, { value: 'BYMA', label: 'BYMA' }]}/>
      </div>
      <h3>Interruptor</h3>
      <div className="dd-row">
        <Switch label="Avisos por correo" checked={on} pending={pending} onChange={toggle}/>
        <Switch label="Operar en Live" checked={false} onChange={() => {}} disabledReason="Requiere permiso de owner"/>
      </div>
      <h3>Estado</h3>
      <div className="dd-row">
        <Status tone="ok">Activa</Status><Status tone="running">Corriendo</Status><Status tone="warning">Dato de hace 3 días</Status>
        <Status tone="error">Sin conexión con IBKR</Status><Status tone="info">Rueda cerrada</Status><Status tone="off">En pausa</Status>
      </div>
      <h3>Etiqueta</h3>
      <div className="dd-row">
        <Tag kind="up">Alcista</Tag><Tag kind="down">Bajista</Tag><Tag kind="range">Neutral</Tag><Tag kind="move">Movimiento</Tag>
        <Tag kind="best">Menor pérdida</Tag><Tag kind="limit">Sólo analizar</Tag><Tag kind="order">Abierta</Tag><Tag>Cierre manual</Tag>
      </div>
      <h3>Franja de cifras</h3>
      <FigureStrip label="Cuenta" figures={[
        { label: 'Patrimonio', value: fmtAmount(128460.25), delta: fmtChangePct(0.68) + ' hoy', main: true },
        { label: 'Resultado del día', value: fmtAmount(-668, 'USD', { signed: true }), delta: fmtChangePct(-0.52) },
        { label: 'Efectivo', value: fmtAmount(43676.5) },
        { label: 'Margen usado', missing: 'Tastytrade no informa margen fuera de rueda' },
      ]}/>
    </Section>

    <Section id="tabla" title="Tabla con fila seleccionable">
      <DataTable<Row> label="Posiciones" rows={ROWS} rowKey={r => r.id} selected={sel} onSelect={k => setSel(k)} columns={[
        { key: 'instrumento', header: 'Instrumento' }, { key: 'cuenta', header: 'Cuenta' },
        { key: 'cantidad', header: 'Cantidad', numeric: true, render: r => r.cantidad.toLocaleString('es-AR').replace('-', '−') },
        { key: 'precio', header: 'Precio', numeric: true, render: r => r.precio == null ? null : fmtAmount(r.precio) },
        { key: 'resultado', header: 'Resultado', numeric: true, render: r => r.resultado == null ? null : <span className={r.resultado < 0 ? 'dd-neg' : 'dd-pos'}>{fmtAmount(r.resultado, 'USD', { signed: true })}</span> },
        { key: 'estado', header: 'Estado', render: r => <Status tone={r.estado}>{r.estado === 'ok' ? 'Al día' : r.estado === 'warning' ? 'Sin precio' : 'Cerrada'}</Status> },
      ]}/>
      <h3>Compacta</h3>
      <DataTable<Row> compact label="Posiciones (compacta)" rows={ROWS.slice(0, 2)} rowKey={r => r.id} columns={[
        { key: 'instrumento', header: 'Instrumento' }, { key: 'precio', header: 'Precio', numeric: true, render: r => fmtAmount(r.precio) },
      ]}/>
    </Section>

    <Section id="agente" title="Conexiones de un agente (Agentes, WS-0133)">
      <p>Sólo con lo publicado: lo configurado se marca como tal; lo que la corrida no registra dice «Sin datos».</p>
      <h3>Sin corridas, sin skills publicadas</h3>
      <AgentFlow config={{ ...FLOW, uses: [] }} runs={[]} when={flowWhen}/>
      <h3>Con corridas (elegir en «Ver»: completada con informe, fallida sin origen)</h3>
      <AgentFlow config={FLOW} runs={FLOW_RUNS} when={flowWhen}/>
    </Section>

    <Section id="dos-pasos" title="Confirmar en dos pasos (Trade, WS-0157)">
      <p>«Volver» queda bajo el clic, el que confirma tarda un instante en poder tocarse y Escape cancela.</p>
      <div className="dd-row"><TwoStep label="Enviar orden" confirm="Sí, enviar a 1,45" onConfirm={() => setLog('Enviar orden')}/><span>Última acción: {log}</span></div>
    </Section>

    <Section id="angosto" title="Angosto (360 px)">
      <div className="dd-narrow">
        <FigureStrip figures={[{ label: 'Patrimonio', value: fmtAmount(1284460.25), main: true }, { label: 'Hoy', value: fmtChangePct(-2.41) }]}/>
        <div className="dd-row"><Button variant="primary">Nuevo chat</Button><MenuButton label="Más acciones" items={items}/></div>
        <DataTable<Row> label="Angosta" rows={ROWS} rowKey={r => r.id} columns={[
          { key: 'instrumento', header: 'Instrumento' }, { key: 'resultado', header: 'Resultado', numeric: true, render: r => fmtAmount(r.resultado, 'USD', { signed: true }) },
        ]}/>
      </div>
    </Section>
  </div>;
}
