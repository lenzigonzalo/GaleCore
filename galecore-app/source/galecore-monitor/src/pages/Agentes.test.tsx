import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Agentes } from './Agentes';
import { deleteSpaceItem, fetchSpace, saveSpaceItem, SpaceItem } from '../api/space';
import * as agentsApi from '../api/agents';
import { applyLabAgents, labRequest } from '../api/lab';

jest.mock('../api/space', () => ({ fetchSpace: jest.fn(), saveSpaceItem: jest.fn(), deleteSpaceItem: jest.fn(), clearSpaceCache: jest.fn() }));
jest.mock('../api/lab', () => ({ applyLabAgents: jest.fn(), labRequest: jest.fn() }));
jest.mock('../api/agents', () => ({
  ...jest.requireActual('../api/agents'),
  fetchRuns: jest.fn(),
}));
const api = agentsApi as jest.Mocked<typeof agentsApi>;
jest.mock('../components/settings/Markdown', () => ({ Markdown: ({ text }: { text: string }) => <div>{text}</div> }));

const task = {
  id: 'spy-watch', capability: 'scheduled_report', status: 'active', schedule: 'Días hábiles a las 10:00',
  editable: true, model_editable: true, model: null, model_default: 'sonnet', objective: 'Observar SPY', state: 'CURRENT', runs: 8, findings: 'Resultado publicado por el agente',
  last_run: { at: '2026-10-14T13:00:00Z', result: 'Sin novedades', failed: false, model: 'modelo publicado', invoked_by: 'scheduler' },
};
const item: SpaceItem = { key: task.id, title: 'Mi vigilancia de SPY', kind: 'agent', content: JSON.stringify(task), format: 'json', visibility: 'private', version: 1, owner: 'trader', isOwn: true, updatedAt: '2026-10-14T13:01:00Z' };
const section = (name: string) => screen.getByRole('heading', { name }).closest('section') as HTMLElement;
beforeEach(() => {
  jest.clearAllMocks();
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [item], shared: [] });
  (saveSpaceItem as jest.Mock).mockResolvedValue(undefined);
  (applyLabAgents as jest.Mock).mockResolvedValue({ status: 'accepted' });
  (labRequest as jest.Mock).mockResolvedValue({ projects: [] });
});

test('el diagrama distingue lo configurado de lo que registra la corrida elegida', async () => {
  render(<Agentes />);
  fireEvent.click(await screen.findByRole('button', { name: /Mi vigilancia de SPY/ }));
  const flow = section('Conexiones');
  const node = (text: string) => within(flow).getByText(text).closest('li') as HTMLElement;
  expect(node('Programado')).toHaveClass('run');
  expect(within(node('Mi vigilancia de SPY')).getByText('modelo publicado')).toBeInTheDocument();
  expect(node('Informe o vigilancia')).toHaveClass('config');
  expect(within(flow).getByText('La corrida no registra qué usó')).toBeInTheDocument();
  expect(within(node('Historial de corridas')).getByText('Dejó informe')).toBeInTheDocument();
  fireEvent.change(within(flow).getByRole('combobox'), { target: { value: '' } });
  expect(flow.querySelectorAll('li.run')).toHaveLength(0);
  expect(within(flow).queryByText('La corrida no registra qué usó')).not.toBeInTheDocument();
});

test('sin origen publicado, el disparador de la corrida queda sin datos', async () => {
  const content = { ...task, last_run: { at: '2026-10-14T13:00:00Z', result: 'ERROR', failed: true } };
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [{ ...item, content: JSON.stringify(content) }], shared: [] });
  render(<Agentes />);
  fireEvent.click(await screen.findByRole('button', { name: /Mi vigilancia de SPY/ }));
  const flow = section('Conexiones');
  expect(within(flow).getByText('La corrida no dice quién la disparó')).toBeInTheDocument();
  expect(within(flow).getByText('Programado').closest('li')).toHaveClass('config');
  expect(within(flow).getByText('Sin informe')).toBeInTheDocument();
});

test('abre la tarea, muestra el único resultado publicado y vuelve al listado', async () => {
  render(<Agentes />);
  fireEvent.click(await screen.findByRole('button', { name: /Mi vigilancia de SPY/ }));
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(item.title);
  expect(screen.getByRole('heading', { name: 'Corridas' })).toBeInTheDocument();
  expect(screen.getByText(task.findings)).not.toBeVisible();
  expect(screen.getByText(/8 corridas registradas/)).toHaveTextContent('historial anterior todavía no se publicó');
  expect(screen.queryByText('Al día')).not.toBeInTheDocument();
  expect(within(section('Cuándo corre')).getByText('Días hábiles, 10:00')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Agentes' }));
  expect(screen.getByRole('button', { name: 'Nuevo agente' })).toBeInTheDocument();
});

test('pausar conserva la tarea y escribe un pedido sin fingir que ya se aplicó', async () => {
  render(<Agentes />);
  fireEvent.click(await screen.findByRole('button', { name: /Mi vigilancia de SPY/ }));
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [{ ...item, content: JSON.stringify({ ...task, request: { status: 'paused' } }) }], shared: [] });
  fireEvent.click(screen.getByRole('switch', { name: 'Pausar tarea' }));
  await waitFor(() => expect(saveSpaceItem).toHaveBeenCalledTimes(1));
  const [kind, key, body] = (saveSpaceItem as jest.Mock).mock.calls[0];
  expect([kind, key]).toEqual(['agent', item.key]);
  expect(JSON.parse(body.content)).toMatchObject({ ...task, request: { status: 'paused' } });
  expect(applyLabAgents).not.toHaveBeenCalled();   // BF-0023: una tarea local no la aplica el Lab
  expect(await screen.findByText('Activo · Pausa pendiente')).toBeInTheDocument();
  expect(screen.queryByRole('switch')).not.toBeInTheDocument();
});

test('una pausa fallida queda junto al control y conserva la última corrida', async () => {
  (saveSpaceItem as jest.Mock).mockRejectedValueOnce(new Error('offline'));
  render(<Agentes />);
  fireEvent.click(await screen.findByRole('button', { name: item.title }));
  fireEvent.click(screen.getByRole('switch', { name: 'Pausar tarea' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo pausar el agente');
  expect(screen.getByRole('switch', { name: 'Pausar tarea' })).toBeChecked();
  expect(screen.getByText('Completada')).toBeVisible();
});

test('la lista conserva el resultado de un agente pausado y separa la actividad', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [{ ...item, content: JSON.stringify({ ...task, status: 'paused' }) }] });
  render(<Agentes />);
  const table = await screen.findByRole('table', { name: 'Agentes' });
  expect(within(table).getByText('Sin actividad')).toBeVisible();
  expect(within(table).getByText('Completada')).toBeVisible();
  expect(within(table).getByRole('switch', { name: 'Activar tarea' })).not.toBeChecked();
});

test('el supervisor de SHADOW no aparece entre tus tareas', async () => {
  const sup = { ...item, key: 'supervisor', title: 'supervisor', content: JSON.stringify({ ...task, id: 'supervisor', capability: 'supervisor' }) };
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [item, sup], shared: [] });
  render(<Agentes />);
  expect(await screen.findByRole('button', { name: /Mi vigilancia de SPY/ })).toBeInTheDocument();
  expect(screen.queryByText(/Avisos de estrategias|^supervisor$/)).not.toBeInTheDocument();
});

