/**
 * WS-0107: decidir una ficha de un agente desde la pantalla Hoy. Valida el pedido y corre la CLI
 * `ficha decide` (que publica la ficha al espacio) con el mismo cwd/env que el resto de la CLI.
 * Sin shell: los argumentos van como lista. El comando externo se inyecta para probarlo sin Python.
 */
const { execFile } = require('child_process');

const fail = (message, status = 400) => Object.assign(new Error(message), { status });

function createFichas({ root, environment, execute = execFile, timeoutMs = 60000 }) {
  /** @returns {Promise<{status:number, body:object}>} 200 si la CLI devuelve DECIDED; 400 con {error} si no. */
  async function decide({ id, choice, text } = {}) {
    if (typeof id !== 'string' || !id.trim()) throw fail('Falta la ficha.');
    const c = String(choice ?? '');
    if (!/^\d+$/.test(c) && c !== 'no_tocar' && c !== 'no_por_ahora') throw fail('Elección inválida.');
    if (typeof text !== 'string' || text.length > 500) throw fail('El texto es demasiado largo.');
    const args = ['-B', '-m', 'galecore_ai.adapters.cli', 'ficha', 'decide', id.trim(), '--choice', c, '--text', text];
    const out = await new Promise(resolve => execute('python', args,
      { cwd: root, env: environment(), windowsHide: true, timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (e, stdout, stderr) => resolve({ e, stdout, stderr })));
    let body = null;
    try { body = JSON.parse(String(out.stdout)); } catch { /* sin JSON: error de la CLI */ }
    if (body && body.status === 'DECIDED') return { status: 200, body };
    const message = (body && (body.error || body.message)) || (out.e ? 'No se pudo anotar la decisión.' : 'La ficha no quedó decidida.');
    return { status: 400, body: { error: message } };
  }
  return { decide };
}

module.exports = { createFichas };
