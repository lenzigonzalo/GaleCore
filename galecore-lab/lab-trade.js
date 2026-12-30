// Una lectura explícita. El token y el origen ya fueron verificados por el Lab.
const { execFile } = require('child_process');
const path = require('path');
let running = false;

module.exports = async function brief(data, root, local, env) {
  const input = JSON.stringify(data);
  if (Buffer.byteLength(input) > 32000) return { error: 'La lectura excede el límite de datos.' };
  if (running) return { error: 'Hay una lectura en curso.' };
  running = true;
  try {
    return await new Promise(resolve => {
      const fail = { error: 'GaleCore-AI no pudo completar la lectura. Revisá el motor del Lab.' };
      const child = execFile('python', ['-B', '-m', 'galecore_ai.application.trade_brief', path.join(local, 'trade-budget.sqlite')],
        { cwd: root, env: { ...env, PYTHONIOENCODING: 'utf-8' }, windowsHide: true, timeout: 100000, maxBuffer: 65536 },
        (error, stdout) => {
          try { resolve(error ? fail : JSON.parse(stdout)); } catch { resolve(fail); }
        });
      child.stdin.on('error', () => resolve(fail));
      child.stdin.end(input);
    });
  } finally { running = false; }
};