test('muestra el vacío y permite reintentar una lectura fallida', async () => {
  let fail = true;
  (fetchSpace as jest.Mock).mockImplementation(kind => {
    if (kind === 'agent' && fail) { fail = false; return Promise.reject(new Error('offline')); }
    return Promise.resolve({ items: [], shared: [] });
  });
  render(<Agentes />);
  expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo leer');
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByText('Todavía no tenés agentes')).toBeInTheDocument();
});

test('un resultado viejo conserva el aviso de falta de publicación', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [{ ...item, content: JSON.stringify({ ...task, next_expected_at: '2020-01-01T00:00:00Z' }) }], shared: [] });
  render(<Agentes />);
  fireEvent.click(await screen.findByRole('button', { name: /Mi vigilancia de SPY/ }));
  expect(screen.getByText(/Sin noticias de tu PC desde/)).toBeInTheDocument();
  expect(screen.getByText(task.findings)).not.toBeVisible();
  expect(screen.queryByText(/Próxima:/)).not.toBeInTheDocument();
});

test('el toggle está en la vista general sin abrir una tarea', async () => {
  render(<Agentes />);
  expect(await screen.findByRole('switch', { name: 'Pausar tarea' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Corridas' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('switch', { name: 'Pausar tarea' }));
  await waitFor(() => expect(saveSpaceItem).toHaveBeenCalledTimes(1));
});

test('agrupa por fecha y deja los errores técnicos dentro de cada corrida plegada', async () => {
  const history = [
    { at: '2026-10-14T16:00:00Z', result: 'INCOMPLETE', failed: false, reason: 'output refused: Malformed reference', findings: null },
    { at: '2026-10-14T14:00:00Z', result: 'OK', failed: false, findings: 'Informe de las 14' },
    { at: '2026-10-13T14:00:00Z', result: 'OK', failed: false, findings: 'Informe del día anterior' },
  ];
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [{ ...item, content: JSON.stringify({ ...task, history, history_total: 3 }) }], shared: [] });
  render(<Agentes />);
  fireEvent.click(await screen.findByRole('button', { name: /Mi vigilancia de SPY/ }));
  expect(within(section('Corridas')).getAllByRole('heading', { level: 3 })).toHaveLength(2);
  expect(screen.getByText('Análisis incompleto')).toBeVisible();
  expect(screen.getByText('output refused: Malformed reference')).not.toBeVisible();
  expect(screen.getByText('Informe de las 14')).not.toBeVisible();
  expect(screen.queryByText(task.findings)).not.toBeInTheDocument();
});

test('edita instrucciones y modelo mediante un pedido pendiente, sin cambiar frecuencia ni estado', async () => {
  render(<Agentes />);
  fireEvent.click(await screen.findByRole('button', { name: /Mi vigilancia de SPY/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Qué debe hacer' }), { target: { value: 'Observar QQQ y avisar' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'Modelo' }), { target: { value: 'haiku' } });
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [{ ...item, content: JSON.stringify({ ...task, request: { settings: { objective: 'Observar QQQ y avisar', model: 'haiku' } } }) }], shared: [] });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() => expect(saveSpaceItem).toHaveBeenCalledTimes(1));
  const saved = JSON.parse((saveSpaceItem as jest.Mock).mock.calls[0][2].content);
  expect(saved.request.settings).toEqual({ objective: 'Observar QQQ y avisar', model: 'haiku' });
  expect(saved.schedule).toBe(task.schedule);
  expect(saved.status).toBe('active');
  expect(await screen.findByText('Activo · Cambios pendientes')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Editar' })).toBeDisabled();
});

const fullTask = {
  ...task, schedule_spec: { frequency: 'weekdays', time: '10:00', timezone: 'America/New_York' },
  tools: ['Read', 'Bash(python -B -m galecore_ai.adapters.cli state:*)', 'Bash(python -B -m galecore_ai.adapters.cli kb search:*)'],
  tools_available: ['Read', 'Bash(python -B -m galecore_ai.adapters.cli state:*)', 'Bash(python -B -m galecore_ai.adapters.cli kb search:*)'],
  delivery: ['historial'],
};
const openEditor = async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [{ ...item, content: JSON.stringify(fullTask) }], shared: [] });
  render(<Agentes />);
  fireEvent.click(await screen.findByRole('button', { name: /Mi vigilancia de SPY/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
};
const savedSettings = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() => expect(saveSpaceItem).toHaveBeenCalledTimes(1));
  return JSON.parse((saveSpaceItem as jest.Mock).mock.calls[0][2].content).request.settings;
};

test('cambiar a días elegidos pide la frecuencia con esos días y no deja guardar sin ninguno', async () => {
  await openEditor();
  fireEvent.change(screen.getByRole('combobox', { name: 'Frecuencia' }), { target: { value: 'days' } });
  expect(screen.getByRole('checkbox', { name: 'Lun' })).toBeChecked();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Lun' }));
  expect(screen.getByRole('button', { name: 'Guardar cambios' })).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Mié' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Jue' }));
  const settings = await savedSettings();
  expect(settings.schedule).toEqual({ frequency: 'days', days: ['wed', 'thu'], time: '10:00', timezone: 'America/New_York' });
  expect(settings.tools).toBeUndefined();
  expect(settings.delivery).toBeUndefined();
});

test('quitar una herramienta manda sólo las que quedan; dejar todas no manda nada', async () => {
  await openEditor();
  fireEvent.click(screen.getByRole('checkbox', { name: 'kb search' }));
  const settings = await savedSettings();
  expect(settings.tools).toEqual(['Read', 'Bash(python -B -m galecore_ai.adapters.cli state:*)']);
  expect(settings.schedule).toBeUndefined();
});

test('volver a marcar todas las herramientas manda null (todas las de la skill)', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [{ ...item, content: JSON.stringify({ ...fullTask, tools: ['Read', 'Bash(python -B -m galecore_ai.adapters.cli state:*)'] }) }], shared: [] });
  render(<Agentes />);
  fireEvent.click(await screen.findByRole('button', { name: /Mi vigilancia de SPY/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'kb search' }));
  expect((await savedSettings()).tools).toBeNull();
});

test('pedir el informe en la Biblioteca manda la entrega, y el historial no se puede quitar', async () => {
  await openEditor();
  expect(screen.getByRole('checkbox', { name: 'Historial de corridas' })).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Informe en el proyecto Biblioteca del chat' }));
  expect((await savedSettings()).delivery).toEqual(['historial', 'biblioteca']);
});

test('guardar sin cambiar nada cierra el editor y no escribe ningún pedido', async () => {
  await openEditor();
  fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  expect(await screen.findByRole('button', { name: 'Editar' })).toBeEnabled();
  expect(saveSpaceItem).not.toHaveBeenCalled();
});

test('muestra el método del agente y la última corrida de cada script, o que no hubo', async () => {
  const skill_scripts = { skill: 'revisar-swing-etfs', scripts: [
    { script: 'revision_swing.py', last_run: { at: '2026-11-01T13:00:00Z', ok: false, error: 'Traceback\nTimeout tras 180 s' } },
    { script: 'otro.py', last_run: null },
  ] };
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [{ ...item, content: JSON.stringify({ ...task, skill_scripts }) }], shared: [] });
  render(<Agentes />);
  fireEvent.click(await screen.findByRole('button', { name: /Mi vigilancia de SPY/ }));
  expect(screen.getByText(/Método:/)).toHaveTextContent('Revisar');
  expect(screen.getByText(/revision_swing\.py/)).toHaveTextContent(/Falló.*Timeout tras 180 s/);
  expect(screen.queryByText(/Traceback/)).not.toBeInTheDocument();
  expect(screen.getByText(/otro\.py/)).toHaveTextContent('Sin corridas');
});

