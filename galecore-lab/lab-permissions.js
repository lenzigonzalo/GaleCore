const fs = require('fs');
const path = require('path');

// Reglas de permisos de Claude Code (WS-0083, Configuración → Permisos). Las del producto viven en knowledge/.claude/settings.json
// y son fijas; las del usuario se guardan en <local>/claude-permissions.json (por PC, no se versiona). `--setting-sources user,project,local`
// busca .claude/ en la carpeta del proyecto, no en knowledge/, así que el Lab arma por turno un único --settings con las dos.
const LISTS = ['allow', 'ask', 'deny'];
const RULE = /^[A-Za-z_][\w.-]*(\(.+\))?$/;   // Herramienta  o  Herramienta(patrón)

function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } }
const rules = (o, k) => (Array.isArray(o?.[k]) ? o[k].filter(r => typeof r === 'string' && r) : []);

function productSettings(kb) { return readJson(path.join(kb, '.claude', 'settings.json')); }

function userRules(local) {
  const saved = readJson(path.join(local, 'claude-permissions.json'));
  return Object.fromEntries(LISTS.map(k => [k, rules(saved, k)]));
}

function permissionRules(kb, local) {
  const p = productSettings(kb).permissions || {};
  return { product: Object.fromEntries(LISTS.map(k => [k, rules(p, k)])), user: userRules(local) };
}

// Reemplaza las reglas del usuario. Sólo allow/ask/deny con reglas de forma válida; el modo nunca se toca desde acá.
function saveUserRules(local, body, fail) {
  const out = {};
  for (const k of LISTS) {
    const list = body?.[k] === undefined ? [] : body[k];
    if (!Array.isArray(list)) throw fail('Las reglas de «' + k + '» tienen que ser una lista.');
    out[k] = [];
    for (const r of list) {
      const rule = typeof r === 'string' ? r.trim() : '';
      if (!RULE.test(rule) || /bypassPermissions/i.test(rule)) throw fail('Regla inválida: «' + String(r).slice(0, 60) + '». Usá Herramienta o Herramienta(patrón).');
      if (!out[k].includes(rule)) out[k].push(rule);
    }
  }
  fs.mkdirSync(local, { recursive: true });
  const file = path.join(local, 'claude-permissions.json'), tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(out, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return out;
}

// Settings de un turno: los del producto más las reglas del usuario (sin duplicar).
function mergedSettings(kb, local) {
  const base = productSettings(kb), user = userRules(local);
  const permissions = { ...(base.permissions || {}) };
  for (const k of LISTS) { const all = [...rules(permissions, k), ...user[k]]; if (all.length) permissions[k] = [...new Set(all)]; }
  return { ...base, permissions };
}

// WS-0157 (B9): reglas que el Lab suma siempre, además de las de knowledge/.claude/settings.json. Las de Read y Edit valen para las
// herramientas de archivos; las de Bash y PowerShell, para el texto del comando.
const abs = p => { const s = path.resolve(p).replace(/\\/g, '/'); return '//' + (/^[A-Za-z]:/.test(s) ? s[0].toLowerCase() + s.slice(2) : s.replace(/^\/+/, '')); };
function protectedRules({ root, kb, local }) {
  const secret = ['//**/galecore-app/dev/.local/**', '//**/bridge.token', '//**/ibkr-account.txt', '//**/.galecore-ai.env', '//**/.credentials.json',
    '~/.codex/auth.json', '~/.codex/.sandbox-secrets/**', '~/AppData/Local/GaleCore/**', '~/.galecore/session.json', '~/.ssh/**'];
  const code = ['galecore-app/**', 'galecore-ai/src/**', 'galecore-ai/tests/**', 'galecore-ai/docs/**', 'galecore-lab/*.js'].map(p => abs(root) + '/' + p);
  const readOnly = ['galecore-ai/config/**', 'install/**', 'galecore-lab/**'].map(p => abs(root) + '/' + p);
  const own = [abs(kb) + '/.claude/**', '//**/.claude/settings*.json', ...['claude-permissions.json', 'connectors.json', 'broker-queries.json'].map(f => abs(local) + '/' + f)];
  // El puente y los puertos de IBKR, el ok de una orden, y las llaves del propio Lab.
  const words = ['bridge.token', ':8795', ':7496', ':7497', ':4001', ':4002', '/Confirm', '/bootstrap', 'claude-permissions.json'];
  return { deny: [...[...secret, ...code].flatMap(p => ['Read(' + p + ')', 'Edit(' + p + ')']), ...[...readOnly, ...own].map(p => 'Edit(' + p + ')'),
    ...words.flatMap(w => ['Bash(*' + w + '*)', 'PowerShell(*' + w + '*)'])] };
}

module.exports = { permissionRules, saveUserRules, mergedSettings, protectedRules };
