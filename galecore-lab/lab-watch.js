// Vigilancia por evento (WS-0118): GaleCore evalúa las reglas del trader con cada dato y le avisa a este Lab cuando
// pasa algo; acá se corre la CLI una vez (escribe el aviso y publica Vigilando). Reemplaza al supervisor de 5 min:
// nada corre si GaleCore no avisa. Sólo la API local, con la clave GALECORE_WATCH_KEY (sin clave, las rutas no existen).
const { execFile, spawn } = require('child_process');
const { timingSafeEqual } = require('crypto');

const CLI = ['-B', '-m', 'galecore_ai.adapters.cli', 'supervise'];

function createWatch({ root, environment, key = process.env.GALECORE_WATCH_KEY, execute = execFile, spawnProcess = spawn,
  timeoutMs = 300000, log = () => {} }) {
  const run = (args, input) => new Promise(resolve => {
    const proc = spawnProcess('python', [...CLI, ...args], { cwd: root, env: environment(), windowsHide: true });
    let out = '';
    const timer = setTimeout(() => proc.kill(), timeoutMs);
    proc.stdout?.on('data', d => { out += d; });
    proc.on('error', err => { clearTimeout(timer); resolve({ ok: false, out: String(err) }); });
    proc.on('close', code => { clearTimeout(timer); resolve({ ok: code === 0, out }); });
    if (input !== undefined) { proc.stdin?.end(input); }
  });

  // De a una corrida por vez. La respuesta sale cuando la CLI terminó: si falló, GaleCore guarda los eventos y
  // reintenta (nada se pierde en silencio).
  let chain = Promise.resolve();
  let waiting = 0;
  let running = false;
  function handle(events) {
    waiting += 1;
    const p = chain.then(async () => {
      waiting -= 1; running = true;
      try { return await run(['event'], JSON.stringify({ events })); } finally { running = false; }
    });
    chain = p.catch(() => {});
    return p;
  }

  function allowed(req) {
    const ip = req.socket?.remoteAddress || '';
    const local = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
    const given = Buffer.from(String(req.headers['x-watch-key'] || ''));
    const wanted = Buffer.from(String(key || ''));
    return !!key && local && given.length === wanted.length && timingSafeEqual(given, wanted);
  }

  /** Atiende /watch/* si corresponde; devuelve true si la ruta era suya. */
  async function route(req, res, url, json, readBody) {
    if (!url.pathname.startsWith('/watch/')) return false;
    if (!allowed(req)) { json(res, 404, { error: 'No encontrado.' }); return true; }
    if (req.method === 'GET' && url.pathname === '/watch/rules') {
      execute('python', [...CLI, 'rules'], { cwd: root, env: environment(), windowsHide: true, timeout: 60000 },
        (err, stdout) => {
          if (err) return json(res, 502, { error: 'La CLI no dio las reglas.' });
          try { json(res, 200, JSON.parse(stdout)); } catch { json(res, 502, { error: 'Reglas ilegibles.' }); }
        });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/watch/event') {
      const body = await readBody(req);
      const events = Array.isArray(body?.events) ? body.events : [];
      if (!events.length) { json(res, 400, { error: 'Sin eventos.' }); return true; }
      const r = await handle(events);
      if (!r.ok) {
        log('vigilancia: la CLI no pudo atender ' + events.length + ' evento(s); GaleCore reintenta: ' + r.out.slice(0, 300));
        json(res, 502, { error: 'La CLI no pudo atender los eventos.' });
      } else json(res, 200, { status: 'handled', events: events.length });
      return true;
    }
    json(res, 404, { error: 'No encontrado.' });
    return true;
  }

  /** Al arrancar el Lab: GaleCore recibe las reglas activas (si se reinició mientras el Lab estaba apagado). */
  const push = () => run(['push']).then(r => { if (!r.ok) log('vigilancia: no se pudieron pasar las reglas a GaleCore'); return r; });

  return { route, push, isBusy: () => running, pending: () => waiting };
}

module.exports = { createWatch };