// ── WS-0079: agentes en la nube ─────────────────────────────────────────────

const cloud = {
  id: 'Resumen diario', runs_on: 'cloud', capability: 'routine', status: 'active', objective: 'Resumí SPY y VIX',
  schedule: 'todos los días a las 08:00 (America/New_York)', schedule_spec: { frequency: 'daily', time: '08:00', timezone: 'America/New_York' },
  trigger_id: 'trig_1', routine_url: 'https://claude.ai/code/routines/trig_1', model: 'claude-sonnet-5',
};
const cloudItem: SpaceItem = { ...item, key: 'resumen-diario', title: 'Resumen diario', content: JSON.stringify(cloud) };
const run = { id: 'r1', agent_key: 'resumen-diario', origin: 'manual', status: 'ok', summary: 'SPY **sube**', session_url: 'https://claude.ai/code/session_1', created_at: '2026-11-09T13:00:00Z', finished_at: '2026-11-09T13:02:00Z' };

function openCloud(content: object = cloud) {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [{ ...cloudItem, content: JSON.stringify(content) }], shared: [] });
  api.fetchRuns.mockResolvedValue([run as any]);
  render(<Agentes />);
  return screen.findByRole('button', { name: 'Resumen diario' }).then(b => fireEvent.click(b));
}

test('un agente en la nube sin rutina no figura activo: dice «Sin crear» y Reintentar vuelve a pedirlo', async () => {
  const { trigger_id: _t, routine_url: _u, ...uncreated } = cloud;
  await openCloud({ ...uncreated, request_error: 'RemoteTrigger create rechazado' });
  expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  expect(screen.getByText('Sin crear')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  await waitFor(() => expect(saveSpaceItem).toHaveBeenCalled());
  const saved = JSON.parse((saveSpaceItem as jest.Mock).mock.calls[0][2].content);
  expect(saved.status).toBe('active');
  expect(saved.request.status).toBe('active');
  expect(saved.request_error).toBeUndefined();
});

test('WS-0133: después de Reintentar, sin rutina todavía, dice «Creando…» y no «Activo»', async () => {
  const { trigger_id: _t, routine_url: _u, ...uncreated } = cloud;
  const at = '2026-12-16T13:00:00Z';
  await openCloud({ ...uncreated, status: 'active', request: { status: 'active', at, approved_at: at } });
  expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  expect(screen.getByText('Creando…')).toBeInTheDocument();
  expect(screen.getByText(/Creando la rutina\. Se aplica en uno o dos minutos/)).toBeInTheDocument();
});

test('Nuevo agente pide nombre, qué hace y cuándo, y escribe la pieza en la nube con su pedido de alta', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [], shared: [] });
  render(<Agentes />);
  fireEvent.click(await screen.findByRole('button', { name: 'Nuevo agente' }));
  expect(screen.queryByLabelText('Partir de una plantilla')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Modelo')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Crear' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Resumen diario' } });
  fireEvent.change(screen.getByLabelText('Qué hace'), { target: { value: 'Resumí SPY y VIX' } });
  fireEvent.change(screen.getByLabelText('Hora'), { target: { value: '08:00' } });
  fireEvent.click(screen.getByRole('button', { name: 'Crear' }));
  await waitFor(() => expect(saveSpaceItem).toHaveBeenCalledTimes(1));
  const [kind, key, body] = (saveSpaceItem as jest.Mock).mock.calls[0];
  expect([kind, key, body.title]).toEqual(['agent', 'resumen-diario', 'Resumen diario']);
  const piece = JSON.parse(body.content);
  expect(piece).toMatchObject({ id: 'Resumen diario', runs_on: 'cloud', capability: 'routine', status: 'pending', objective: 'Resumí SPY y VIX', trigger_id: null });
  expect(piece.schedule_spec).toEqual({ frequency: 'daily', time: '08:00', timezone: 'America/New_York' });
  expect(piece.request.create).toEqual({ id: 'Resumen diario', objective: 'Resumí SPY y VIX', schedule_spec: piece.schedule_spec });
  expect(typeof piece.request.at).toBe('string');
  expect(piece.request.approved_at).toBe(piece.request.at);   // WS-0133: el clic en Crear es la aprobación
  expect(applyLabAgents).toHaveBeenCalledTimes(1);   // BF-0023: el Lab ya no sondea; se le avisa del pedido
});

test('BF-0036: a los 20 s le vuelve a avisar al Lab, así un aviso perdido no deja el pedido colgado', async () => {
  jest.useFakeTimers();
  try {
    await openCloud();
    await screen.findByText('Completada');
    fireEvent.click(screen.getByRole('button', { name: 'Ejecutar' }));
    await waitFor(() => expect(applyLabAgents).toHaveBeenCalledTimes(1));
    act(() => { jest.advanceTimersByTime(20_000); });
    expect(applyLabAgents).toHaveBeenCalledTimes(2);
    act(() => { jest.advanceTimersByTime(70_000); });
    expect(applyLabAgents).toHaveBeenCalledTimes(2);   // a los 90 s sólo recarga
  } finally { jest.useRealTimers(); }
});

test('BF-0036: mientras un pedido aprobado se aplica, la lista se relee sola cada 15 s y deja de hacerlo al aplicarse', async () => {
  jest.useFakeTimers();
  try {
    const at = new Date().toISOString();
    const creating = { ...cloud, status: 'pending', trigger_id: null, request: { create: { id: 'Resumen diario' }, at, approved_at: at } };
    (fetchSpace as jest.Mock).mockResolvedValue({ items: [{ ...cloudItem, content: JSON.stringify(creating) }], shared: [] });
    render(<Agentes />);
    expect(await screen.findByText('Creando…')).toBeInTheDocument();
    const reads = () => (fetchSpace as jest.Mock).mock.calls.filter(c => c[0] === 'agent').length;
    const before = reads();
    (fetchSpace as jest.Mock).mockResolvedValue({ items: [cloudItem], shared: [] });   // el Lab ya la creó
    await act(async () => { jest.advanceTimersByTime(15_000); });
    await waitFor(() => expect(screen.queryByText('Creando…')).not.toBeInTheDocument());
    const after = reads();
    expect(after).toBe(before + 1);
    await act(async () => { jest.advanceTimersByTime(60_000); });
    expect(reads()).toBe(after);                                    // sin pedidos en curso, no relee
  } finally { jest.useRealTimers(); }
});

test('WS-0133: cada clic sobre un agente en la nube deja su pedido aprobado', async () => {
  await openCloud();
  await screen.findByText('Completada');
  fireEvent.click(screen.getByRole('button', { name: 'Ejecutar' }));
  await waitFor(() => expect(saveSpaceItem).toHaveBeenCalledTimes(1));
  const run = JSON.parse((saveSpaceItem as jest.Mock).mock.calls[0][2].content).request;
  expect(run.approved_at).toBe(run.at);
});

