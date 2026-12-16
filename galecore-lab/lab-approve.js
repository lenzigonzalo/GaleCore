/**
 * WS-0133: herramienta de permisos para el Claude sin chat que aplica los agentes en la nube.
 *
 * Claude Code (2.1.336+) pide la aprobación de una persona para crear, cambiar o ejecutar una rutina de claude.ai.
 * La aprobación la da el trader en la pestaña Agentes (su clic queda en el pedido); el Lab lanza Claude con
 * `--permission-prompt-tool` apuntando a este servidor MCP (stdio, sin dependencias), que deja pasar sólo lo que
 * coincide con un pedido aprobado. Recibe el archivo con los pedidos aprobados de esta pasada como argumento.
 */
const fs = require('fs');
const readline = require('readline');

const DENY = 'Sin aprobación del usuario en GaleCore para este pedido: se aprueba en la pestaña Agentes.';
// BF-0036: lo aprobado que necesita mirar la lista antes de crear (no es falta de aprobación: se puede reintentar).
const LIST_FIRST = 'Falta mirar la lista: hacé RemoteTrigger list y, si esa rutina no está, volvé a pedir este create.';
// Un `update` sobre una rutina recién creada en esta pasada sólo puede tocar conectores (skill agentes-nube, paso 3).
const CONNECTOR_KEYS = ['mcp_connections'];

/** Decide un pedido de permiso. `state` lleva lo creado en esta pasada (vive lo que vive el proceso). */
function decide(items, args, state = { created: 0, connectorUpdates: 0, createdKeys: [] }) {
  const input = (args && args.input) || {};
  if (!args || args.tool_name !== 'RemoteTrigger') return { behavior: 'deny', message: DENY };
  const { action, trigger_id: id, body = {} } = input;
  if (action === 'list') state.listed = true;
  if (action === 'list' || action === 'get') return { behavior: 'allow', updatedInput: input };
  const ok = { behavior: 'allow', updatedInput: input };
  if (action === 'create') {
    const item = items.find(i => i.approved && i.clicked && !i.trigger_id && i.routine_name === body.name);
    // Una sola rutina por agente aprobado. En esta pasada, un segundo create se niega. Si ya se dejó crear en otra
    // pasada (`created_before`) pero no llegó el trigger_id, pasa sólo después de un `list` en esta pasada: la skill
    // busca la rutina por nombre y la adopta; si no la encontró, el create anterior no prosperó y se puede reintentar.
    // BF-0036: lo mismo para una rutina que se dio por borrada en claude.ai (`recreate`): sin mirar la lista, no se
    // crea otra (si sigue ahí, la skill lo dice en vez de duplicarla).
    if (!item || (state.createdKeys || []).includes(item.key)) return { behavior: 'deny', message: DENY };
    if ((item.created_before || item.recreate) && !state.listed) return { behavior: 'deny', message: LIST_FIRST };
    state.createdKeys = [...(state.createdKeys || []), item.key];
    state.created += 1;
    return ok;
  }
  if (action !== 'update' && action !== 'run') return { behavior: 'deny', message: DENY };
  const item = items.find(i => i.approved && i.trigger_id && i.trigger_id === id);
  if (item) {
    if (item.clicked) return ok;
    // Aprobado sin clic = sólo pausar (deshabilitar, nada más).
    const keys = Object.keys(body);
    return action === 'update' && keys.length === 1 && body.enabled === false ? ok : { behavior: 'deny', message: DENY };
  }
  const known = items.some(i => i.trigger_id === id);
  const keys = Object.keys(body);
  const onlyConnectors = action === 'update' && keys.length > 0 && keys.every(k => CONNECTOR_KEYS.includes(k));
  if (!known && onlyConnectors && state.connectorUpdates < state.created) {
    state.connectorUpdates += 1;
    return ok;
  }
  return { behavior: 'deny', message: DENY };
}

const TOOL = {
  name: 'aprobar',
  description: 'Decide si un pedido de permiso tiene la aprobación del usuario en GaleCore.',
  inputSchema: {
    type: 'object',
    properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } },
    required: ['tool_name', 'input'],
  },
};

/** `createdFile`: dónde dejar las claves de los agentes cuya rutina se dejó crear (el Lab las recuerda entre pasadas). */
function serve(file, input = process.stdin, output = process.stdout, createdFile = null) {
  let items = [];
  try { items = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { items = []; }
  const state = { created: 0, connectorUpdates: 0, createdKeys: [] };
  const remember = () => { if (createdFile) try { fs.writeFileSync(createdFile, JSON.stringify(state.createdKeys)); } catch { /* sin archivo, sólo esta pasada */ } };
  const reply = (id, result) => output.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
  const rl = readline.createInterface({ input });
  rl.on('line', line => {
    let msg;
    try { msg = JSON.parse(line.replace(/^﻿/, '')); } catch { return; }
    const { id, method, params = {} } = msg;
    if (id === undefined || id === null) return;     // notificaciones
    if (method === 'initialize') {
      reply(id, { protocolVersion: params.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'galecore-aprobar', version: '1' } });
    } else if (method === 'tools/list') {
      reply(id, { tools: [TOOL] });
    } else if (method === 'tools/call') {
      const before = state.createdKeys.length;
      const decision = decide(items, params.arguments, state);
      if (state.createdKeys.length !== before) remember();
      reply(id, { content: [{ type: 'text', text: JSON.stringify(decision) }] });
    } else {
      reply(id, {});
    }
  });
  return rl;
}

if (require.main === module) serve(process.argv[2], process.stdin, process.stdout, process.argv[3] || null);

module.exports = { decide, serve, DENY, LIST_FIRST };
