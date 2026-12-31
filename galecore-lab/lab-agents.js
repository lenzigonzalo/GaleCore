/**
 * WS-0079: agentes en la nube. Mientras el Lab está abierto, aplica al instante lo que la pestaña Agentes pidió
 * (crear, editar, pausar, ejecutar una rutina de claude.ai): corre `agent pending` y, si hay algo, lanza Claude
 * sin chat con la skill agentes-nube y sólo dos herramientas: RemoteTrigger y el comando `agent` del CLI.
 * El resultado no sale del texto del modelo sino de lo que éste deja con `agent applied`.
 * Todo lo externo (comandos, proceso, reloj) se inyecta para probarlo sin tocar claude.ai.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');
const { engineEnvironment } = require('./lab-engine-env');

const CLI = 'python -m galecore_ai.adapters.cli agent';
const APPROVE = path.join(__dirname, 'lab-approve.js');
const APPROVE_SERVER = 'galecore_aprobar';

// La skill va junto a este archivo: en la PC es galecore-lab/, en el VPS /srv/galecore/lab (no cuelga de root).
const SKILL = path.join(__dirname, 'skills', 'agentes-nube', 'SKILL.md');

// WS-0119: los agentes de script (y los pedidos de pausar, reanudar o editar de los agentes de este sistema) los aplica
// el CLI sin modelo; el lado es el del sistema donde corre el Lab.
const LOCAL_SIDE = process.platform === 'win32' ? 'pc' : 'vps';

function createAgents({ root, environment, binary, execute = execFile, spawnProcess = spawn, timeoutMs = 300000, skillFile = SKILL, localAgents = true, side = LOCAL_SIDE }) {
  let running = false;      // una aplicación a la vez
  let again = false;        // BF-0023: llegó un disparo mientras corría otra aplicación; se corre una vez más al terminar
  let started = false;
  // WS-0133: agentes cuya rutina ya se dejó crear (mientras viva el Lab). Si `agent applied` no llegó a guardar el
  // trigger_id (tiempo agotado, el agente cambió), el reintento no crea otra: la skill la busca por nombre y la adopta;
  // si no está (el create no prosperó), la herramienta deja crearla después de esa lista (lab-approve.js).
  const created = new Set();
  const pending = () => new Promise(resolve => execute('python', ['-B', '-m', 'galecore_ai.adapters.cli', 'agent', 'pending'],
    { cwd: root, env: environment(), windowsHide: true, timeout: 60000, maxBuffer: 1024 * 1024 }, (e, out) => {
      try { resolve(e ? [] : JSON.parse(String(out)).pending || []); } catch { resolve([]); }
    }));
  const run = args => new Promise(resolve => execute('python', ['-B', '-m', 'galecore_ai.adapters.cli', 'agent', ...args],
    { cwd: root, env: environment(), windowsHide: true, timeout: 60000, maxBuffer: 1024 * 1024 }, () => resolve()));
  // Aplica y publica los agentes locales (sin modelo). Un error no frena lo de la nube.
  const local = () => localAgents ? new Promise(resolve => execute('python', ['-B', '-m', 'galecore_ai.adapters.cli', 'space', 'agents', '--side', side],
    { cwd: root, env: environment(), windowsHide: true, timeout: 60000, maxBuffer: 1024 * 1024 }, () => resolve())) : Promise.resolve();
  const NOT_APPLIED = 'El Lab no pudo aplicar el pedido; revisá el login de Claude en el Lab y volvé a pedirlo.';
  // WS-0133: la causa real sale de la salida JSON de Claude (texto final y permisos negados), no se adivina.
  // Lo negado va primero (el error se guarda cortado a 300) y una clave que Claude cite no se guarda nunca.
  const clean = text => String(text || '').trim().replace(/\s+/g, ' ')
    .replace(/(GALECORE_[A-Z_]*KEY)=\S+/g, '$1=***').replace(/\bgca_\w+/g, 'gca_***');
  const cause = out => {
    try {
      const j = JSON.parse(out);
      const denied = [...new Set((j.permission_denials || []).map(d => d.tool_name).filter(Boolean))];
      return [denied.length ? `permisos negados: ${denied.join(', ')}` : '', clean(j.result).slice(0, 200)].filter(Boolean).join(' · ');
    } catch { return clean(out).slice(-200); }
  };
  // Lo que sigue pendiente con el mismo pedido (`at`) después del intento no se relanza: queda con error.
  // Devuelve lo aprobado que apareció durante la pasada (BF-0036: una rutina borrada en claude.ai deja su pedido de
  // nuevo, aprobado, para crearla), así el Lab sigue enseguida en vez de esperar al próximo pedido.
  async function giveUp(before, detail) {
    const error = detail ? `El Lab no pudo aplicar el pedido. Detalle: ${detail}` : NOT_APPLIED;
    const fresh = [];
    for (const item of await pending()) {
      const was = before.find(b => b.key === item.key);
      if (was && was.at === item.at) await run(['applied', item.key, '--error', error]);
      else if (item.approved) fresh.push(item.key);
    }
    return fresh;
  }
  const prompt = items => {
    const skill = fs.readFileSync(skillFile, 'utf8');
    const retry = items.filter(i => i.created_before).map(i => i.key);
    const lost = items.filter(i => i.recreate && !i.created_before).map(i => i.key);
    return 'Seguí esta skill para aplicar los agentes en la nube pendientes.\n\n' + skill + '\n\nAplicá ahora la entrada 2 (aplicar pendientes) a estos agentes, uno por uno: ' + items.map(i => i.key).join(', ') + '.'
      + (retry.length ? '\nCreate anterior sin confirmar (buscá su rutina por nombre antes de crear): ' + retry.join(', ') + '.' : '')
      + (lost.length ? '\nRutina borrada en claude.ai (mirá la lista antes de crearla de nuevo): ' + lost.join(', ') + '.' : '');
  };
  // 'idle' (nada para aplicar), 'busy' (ya hay una aplicación o no hay motor Claude), 'done' o 'failed' (el proceso salió con error o se pasó de tiempo).
  // `fromMonitor`: sólo un botón de la página Agentes (POST /agents/apply) aplica los agentes locales; el fin de turno
  // del chat y el arranque no, porque cada pasada lee los agentes de Supabase (egress).
  let againLocal = false;
  let nextIsFollowUp = false;
  let chained = 0;          // BF-0036: pasadas seguidas por lo que dejó la anterior (tope 2, nunca un bucle)
  async function applyOnce({ fromMonitor = false, followUp = false } = {}) {
    if (running) { again = true; againLocal = againLocal || fromMonitor; return 'busy'; }
    running = true;
    try {
      if (fromMonitor) await local().catch(() => {});
      if (!binary) return 'busy';
      // WS-0133: sólo lo aprobado (clic en Agentes o una pausa); lo demás espera la aprobación, sin error.
      const approved = (await pending()).filter(i => i.approved);
      // Un agente que se borra deja de tener «create anterior»: si se crea otro con la misma clave, se crea de cero.
      for (const i of approved) if ((i.requests || []).includes('delete')) created.delete(i.key);
      const items = approved.map(i => created.has(i.key) && !i.trigger_id ? { ...i, created_before: true } : i);
      if (!items.length) return 'idle';
      // Cualquier falla (skill que no se lee, proceso que no arranca) termina en giveUp: el monitor la muestra.
      let out = '', err = '', dir = null, createdFile = null, approvals = null;
      const outcome = await new Promise(resolve => {
        let text, mcp;
        try {
          text = prompt(items);
          // La herramienta de permisos (lab-approve.js) deja pasar sólo lo que coincide con estos pedidos.
          dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-agents-'));
          approvals = path.join(dir, 'aprobados.json');
          fs.writeFileSync(approvals, JSON.stringify(items));
          createdFile = path.join(dir, 'creados.json');
          mcp = path.join(dir, 'mcp.json');
          fs.writeFileSync(mcp, JSON.stringify({ mcpServers: { [APPROVE_SERVER]: { command: process.execPath, args: [APPROVE, approvals, createdFile] } } }));
        } catch { resolve('failed'); return; }
        // RemoteTrigger no va en --allowedTools: así todo pedido pasa por la herramienta de permisos, sea cual sea la
        // versión de Claude Code (las anteriores a 2.1.336 dejaban pasar sin preguntar lo que estaba en la lista).
        // BF-0036: `agent applied` lee de aprobados.json qué pedido se aplicó; uno que el trader hizo durante la pasada
        // queda para la siguiente (pausar y enseguida activar no deja «Activo» con la rutina apagada).
        let proc;
        try {
          proc = spawnProcess(binary, ['-p', text, '--model', 'haiku', '--output-format', 'json', '--mcp-config', mcp,
            '--permission-prompt-tool', `mcp__${APPROVE_SERVER}__aprobar`, '--allowedTools', `Bash(${CLI}:*)`, `PowerShell(${CLI}:*)`],
            { cwd: root, env: { ...engineEnvironment(environment()), GALECORE_AGENT_APPROVALS: approvals }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (e) { err = String(e && e.message || e); resolve('failed'); return; }
        // Con tope (256 KB / 4 KB) para no crecer sin límite.
        if (proc.stdout) proc.stdout.on('data', c => { if (out.length < 256 * 1024) out += c; });
        if (proc.stderr) proc.stderr.on('data', c => { err = (err + c).slice(-4096); });
        const stop = setTimeout(() => { try { proc.kill(); } catch { /* ya terminó */ } resolve('failed'); }, timeoutMs);
        proc.on('error', () => { clearTimeout(stop); resolve('failed'); });
        proc.on('close', code => { clearTimeout(stop); resolve(code === 0 ? 'done' : 'failed'); });
      });
      try { for (const key of JSON.parse(fs.readFileSync(createdFile, 'utf8'))) created.add(key); } catch { /* no se creó nada */ }
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
      const fresh = await giveUp(items, out || err ? cause(out || err) : '');
      chained = followUp ? chained + 1 : 0;
      if (fresh.length && chained < 2) { again = true; nextIsFollowUp = true; }
      return outcome;
    } finally {
      running = false;
      if (again) {
        const withLocal = againLocal, follow = nextIsFollowUp;
        again = false; againLocal = false; nextIsFollowUp = false;
        applyOnce({ fromMonitor: withLocal, followUp: follow }).catch(() => {});
      }
    }
  }
  // BF-0023: sin intervalo. Aplica al arrancar el Lab; después sólo cuando alguien pide algo (monitor: POST /agents/apply, chat: fin de turno).
  const start = () => {
    if (!binary || started) return;
    started = true;
    applyOnce().catch(() => {});
  };
  const stop = () => { started = false; again = false; againLocal = false; nextIsFollowUp = false; };
  return { applyOnce, start, stop, isBusy: () => running };
}

module.exports = { createAgents };