test('WS-0133: lo pedido desde el chat espera tu aprobación; Aprobar lo aprueba tal cual y avisa al Lab', async () => {
  const at = '2026-12-15T13:00:00Z';
  const fromChat = { ...cloud, status: 'pending', trigger_id: null, request: { create: { id: 'Resumen diario' }, at }, request_error: 'viejo' };
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [{ ...cloudItem, content: JSON.stringify(fromChat) }], shared: [] });
  render(<Agentes />);
  expect(await screen.findByText('Espera tu aprobación')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Aprobar todos/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Aprobar' }));
  await waitFor(() => expect(saveSpaceItem).toHaveBeenCalledTimes(1));
  const saved = JSON.parse((saveSpaceItem as jest.Mock).mock.calls[0][2].content);
  expect(saved.request).toEqual({ create: { id: 'Resumen diario' }, at, approved_at: at });
  expect(saved.request_error).toBeUndefined();
  expect(applyLabAgents).toHaveBeenCalledTimes(1);
});

test('WS-0133: el detalle dice qué se aprueba; una pausa del chat no espera nada; varios se aprueban juntos', async () => {
  const at = '2026-12-15T13:00:00Z';
  await openCloud({ ...cloud, request: { settings: {}, at } });
  expect(screen.getByText('Espera tu aprobación para reescribir su rutina con la clave nueva de agentes. Corre con tu cuenta de claude.ai.')).toBeInTheDocument();
  cleanup();
  await openCloud({ ...cloud, status: 'paused', request: { status: 'paused', at } });
  expect(screen.queryByText(/Espera tu aprobación/)).not.toBeInTheDocument();
  cleanup();
  (saveSpaceItem as jest.Mock).mockClear();
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [
    { ...cloudItem, content: JSON.stringify({ ...cloud, request: { settings: {}, at } }) },
    { ...cloudItem, key: 'otro', title: 'Otro', content: JSON.stringify({ ...cloud, id: 'Otro', request: { status: 'active', at } }) },
  ], shared: [] });
  render(<Agentes />);
  fireEvent.click(await screen.findByRole('button', { name: 'Aprobar todos (2)' }));
  await waitFor(() => expect(saveSpaceItem).toHaveBeenCalledTimes(2));
  expect((saveSpaceItem as jest.Mock).mock.calls.map(c => JSON.parse(c[2].content).request.approved_at)).toEqual([at, at]);
});

test('un agente que se está creando se ve como «Creando…»', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [{ ...cloudItem, content: JSON.stringify({ ...cloud, status: 'pending', trigger_id: null, request: { create: {}, at: '2026-11-09T13:00:00Z' } }) }], shared: [] });
  render(<Agentes />);
  expect(await screen.findByRole('button', { name: 'Resumen diario' })).toBeInTheDocument();
  expect(screen.getAllByText('Creando…').length).toBeGreaterThan(0);
});

test('el detalle de un agente en la nube muestra sus corridas del back, con resumen y link a la sesión', async () => {
  await openCloud();
  expect(await screen.findByText('Completada')).toBeInTheDocument();
  expect(api.fetchRuns).toHaveBeenCalledWith('resumen-diario');
  expect(screen.getByText('SPY **sube**')).not.toBeVisible();
  expect(screen.getByRole('link', { name: /Ver la sesión/ })).toHaveAttribute('href', 'https://claude.ai/code/session_1');
  expect(within(section('Corridas')).getByText('Manual')).toBeInTheDocument();
});

test('una corrida pedida que no reportó se ve como «No reportó»', async () => {
  await openCloud();
  api.fetchRuns.mockResolvedValue([{ ...run, status: 'no_report', summary: null } as any]);
  fireEvent.click(screen.getByRole('button', { name: 'Agentes' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Resumen diario' }));
  expect(await screen.findByText('No reportó')).toBeInTheDocument();
  expect(screen.getByText('La corrida no reportó su resultado.')).toBeInTheDocument();
});

test('Ejecutar siempre escribe request.run para el Lab', async () => {
  await openCloud();
  await screen.findByText('Completada');
  fireEvent.click(screen.getByRole('button', { name: 'Ejecutar' }));
  await waitFor(() => expect(saveSpaceItem).toHaveBeenCalledTimes(1));
  expect(JSON.parse((saveSpaceItem as jest.Mock).mock.calls[0][2].content)).toMatchObject({ ...cloud, request: { run: true } });
  expect(await screen.findByText('Ejecución pedida: arranca en uno o dos minutos.')).toBeInTheDocument();
});

test('editar instrucciones y horario escribe request.settings con sólo esos campos', async () => {
  await openCloud();
  fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Qué hace' }), { target: { value: 'Resumí QQQ' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'Frecuencia' }), { target: { value: 'weekdays' } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() => expect(saveSpaceItem).toHaveBeenCalledTimes(1));
  const saved = JSON.parse((saveSpaceItem as jest.Mock).mock.calls[0][2].content);
  expect(saved.request.settings).toEqual({ objective: 'Resumí QQQ', schedule_spec: { frequency: 'weekdays', time: '08:00', timezone: 'America/New_York' } });
  expect(saved.status).toBe('active');
});

test('pausar un agente en la nube escribe el status directo y deja el pedido para apagar la rutina', async () => {
  await openCloud({ ...cloud, request: { status: 'active', at: '2026-11-09T13:00:00Z' } });
  expect(screen.queryByText('Pausando…')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('switch', { name: 'Pausar tarea' }));
  await waitFor(() => expect(saveSpaceItem).toHaveBeenCalledTimes(1));
  const saved = JSON.parse((saveSpaceItem as jest.Mock).mock.calls[0][2].content);
  expect(saved.status).toBe('paused');
  expect(saved.request.status).toBe('paused');
  expect(saved.request.approved_at).toBe(saved.request.at);    // WS-0133: el clic aprueba
});

test('WS-0133: un pedido de estado aprobado no muestra «Cambios enviados»', async () => {
  const at = '2026-12-15T13:00:00Z';
  await openCloud({ ...cloud, status: 'paused', request: { status: 'paused', at, approved_at: at } });
  expect(screen.queryByText(/Cambios enviados/)).not.toBeInTheDocument();
});

test('el detalle de Agentes conserva el acceso a las corridas sin el enlace a configurar la rutina', async () => {
  await openCloud();
  expect(screen.queryByRole('link', { name: 'Abrir la rutina en claude.ai' })).not.toBeInTheDocument();
  expect(screen.queryByText(/Ejecutar sin PC/)).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Token de la rutina')).not.toBeInTheDocument();
});

test('la ayuda explica qué es un agente, cómo crearlo y los tres pasos de primera vez, sin claves ni variables', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [], shared: [] });
  render(<Agentes />);
  fireEvent.click(await screen.findByRole('button', { name: 'Ayuda' }));
  expect(screen.getByRole('heading', { name: 'Qué es un agente' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Cómo crear uno' })).toBeInTheDocument();
  expect(screen.getByText(/creame un agente que de lunes a viernes a las 9 me resuma el mercado/)).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Primera vez' })).toBeInTheDocument();
  expect(screen.getAllByRole('listitem')).toHaveLength(3);
  expect(screen.getByText(/pegalo en el chat/)).toBeInTheDocument();
  const link = screen.getByRole('link', { name: /Abrir claude.ai/ });
  expect(link).toHaveAttribute('href', 'https://claude.ai/code');
  expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
  expect(screen.queryByText(/GALECORE_/)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /clave/i })).not.toBeInTheDocument();
});

test('en la ayuda, Copiar copia el dominio de la API', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [], shared: [] });
  process.env.REACT_APP_API_BASE_URL = 'https://api.galecore.test';
  const writeText = jest.fn().mockResolvedValue(undefined);
  Object.assign(navigator, { clipboard: { writeText } });
  render(<Agentes />);
  fireEvent.click(await screen.findByRole('button', { name: 'Ayuda' }));
  expect(screen.getByText('api.galecore.test')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Copiar/ }));
  expect(await screen.findByRole('button', { name: 'Copiada' })).toBeInTheDocument();
  expect(writeText).toHaveBeenCalledWith('api.galecore.test');
});

test('si el portapapeles falla, Copiar pide copiar a mano', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [], shared: [] });
  process.env.REACT_APP_API_BASE_URL = 'https://api.galecore.test';
  Object.assign(navigator, { clipboard: { writeText: jest.fn().mockRejectedValue(new Error('no')) } });
  render(<Agentes />);
  fireEvent.click(await screen.findByRole('button', { name: 'Ayuda' }));
  fireEvent.click(screen.getByRole('button', { name: /Copiar/ }));
  expect(await screen.findByText('Seleccionala y copiala a mano')).toBeInTheDocument();
});

test('las tareas de la PC siguen en la lista junto a los agentes en la nube', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [item, cloudItem], shared: [] });
  render(<Agentes />);
  expect(await screen.findByRole('button', { name: /Mi vigilancia de SPY/ })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Resumen diario' })).toBeInTheDocument();
});

test('borrar un agente con rutina pide confirmación y escribe request.delete', async () => {
  await openCloud();
  fireEvent.click(screen.getByRole('button', { name: 'Borrar' }));
  expect(screen.getByRole('dialog')).toHaveTextContent('Se pausa la rutina en claude.ai y el agente sale de la lista.');
  expect(saveSpaceItem).not.toHaveBeenCalled();
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Borrar' }));
  await waitFor(() => expect(saveSpaceItem).toHaveBeenCalledTimes(1));
  const saved = JSON.parse((saveSpaceItem as jest.Mock).mock.calls[0][2].content);
  expect(saved.request).toMatchObject({ delete: true });
  expect(saved.request.approved_at).toBe(saved.request.at);
  expect(saved.status).toBe('cancelled');                // BF-0036: sale de la lista al instante
  expect(applyLabAgents).toHaveBeenCalledTimes(1);
  expect(deleteSpaceItem).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Ejecutar' })).not.toBeInTheDocument());   // volvió a la lista
});

test('borrar un agente sin rutina borra la pieza directo y con delete pedido muestra Borrando', async () => {
  await openCloud({ ...cloud, status: 'pending', trigger_id: null, routine_url: null });
  fireEvent.click(screen.getByRole('button', { name: 'Borrar' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Borrar' }));
  await waitFor(() => expect(deleteSpaceItem).toHaveBeenCalledWith('agent', 'resumen-diario'));
  expect(saveSpaceItem).not.toHaveBeenCalled();
});

test('con el borrado pedido se avisa y no se ofrece Borrar', async () => {
  await openCloud({ ...cloud, request: { delete: true, at: '2026-11-09T13:00:00Z', approved_at: '2026-11-09T13:00:00Z' } });
  expect(screen.getByRole('status')).toHaveTextContent('Borrando… En claude.ai la rutina queda apagada; desde ahí se puede borrar.');
  expect(screen.queryByRole('button', { name: 'Borrar' })).toBeNull();
});

// ── WS-0099: agente que corre una skill y «cada 1 h en rueda» ──────────────────

const skillFiles = { 'SKILL.md': '---\nname: Cierre\ndescription: Cómo cerró SPY\n---\n', 'scripts/cierre.py': 'print(1)', 'scripts/otro.py': 'print(2)' };
const skillItem = (key: string, title: string, own: boolean, format: 'json' | 'markdown' = 'json', content = JSON.stringify({ format: 'skill-folder/1', files: skillFiles })): SpaceItem =>
  ({ ...item, key, title, kind: 'skill', format, content, isOwn: own });

const openPicker = () => fireEvent.click(screen.getByRole('button', { name: 'Añadir skill' }));

test('Nuevo agente: «Añadir skill» abre el selector con buscador, marcas, elegir dos y confirmar; ✕ quita una', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({
    items: [skillItem('cierre', 'Cierre de SPY', true), skillItem('texto', 'Sólo texto', true, 'markdown', '# hola\nExplica el texto')],
    shared: [skillItem('ajena', 'Compartida', false)],
  });
  render(<Agentes />);
  fireEvent.click(await screen.findByRole('button', { name: 'Nuevo agente' }));
  const group = screen.getByRole('group', { name: 'Skills' });
  expect(within(group).queryByRole('list')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Cierre SPY' } });
  fireEvent.change(screen.getByLabelText('Qué hace'), { target: { value: 'Decí cómo cerró' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'Frecuencia' }), { target: { value: 'market_hours' } });
  openPicker();
  const picker = screen.getByRole('dialog', { name: 'Añadir skill' });
  expect(within(picker).getAllByRole('checkbox')).toHaveLength(3);
  expect(within(picker).getAllByText('Cómo cerró SPY')).toHaveLength(2);
  expect(within(picker).getByText('Explica el texto')).toBeInTheDocument();
  expect(within(picker).getAllByText('Con cálculo')).toHaveLength(2);
  expect(within(picker).getAllByText('Compartida', { selector: 'em' })).toHaveLength(1);
  fireEvent.change(within(picker).getByLabelText('Buscar skill'), { target: { value: 'texto' } });
  expect(within(picker).getAllByRole('checkbox').map(c => c.getAttribute('aria-label'))).toEqual(['Sólo texto']);
  fireEvent.change(within(picker).getByLabelText('Buscar skill'), { target: { value: '' } });
  fireEvent.click(within(picker).getByRole('checkbox', { name: 'Cierre de SPY' }));
  fireEvent.click(within(picker).getByRole('checkbox', { name: 'Compartida' }));
  fireEvent.click(within(picker).getByRole('button', { name: 'Añadir (2)' }));
  expect(screen.queryByRole('dialog', { name: 'Añadir skill' })).not.toBeInTheDocument();
  expect(within(group).getAllByRole('listitem')).toHaveLength(2);
  fireEvent.click(within(group).getByRole('button', { name: 'Quitar Compartida' }));
  expect(within(group).getAllByRole('listitem')).toHaveLength(1);
  openPicker();
  expect(within(screen.getByRole('dialog', { name: 'Añadir skill' })).queryByRole('checkbox', { name: 'Cierre de SPY' })).not.toBeInTheDocument();
  fireEvent.keyDown(screen.getByRole('dialog', { name: 'Añadir skill' }), { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: 'Añadir skill' })).not.toBeInTheDocument();
  expect(screen.getByRole('dialog', { name: 'Nuevo agente' })).toBeInTheDocument();
  openPicker();
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Añadir skill' })).getByRole('checkbox', { name: 'Compartida' }));
  fireEvent.click(screen.getByRole('button', { name: 'Añadir (1)' }));
  fireEvent.click(screen.getByRole('button', { name: 'Crear' }));
  await waitFor(() => expect(saveSpaceItem).toHaveBeenCalledTimes(1));
  const piece = JSON.parse((saveSpaceItem as jest.Mock).mock.calls[0][2].content);
  expect(piece.schedule_spec).toEqual({ frequency: 'market_hours', minutes: 60, timezone: 'America/New_York' });
  expect(piece.skills).toEqual(['cierre', 'ajena']);
  expect(piece.request.create).toMatchObject({ skills: ['cierre', 'ajena'], schedule_spec: piece.schedule_spec });
  expect(piece.schedule).toBe('Cada 1 h en rueda, L–V 9:30–16:00 NY');
});

test('no se pueden elegir más de 5 skills', async () => {
  const many = Array.from({ length: 7 }, (_, n) => skillItem(`s${n}`, `Skill ${n}`, true));
  (fetchSpace as jest.Mock).mockResolvedValue({ items: many, shared: [] });
  render(<Agentes />);
  fireEvent.click(await screen.findByRole('button', { name: 'Nuevo agente' }));
  openPicker();
  const picker = screen.getByRole('dialog', { name: 'Añadir skill' });
  for (let n = 0; n < 5; n++) fireEvent.click(within(picker).getByRole('checkbox', { name: `Skill ${n}` }));
  expect(within(picker).getByRole('checkbox', { name: 'Skill 5' })).toBeDisabled();
  expect(within(picker).getByRole('button', { name: 'Añadir (5, máximo 5)' })).toBeInTheDocument();
  fireEvent.click(within(picker).getByRole('button', { name: /^Añadir/ }));
  expect(within(screen.getByRole('group', { name: 'Skills' })).getAllByRole('listitem')).toHaveLength(5);
  expect(screen.getByRole('button', { name: 'Añadir skill' })).toBeDisabled();
});

test('la tarjeta lista las skills y editar las cambia o las quita con request.settings', async () => {
  const content = { ...cloud, skills: ['cierre', 'texto'], schedule_spec: { frequency: 'market_hours', minutes: 60, timezone: 'America/New_York' }, schedule: 'cada 60 minutos en horario de mercado (L–V 09:30–16:00 Nueva York)' };
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [{ ...cloudItem, content: JSON.stringify(content) }, skillItem('cierre', 'Cierre de SPY', true), skillItem('texto', 'Sólo texto', true, 'markdown', '# hola')], shared: [] });
  api.fetchRuns.mockResolvedValue([]);
  render(<Agentes />);
  fireEvent.click(await screen.findByRole('button', { name: 'Resumen diario' }));
  expect(screen.getByText('Skills: Cierre de SPY, Sólo texto')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
  expect(screen.getByRole('combobox', { name: 'Frecuencia' })).toHaveValue('market_hours');
  fireEvent.click(screen.getByRole('button', { name: 'Quitar Sólo texto' }));
  fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() => expect(saveSpaceItem).toHaveBeenCalledTimes(1));
  const saved = JSON.parse((saveSpaceItem as jest.Mock).mock.calls[0][2].content);
  expect(saved.request.settings).toEqual({ skills: ['cierre'] });
});

const salida = { evaluado_en: '2026-11-10T15:00:00Z', calidad: 'completa', valores: { spy: 600.5, cruce_oculto: { x: 1 } },
  condiciones: [{ nombre: 'Ruptura', estado: 'cumplida' }, { nombre: 'Piso', estado: 'pendiente' }, { nombre: 'Soporte', estado: 'fallida' }], cambios: ['Subió la ruptura'], secreto: 'no se muestra' };
const goodRun = { id: 'r1', agent_key: 'resumen-diario', origin: 'schedule', status: 'ok', summary: 'listo', created_at: '2026-11-10T15:05:00Z', finished_at: '2026-11-10T15:05:00Z',
  result: { corridas: [{ skill: 'cierre', script: 'cierre.py', version: 2, ok: true, error: null, salida }, { skill: 'texto', script: 'otro.py', version: 1, ok: true, error: null, salida: { valores: { vix: 15 } } }] } } as any;

async function openWithSkills(runs: any[]) {
  const content = { ...cloud, skills: ['cierre', 'texto'] };
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [{ ...cloudItem, content: JSON.stringify(content) }, skillItem('cierre', 'Cierre de SPY', true), skillItem('texto', 'Otra', true)], shared: [] });
  api.fetchRuns.mockResolvedValue(runs);
  render(<Agentes />);
  fireEvent.click(await screen.findByRole('button', { name: 'Resumen diario' }));
}

test('Último resultado muestra un bloque por corrida, con tablas y condiciones, sin claves desconocidas', async () => {
  await openWithSkills([goodRun]);
  const section = (await screen.findByRole('heading', { name: 'Último resultado' })).closest('section') as HTMLElement;
  expect(within(section).getByRole('heading', { name: 'Cierre de SPY · cierre.py' })).toBeInTheDocument();
  expect(within(section).getByRole('heading', { name: 'Otra · otro.py' })).toBeInTheDocument();
  expect(within(section).getByText('Datos: completa')).toBeInTheDocument();
  expect(within(section).getByRole('rowheader', { name: 'spy' })).toBeInTheDocument();
  expect(within(section).getByText('Cumplida')).toBeInTheDocument();
  expect(within(section).getByText('Pendiente')).toBeInTheDocument();
  expect(within(section).getByText('Fallida')).toBeInTheDocument();
  expect(within(section).getByText('Subió la ruptura')).toBeInTheDocument();
  expect(section.textContent).not.toContain('secreto');
  expect(section.textContent).not.toContain('cruce');
});

test('con la última corrida fallida dice Sin evaluar y deja la última buena debajo', async () => {
  const bad = { id: 'r2', agent_key: 'resumen-diario', origin: 'schedule', status: 'error', summary: 'Sin evaluar: cierre/cierre.py: boom', created_at: '2026-11-10T16:05:00Z',
    result: { corridas: [{ skill: 'cierre', script: 'cierre.py', version: 2, ok: false, error: 'boom', salida: null }] } } as any;
  await openWithSkills([bad, goodRun]);
  const section = (await screen.findByRole('heading', { name: 'Último resultado' })).closest('section') as HTMLElement;
  expect(within(section).getByText('Sin evaluar').parentElement).toHaveTextContent('Sin evaluar · boom');
  expect(within(section).getByRole('heading', { name: /Última corrida buena/ })).toBeInTheDocument();
  expect(within(section).getByRole('heading', { name: 'Cierre de SPY · cierre.py' })).toBeInTheDocument();
});

test('las tareas de la PC no ofrecen «Cada 1 h en rueda»; los agentes en la nube sí', async () => {
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [{ ...item, content: JSON.stringify({ ...task, schedule_spec: { frequency: 'daily', time: '10:00', timezone: 'America/New_York' } }) }], shared: [] });
  render(<Agentes />);
  fireEvent.click(await screen.findByRole('button', { name: /Mi vigilancia de SPY/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
  expect(within(screen.getByRole('combobox', { name: 'Frecuencia' })).queryByRole('option', { name: 'Cada 1 h en rueda' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Agentes' }));
  fireEvent.click(screen.getByRole('button', { name: 'Nuevo agente' }));
  expect(within(screen.getByRole('combobox', { name: 'Frecuencia' })).getByRole('option', { name: 'Cada 1 h en rueda' })).toBeInTheDocument();
});

test('pide agentes, skills y preferencias por tipo, sin descargar todo el espacio', async () => {
  render(<Agentes />);
  await screen.findByRole('button', { name: /Mi vigilancia de SPY/ });
  const kinds = (fetchSpace as jest.Mock).mock.calls.map(c => c[0]).sort();
  expect(kinds).toEqual(['agent', 'preference', 'skill']);
});

test('vincula y abre un proyecto sin cambiar el agente ni pedir una corrida', async () => {
  Object.defineProperty(window, 'crypto', { configurable: true, value: { subtle: { digest: jest.fn().mockResolvedValue(new Uint8Array(32).buffer) } } });
  (labRequest as jest.Mock).mockResolvedValue({ projects: [{ id: 'mercado', label: 'Proyecto de mercado' }] });
  const onOpenProject = jest.fn();
  render(<Agentes onOpenProject={onOpenProject} />);
  fireEvent.click(await screen.findByRole('button', { name: item.title }));
  const schedule = screen.getByRole('heading', { name: 'Cuándo corre' });
  const runs = screen.getByRole('heading', { name: 'Corridas' });
  expect(schedule.compareDocumentPosition(runs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Vincular proyecto' }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Proyecto vinculado' }), { target: { value: 'mercado' } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar proyecto' }));
  const link = await screen.findByRole('button', { name: 'Proyecto de mercado' });
  expect(saveSpaceItem).toHaveBeenCalledWith('preference', expect.stringMatching(/^agent-project-/), expect.objectContaining({
    content: JSON.stringify({ agentKey: item.key, projectId: 'mercado' }), visibility: 'private',
  }));
  fireEvent.click(link);
  expect(onOpenProject).toHaveBeenCalledWith('mercado');
  expect(applyLabAgents).not.toHaveBeenCalled();
});

test('un vínculo guardado a un proyecto inaccesible no ofrece abrirlo y se puede quitar', async () => {
  const link: SpaceItem = { ...item, kind: 'preference', key: 'agent-project-existing', content: JSON.stringify({ agentKey: item.key, projectId: 'archivado' }) };
  (fetchSpace as jest.Mock).mockImplementation(kind => Promise.resolve({ items: kind === 'preference' ? [link] : [item] }));
  render(<Agentes onOpenProject={jest.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: item.title }));
  expect(await screen.findByText('Proyecto no disponible')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Cambiar proyecto' }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Proyecto vinculado' }), { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar proyecto' }));
  expect(await screen.findByText('Sin proyecto vinculado')).toBeVisible();
  expect(deleteSpaceItem).toHaveBeenCalledWith('preference', link.key);
});

test('muestra el error de una capacidad que ya no existe', async () => {
  const gone = { ...task, capability_error: 'La capacidad market_watch ya no existe' };
  (fetchSpace as jest.Mock).mockResolvedValue({ items: [{ ...item, content: JSON.stringify(gone) }], shared: [] });
  render(<Agentes />);
  fireEvent.click(await screen.findByRole('button', { name: /Mi vigilancia de SPY/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent('La capacidad market_watch ya no existe');
});

// BF-0036: casos de la captura del owner (16/12): activo sin datos, dos pausados con error viejo, propósito como clave.
describe('BF-0036 · lista, estados y errores', () => {
  const at = '2026-12-16T13:00:00Z';
  const mixed = [
    { ...cloud, id: 'Prueba BF-0036' },
    { ...cloud, id: 'Contagio sectorial', status: 'paused', objective: 'contagio-detector',
      request_error: 'RemoteTrigger update rechazado: requiere aprobación del usuario (crear/cambiar/correr rutinas en la cuenta de claude.ai)' },
    { ...cloud, id: 'NVDA cada hora', status: 'paused', objective: 'nvda-recuperacion',
      request_error: 'El Lab no pudo aplicar el pedido; revisá el login de Claude en el Lab y volvé a pedirlo.', request_error_at: at,
      failed_request: { status: 'paused' } },
  ];
  const keyed = (c: any) => ({ ...cloudItem, key: c.id.toLowerCase().replace(/\W+/g, '-'), title: c.id, content: JSON.stringify(c) });
  const open = (list = mixed, runs: any = []) => {
    (fetchSpace as jest.Mock).mockResolvedValue({ items: list.map(keyed), shared: [] });
    api.fetchRuns.mockImplementation(async () => { if (runs instanceof Error) throw runs; return runs; });
    render(<Agentes />);
    return screen.findByRole('table', { name: 'Agentes' });
  };

  test('la lista no vuelca el error en la columna: una línea corta que lleva al detalle, y el detalle técnico queda sanitizado', async () => {
    const table = await open();
    expect(within(table).queryByText(/RemoteTrigger|Claude en el Lab/)).not.toBeInTheDocument();
    const notices = within(table).getAllByRole('button', { name: 'No se aplicó el último pedido' });
    expect(notices).toHaveLength(2);
    fireEvent.click(notices[0]);
    const alert = await screen.findByRole('alert');
    // un error anterior sin el pedido guardado no se atribuye a una operación ni ofrece repetir nada
    expect(alert).toHaveTextContent('No se pudo aplicar el último pedido.');
    expect(alert).toHaveTextContent('Falló antes (sin fecha guardada)');
    expect(alert.textContent).not.toMatch(/apagar la rutina/);
    expect(within(alert).getByText('Detalle técnico')).toBeInTheDocument();
    expect(within(alert).queryByRole('button')).not.toBeInTheDocument();
  });

  test('un error con fecha dice cuándo fue; repetir una pausa fallida pausa de nuevo y no activa nada', async () => {
    await open();
    fireEvent.click((await screen.findAllByRole('button', { name: 'No se aplicó el último pedido' }))[1]);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Falló .*16\/12/);
    expect(screen.getByRole('alert')).toHaveTextContent('Quedó en pausa en GaleCore, pero no se pudo apagar la rutina en claude.ai.');
    fireEvent.click(screen.getByRole('button', { name: 'Volver a pausar la rutina' }));
    await waitFor(() => expect(saveSpaceItem).toHaveBeenCalled());
    const saved = JSON.parse((saveSpaceItem as jest.Mock).mock.calls[0][2].content);
    expect(saved.status).toBe('paused');
    expect(saved.request.status).toBe('paused');
    expect(saved.request_error).toBeUndefined();
    expect(saved.request_error_at).toBeUndefined();
    expect(saved.failed_request).toBeUndefined();
  });

  test.each([
    ['una edición', { settings: { objective: 'Nuevo texto' } }, 'No se aplicaron los cambios a la rutina.', 'Volver a enviar los cambios'],
    ['una ejecución', { run: true }, 'No se pudo ejecutar el agente.', 'Volver a ejecutar'],
    ['una baja', { delete: true }, 'No se pudo borrar el agente.', 'Volver a pedir el borrado'],
    ['una activación', { status: 'active' }, 'No se pudo activar la rutina en claude.ai.', 'Volver a activar'],
  ])('un pedido fallido de %s se nombra y se repite tal cual, no como una activación', async (_n, failed, said, label) => {
    await open([{ ...cloud, id: 'Fallido', status: 'paused', request_error: 'HTTP 503', request_error_at: at, failed_request: failed } as any]);
    fireEvent.click(await screen.findByRole('button', { name: 'No se aplicó el último pedido' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(said);
    expect(screen.getByRole('alert').textContent).not.toMatch(/apagar la rutina/);
    fireEvent.click(screen.getByRole('button', { name: label }));
    await waitFor(() => expect(saveSpaceItem).toHaveBeenCalled());
    const saved = JSON.parse((saveSpaceItem as jest.Mock).mock.calls[0][2].content);
    expect(saved.request).toMatchObject(failed as object);
    expect(Object.keys(saved.request).filter(k => !['at', 'approved_at', ...Object.keys(failed as object)].includes(k))).toEqual([]);
  });

  test.each([
    ['recrear y ejecutar (rutina borrada)', { settings: {}, run: true }],
    ['recrear con cambios y ejecutar', { settings: { objective: 'NUEVO_TEXTO_FICTICIO' }, run: true }],
    ['activar con cambios y ejecutar', { status: 'active', settings: { objective: 'x' }, run: true }],
  ])('un pedido combinado (%s) se repite entero, con nueva aprobación, sin quedar en sólo ejecutar', async (_n, failed) => {
    const { trigger_id: _t, routine_url: _u, ...lost } = cloud;
    await open([{ ...lost, id: 'Combinado', routine_lost: true, request_error: 'HTTP 503', request_error_at: at, failed_request: { ...failed, at, approved_at: at } } as any]);
    fireEvent.click(await screen.findByRole('button', { name: 'No se aplicó el último pedido' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo recrear la rutina para ejecutar el agente.');
    fireEvent.click(screen.getByRole('button', { name: 'Volver a crear la rutina y ejecutar' }));
    await waitFor(() => expect(saveSpaceItem).toHaveBeenCalled());
    const { request } = JSON.parse((saveSpaceItem as jest.Mock).mock.calls[0][2].content);
    expect(request).toMatchObject(failed as object);
    expect(request.run).toBe(true);
    expect(request.at).not.toBe(at);
    expect(request.approved_at).toBe(request.at);
  });

  test('con la rutina existente, cambios + ejecutar no se presenta como crear la rutina', async () => {
    await open([{ ...cloud, id: 'Con rutina', request_error: 'HTTP 503', request_error_at: at, failed_request: { settings: { objective: 'x' }, run: true } } as any]);
    fireEvent.click(await screen.findByRole('button', { name: 'No se aplicó el último pedido' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudieron aplicar los cambios para ejecutar el agente.');
    expect(screen.getByRole('alert').textContent).not.toMatch(/recrear|crear la rutina/);
    fireEvent.click(screen.getByRole('button', { name: 'Volver a aplicar los cambios y ejecutar' }));
    await waitFor(() => expect(saveSpaceItem).toHaveBeenCalled());
    expect(JSON.parse((saveSpaceItem as jest.Mock).mock.calls[0][2].content).request).toMatchObject({ settings: { objective: 'x' }, run: true });
  });

  test('un pausado cuya edición falló no se explica como una rutina que no se apagó', async () => {
    await open([{ ...cloud, id: 'Editado', status: 'paused', request_error: 'No se pudo guardar la edición', failed_request: { settings: { objective: 'x' } } } as any]);
    fireEvent.click(await screen.findByRole('button', { name: 'No se aplicó el último pedido' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No se aplicaron los cambios a la rutina.');
  });

  test('el detalle técnico no muestra claves ni trazas', async () => {
    const leaky = { ...cloud, id: 'Con clave', status: 'active', request_error:
      'falló GALECORE_AGENT_KEY=gca_SECRETO123 y Bearer abc.def\nTraceback (most recent call last):\n  File "x.py", line 3\n    at foo (bar.js:1)\nboom' };
    await open([leaky as any]);
    fireEvent.click(await screen.findByRole('button', { name: 'No se aplicó el último pedido' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('No se pudo aplicar el último pedido.');
    expect(alert.textContent).not.toMatch(/SECRETO|abc\.def|Traceback|x\.py|bar\.js/);
    expect(alert.textContent).toContain('GALECORE_AGENT_KEY=***');
  });

  test.each([
    'Error: {"GALECORE_API_KEY":"VALOR_FICTICIO"} al llamar',
    'GALECORE_API_KEY = VALOR_FICTICIO falló',
    "api_key: 'VALOR_FICTICIO'; sigue",
    'Authorization: Bearer VALOR_FICTICIO',
    'password=VALOR_FICTICIO&x=1',
  ])('el detalle técnico no deja valores sensibles: %s', async raw => {
    await open([{ ...cloud, id: 'Con clave', request_error: raw } as any]);
    fireEvent.click(await screen.findByRole('button', { name: 'No se aplicó el último pedido' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).not.toContain('VALOR_FICTICIO');
    expect(alert.textContent).toContain('***');
  });

  test('un servicio caído (503) no se confunde con una rutina ausente ni con una falta de aprobación', async () => {
    await open([{ ...cloud, id: 'Caído', request_error: 'HTTP 503 Service Unavailable' } as any]);
    fireEvent.click(await screen.findByRole('button', { name: 'No se aplicó el último pedido' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('El servicio no respondió');
  });

  test('sin datos, nunca ejecutado y no se completó son tres cosas distintas', async () => {
    const bad = { ...run, id: 'r9', status: 'error', finished_at: at };
    let table = await open([mixed[0]], []);
    expect(await within(table).findByText('Nunca ejecutado')).toBeVisible();
    cleanup();
    table = await open([mixed[0]], new Error('offline'));
    expect(await within(table).findByText('Sin datos · no se pudo leer')).toBeVisible();
    cleanup();
    table = await open([mixed[0]], [bad]);
    expect(await within(table).findByText('No se completó')).toBeVisible();
    expect(within(table).queryByText('Nunca ejecutado')).not.toBeInTheDocument();
  });

  test('habilitación, actividad y última ejecución van separadas, y la lista coincide con el detalle', async () => {
    const table = await open([mixed[0], mixed[1]], [run as any]);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(within(rows[0]).getByRole('switch')).toBeChecked();
    expect(within(rows[0]).getByText('Programado')).toBeVisible();
    expect(await within(rows[0]).findByText('Completada')).toBeVisible();
    expect(within(rows[1]).getByRole('switch', { name: 'Activar tarea' })).not.toBeChecked();
    expect(within(rows[1]).getByText('Sin actividad')).toBeVisible();
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Prueba BF-0036' }));
    expect((await screen.findAllByText('Programado')).length).toBeGreaterThan(0);
    expect((await screen.findAllByText('Completada')).length).toBeGreaterThan(0);
  });

  test('el propósito que es sólo una clave se muestra legible y el texto completo queda en su título', async () => {
    const table = await open();
    const purpose = within(table).getByText('Contagio detector');
    expect(purpose).toHaveAttribute('title', 'contagio-detector');
    expect(purpose).toHaveAttribute('tabindex', '0');
  });

  test('un agente en la nube sin rutina y sin corridas no está programado y nunca se ejecutó', async () => {
    const { trigger_id: _t, routine_url: _u, ...none } = cloud;
    const table = await open([{ ...none, id: 'Sin crear aún', status: 'active' } as any], []);
    expect(within(table).getByText('Sin rutina')).toBeVisible();
    expect(await within(table).findByText('Nunca ejecutado')).toBeVisible();
  });

  test('con la rutina perdida el historial previo sigue: la lista muestra la última ejecución, no «Nunca ejecutado»', async () => {
    const { trigger_id: _t, routine_url: _u, ...lost } = cloud;
    const table = await open([{ ...lost, id: 'Rutina perdida', status: 'active', routine_lost: true } as any], [run as any]);
    expect(await within(table).findByText('Completada')).toBeVisible();
    expect(within(table).queryByText('Nunca ejecutado')).not.toBeInTheDocument();
    expect(within(table).getByText('Sin rutina')).toBeVisible();
  });
});
