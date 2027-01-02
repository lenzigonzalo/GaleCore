const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { spawn, execFile } = require('child_process');
const { StringDecoder } = require('string_decoder');
const { modelOptions, selection, modelFlags, normalize } = require('./lab-models');
const { createSharing } = require('./lab-sharing');
const { codexConnectors, claudeConnectors, recordClaudeInit, listConnectors, knownConnector, setConnector, setToolMode, allowAlways, describeMcp } = require('./lab-brokers');
const { authStatus, createCodexLogin, createClaudeLogin } = require('./provider-auth');
const { permissionRules, saveUserRules, mergedSettings, protectedRules } = require('./lab-permissions');
const { engineEnvironment } = require('./lab-engine-env');

// BF-0020: el chat del Lab tiene prioridad sobre las tareas del VPS y nunca se rechaza. No ocupa un lugar del semáforo de
// task_service.py: deja una marca `chat-<usuario>.lock` en GALECORE_TASKS_SLOTS_DIR, que toca al empezar, cada minuto
// mientras corre y al terminar. Las tareas (de cualquier usuario) no arrancan si alguna marca tiene menos de
// CHAT_QUIET_MIN (task_service.CHAT_QUIET_MINUTES): esperan a que el VPS quede 5 min sin chat. Sin la env (Lab local) no aplica.
const CHAT_QUIET_MIN = 5;
const chatMark = () => process.env.GALECORE_TASKS_SLOTS_DIR && path.join(process.env.GALECORE_TASKS_SLOTS_DIR, `chat-${os.userInfo().username}.lock`);
function touchChatMark() {
  const mark = chatMark(); if (!mark) return;
  try { fs.mkdirSync(path.dirname(mark), { recursive: true }); fs.writeFileSync(mark, ''); } catch { /* best effort: el chat sigue */ }
}
function chatQuiet(at = Date.now()) {
  const dir = process.env.GALECORE_TASKS_SLOTS_DIR; if (!dir) return true;
  let names = []; try { names = fs.readdirSync(dir); } catch { return true; }
  return !names.some(n => { if (!/^chat-.+\.lock$/.test(n)) return false; try { return at - fs.statSync(path.join(dir, n)).mtimeMs < CHAT_QUIET_MIN * 60000; } catch { return false; } });
}
const CODEX_WAITS = '\n\nCada comando se espera entero en una sola llamada: `yield_time_ms` de 120000 en `exec_command` y en la celda (`// @exec: {"yield_time_ms": 120000}`). Nada de esperas cortas ni de `wait` o `write_stdin` vacíos para ver si terminó: cada espera es una vuelta más del modelo.\n';
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const ID = /^[a-zA-Z0-9_-]{1,80}$/;
const UUID = /^[0-9a-f-]{36}$/i;
const TYPES = ['personal', 'analysis', 'strategy'];
const TEXT = /\.(md|txt|json|yaml|yml|csv|tsv|py|log|html|htm)$/i;
const IMAGE_TYPES = {'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp','.svg':'image/svg+xml'};
const IMAGE_FILE = /\.(png|jpe?g|gif|webp|svg)$/i;
function attachmentFile(dir, rel) {
  if(!/^adjuntos\/[\w.\- ]+$/.test(rel))throw fail('Adjunto no encontrado: '+rel,404);
  const base=fs.realpathSync(dir);let file;
  try{file=fs.realpathSync(path.join(base,rel));}catch{throw fail('Adjunto no encontrado: '+rel,404);}
  if(!file.startsWith(base+path.sep)||!fs.statSync(file).isFile())throw fail('Adjunto fuera del proyecto.',403);
  if(fs.statSync(file).size>15*1024*1024)throw fail('El archivo supera 15 MB.',413);
  return file;
}
// Desde Archivos no se tocan los registros: JSON (con hash, los escribe el harness) ni el descriptor del proyecto.
const LOCKED = /\.json$/i;
const BAD_NAME = /[<>:"|?*\x00-\x1f]|(^|[\/\\])\.\.?($|[\/\\])/;
const PRIVATE = /(^|[\/\\])(?:\.|node_modules|auth|credentials|secrets|tokens|env\.json)/i;
function atomic(file, value) { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 }); fs.renameSync(tmp, file); }
function read(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch(e) { if (e.code === 'ENOENT') return fallback; throw fail('No se pudo leer el registro local; no se sobrescribió.', 500); } }
// PowerShell puede guardar texto en UTF-16 LE; leerlo como UTF-8 duplica el contenido con caracteres nulos.
function readProjectText(file) {
  const bytes = fs.readFileSync(file);
  return bytes.toString(bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '');
}
// Los tableros HTML embeben datos; el resto del texto conserva el límite de 512 KB.
function safeFile(dir, relative, allowed = TEXT, limit = /\.html?$/i.test(relative) ? 2 * 1024 * 1024 : 512 * 1024) {
  if (!relative || path.isAbsolute(relative) || PRIVATE.test(relative) || !allowed.test(relative)) throw fail('Archivo no disponible.', 404);
  const base = fs.realpathSync(dir), target = path.resolve(base, relative);
  if (!target.startsWith(base + path.sep)) throw fail('Archivo fuera del proyecto.', 403);
  let actual; try { actual = fs.realpathSync(target); } catch { throw fail('Archivo no encontrado.', 404); }
  if (!actual.startsWith(base + path.sep) || !fs.statSync(actual).isFile()) throw fail('Archivo fuera del proyecto.', 403);
  if (fs.statSync(actual).size > limit) throw fail('Archivo demasiado grande para la vista previa.', 413);
  return actual;
}
// Investigaciones (WS-0066): viven en knowledge/research/ (comunes); la que se guardó desde un proyecto lleva `project: <id>`
// en su encabezado y Archivos la muestra en la carpeta «investigaciones», sólo para leer (el cuerpo ya es Markdown legible).
const RESEARCH_DIR = 'investigaciones', RESEARCH_FILE = /^\d{4}-\d{2}-\d{2}-[a-z0-9-]+\.md$/;
function researchProject(file) {
  try {
    const head = fs.readFileSync(file, 'utf8').split(/\r?\n---\r?\n/)[0];
    return (head.match(/^project: ['"]?([^\s'"]+)['"]?\s*$/m) || [])[1] || null;
  } catch { return null; }
}
function projectResearch(kb, id) {
  const dir = path.join(kb, 'research');
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => RESEARCH_FILE.test(f) && researchProject(path.join(dir, f)) === id) : [];
}
function readResearch(kb, id, rel) {
  const name = rel.slice(RESEARCH_DIR.length + 1);
  if (!projectResearch(kb, id).includes(name)) throw fail('Archivo no encontrado.', 404);
  return fs.readFileSync(path.join(kb, 'research', name), 'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim() + '\n';
}
function tree(dir, prefix = '', depth = 0) {
  if (depth > 5) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).filter(e => !e.isSymbolicLink() && !PRIVATE.test(e.name)).slice(0,200).flatMap(e => {
    const rel = prefix + e.name;
    if(e.isDirectory()) return [{ path:rel, name:e.name, kind:'folder', children:tree(path.join(dir,e.name),rel+'/',depth+1) }];
    return [{path:rel,name:e.name,kind:'file',...(TEXT.test(e.name)?{}:{text:false,...(IMAGE_FILE.test(e.name)?{image:true}:{})})}];
  });
}
// Una ruta del explorador de Archivos (owner 17/10: crear, editar, renombrar, eliminar como en el explorador): dentro
// del proyecto, sin archivos privados ni enlaces, con la carpeta de arriba ya existente.
function projectPath(dir, relative, { exists = false, editable = false } = {}) {
  relative = String(relative || '').replace(/\\/g, '/').replace(/\/+$/, '');
  if (relative === RESEARCH_DIR || relative.startsWith(RESEARCH_DIR + '/')) throw fail('«investigaciones» es sólo de lectura: son las investigaciones guardadas desde este proyecto.', 403);
  if (!relative || relative.length > 300 || path.isAbsolute(relative) || PRIVATE.test(relative) || BAD_NAME.test(relative)) throw fail('Nombre o ruta no válida.');
  if (editable && LOCKED.test(relative)) throw fail('Los registros JSON los escribe el harness; no se editan desde Archivos.', 403);
  const base = fs.realpathSync(dir), target = path.resolve(base, relative);
  if (!target.startsWith(base + path.sep)) throw fail('Ruta fuera del proyecto.', 403);
  let parent; try { parent = fs.realpathSync(path.dirname(target)); } catch { throw fail('La carpeta no existe.', 404); }
  if (parent !== base && !parent.startsWith(base + path.sep)) throw fail('Ruta fuera del proyecto.', 403);
  if (exists) { if (!fs.existsSync(target)) throw fail('No existe.', 404); if (fs.lstatSync(target).isSymbolicLink()) throw fail('Ruta fuera del proyecto.', 403); }
  return target;
}
function holdsRecords(target) {
  if (!fs.statSync(target).isDirectory()) return LOCKED.test(target);
  return fs.readdirSync(target, { withFileTypes: true }).some(e => LOCKED.test(e.name) || (e.isDirectory() && holdsRecords(path.join(target, e.name))));
}
// Qué está haciendo el motor, en palabras del trader (WS-0039: «mostrá qué se está haciendo», owner 16/10). Sólo la
// línea de actividad; el comando y su salida no se muestran.
const THINGS={option_chains:'la cadena de opciones',volatility_metrics:'volatilidad y próximo balance',candles:'la historia de precios',quote:'la cotización',trade:'el último precio',option_greeks:'los precios teóricos',earnings_history:'los balances pasados',gamma_exposure:'el GEX',gex_analysis:'el GEX',iv_rank:'el IV rank',implied_volatility:'la volatilidad por vencimiento',put_skew:'el skew'};
const KINDS={technical:'técnico',fundamental:'fundamental',macro:'macro',flow:'de flujo'};
function describeStep(tool,input){
  const cmd=String(input?.command||input?.cmd||''),file=String(input?.file_path||input?.path||'');
  if(tool==='Read'&&/mapa-[\w-]+\.md/.test(file))return 'Leyendo el mapa';
  if(/Write|Edit/.test(tool||'')&&/mapa-[\w-]+\.md/.test(file)||/mapa-[\w-]+\.md/.test(cmd)&&/>\s*["']?\S*mapa-[\w-]+\.md|Set-Content|Out-File|write_text|\.write\(/i.test(cmd))return 'Actualizando el mapa';
  if(/mapa-[\w-]+\.md/.test(cmd))return 'Leyendo el mapa';
  if(/Write|Edit/.test(tool||''))return /memory[\/]/.test(file)?'Actualizando la memoria del proyecto':'Guardando '+path.basename(file);
  if(tool==='Read')return 'Leyendo '+path.basename(file);
  if(tool==='Grep'||tool==='Glob')return 'Buscando en archivos';
  if(tool==='WebSearch'||tool==='WebFetch')return 'Buscando en la web';
  if(tool==='Skill')return 'Abriendo el método '+String(input?.skill||'');
  let m=cmd.match(/galecore get ([\w.]+)(?:[^|;&]*?--symbol[ =]"?([\w$]+))?/);
  if(m){const [area,name]=m[1].split('.'),sym=m[2]?' de '+m[2].replace('$',''):'';
    const thing=THINGS[name]||(area==='calendar'?'el calendario':area==='macro'||area==='rates'?'datos macro':area==='filings'?'los informes a la SEC':area==='account'?'tu cuenta real':area==='history'?'la historia del índice':'datos de GaleCore');
    return 'Trayendo '+thing+sym;}
  if((m=cmd.match(/analyze pack --kind (\w+)(?:[^|;&]*?--symbol[ =]"?(\w+))?/)))return 'Armando el perfil '+(KINDS[m[1]]||m[1])+(m[2]?' de '+m[2]:'');
  const steps=[[/kb search/,'Buscando antecedentes'],[/catalog --match/,'Eligiendo cómo responder'],[/state/,'Mirando el estado de tus estrategias'],[/profile show/,'Leyendo tu perfil'],[/story pack/,'Leyendo la historia del mercado'],[/gap add/,'Anotando un dato que falta'],[/(research|strategy) save|project add/,'Guardando el avance'],[/strategy (check|critique|sheet|controls)/,'Revisando la propuesta'],[/python[^|]*( -c | -\s|<<)/,'Calculando'],[/grep|cat|ls|find|Get-Content/,'Revisando archivos']];
  for(const [re,label] of steps)if(re.test(cmd))return label;
  return 'Trabajando';
}
// Owner 18/10-19/10: mientras trabaja, que se vea qué hace como en Claude Code: cada herramienta con su detalle
// (comando o archivo) y lo que el modelo va diciendo entre una y otra. Los últimos pasos del turno, no sólo el actual.
function stepDetail(tool,input){
  const file=String(input?.file_path||input?.path||'');
  if(file)return file.replace(/\\/g,'/').split('/').slice(-2).join('/');
  if(input?.pattern)return String(input.pattern);
  if(input?.query||input?.url)return String(input.query||input.url);
  const cmd=String(input?.command||input?.cmd||'').replace(/^"?[^"]*powershell(\.exe)?"?\s+-Command\s+(['"])([\s\S]*)\2\s*$/i,'$3').split(/\r?\n/)[0].replace(/^cd\s+("[^"]*"|\S+)\s*(&&|;)\s*/,'').replace(/python -B -m galecore_ai\.adapters\.cli/g,'galecore-ai').trim();
  const safe=cmd.replace(/(bearer|basic)\s+[^\s"']+/gi,'$1 •••').replace(/(api[_-]?key|token|password|secret)(\s*[:=]\s*)[^\s&"']+/gi,'$1$2•••');   // revisión 19/10: el detalle se guarda en el chat
  return safe.length>110?safe.slice(0,107)+'…':safe;
}
function pushStep(chat,step){const steps=chat.steps||(chat.steps=[]);const last=steps.at(-1);if(last&&last.label===step.label&&last.detail===step.detail)return;steps.push({...step,at:new Date().toISOString()});if(steps.length>14)steps.splice(0,steps.length-14);}
function setActivity(chat,label,detail=''){chat.activity=label;if(!label||label==='Pensando'||(label==='Trabajando'&&!detail))return;pushStep(chat,{label,detail});}
function setNote(chat,text){const t=String(text||'').replace(/\s+/g,' ').trim();if(!t)return;pushStep(chat,{label:t.length>160?t.slice(0,157)+'…':t,detail:'',kind:'note'});}
function redact(raw){
  return String(raw||'').replace(/\u001b\[[0-9;]*m/g,'').replace(/https?:\/\/[^\s"')]+/gi,u=>u.split(/[?#]/)[0])
    .replace(/\b(sk|pk|rk)-[A-Za-z0-9_-]{8,}/g,'[token]').replace(/\bBearer\s+[A-Za-z0-9._~+\/=-]+/gi,'Bearer [token]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_.-]+/g,'[token]').replace(/\b[A-Za-z0-9_-]{32,}\b/g,'[token]')
    .replace(/[A-Za-z]:\\[^\s"']+|\/(?:home|Users|srv|root)\/[^\s"']+/g,'[ruta]').trim();
}
// BF-0022: el motor salió con error. Traduce lo que dijo (stderr o evento de error del stream) a un mensaje en castellano con qué
// hacer. Nunca muestra el texto del motor: lo que no reconoce sale genérico y el detalle (redactado) va sólo a la consola. Pura salvo ese log.
const KNOWN_APPS=[[/interactive_brokers_ibkr|ibkr|interactive brokers/i,'IBKR'],[/iol_invertironline|invertironline|\bIoL\b/i,'IOL']];
function connectorName(text){
  for(const [re,name] of KNOWN_APPS)if(re.test(text))return name;
  const m=/mcp__(?:claude_ai_)?([A-Za-z0-9]+(?:_[A-Za-z0-9]+)*?)__/.exec(text)||/\b(?:app|connector|conector|server)\s*[`'"“]([^`'"”]{2,40})[`'"”]/i.exec(text);
  return m?m[1].replace(/_/g,' ').trim():'';
}
const HTTP=code=>new RegExp('(?:HTTP|status|code|error)[\\s:=]{0,3}'+code+'\\b|\\b'+code+'\\s+(?:Too Many|Unauthorized|Forbidden)','i');
function engineFailure(provider,raw){
  const name=provider==='codex'?'Codex':'Claude',account=provider==='codex'?'ChatGPT':'Claude';
  const text=String(raw||'').replace(/\u001b\[[0-9;]*m/g,'').trim();
  if(/usage limit|hit your .*limit|limit reached|rate.?limit|quota|too many requests/i.test(text)||HTTP(429).test(text))return 'Llegaste al límite de uso de '+name+'. Probá más tarde'+(provider==='codex'?' o seguí con Claude.':' o seguí con Codex.');
  const connectorAuth=/not (yet )?(authorized|connected|linked|accessible)|unauthori[sz]ed|needs?[ -]auth|authori[sz]ation (required|failed|needed)|requires? (auth|authori[sz]ation)|auth(entication)? (required|failed)|isAccessible|forbidden/i;
  const mentionsConnector=/\b(apps?|connectors?|conectores?|mcp)\b|mcp__|interactive_brokers|iol_invertironline/i;
  if((connectorAuth.test(text)||HTTP('40[13]').test(text))&&mentionsConnector.test(text)){
    const c=connectorName(text);
    return (c?c+' no está autorizado':'Un conector no está autorizado')+' en tu cuenta de '+account+': reconectalo en Configuración › Conectores o apagalo.';
  }
  if(/not logged in|log ?in required|please (log ?in|sign ?in|run .*login)|login (expired|required)|session (expired|invalid)|token (expired|invalid|revoked)|refresh.?token|invalid (api key|credentials)|unauthori[sz]ed|authentication (failed|required)/i.test(text)||HTTP(401).test(text))
    return 'Tu sesión de '+name+' venció: reconectala en Configuración › Proveedores de IA.';
  if(text)console.error('[lab] error del motor sin traducir ('+provider+'): '+redact(text).slice(0,300));
  return 'El motor se cortó por un error inesperado. Reintentá; si se repite, revisá Configuración › Conectores.';
}
function limitText(resetsAt){
  if(typeof resetsAt !== 'number') return 'Se terminó tu límite de uso de Claude. Probá más tarde o seguí con Codex.';
  const at = new Date(resetsAt * 1000), today = at.toDateString() === new Date().toDateString();
  const hour = at.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
  return 'Se terminó tu límite de uso de Claude. Vuelve ' + (today ? 'a las ' + hour : 'el ' + at.toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric' }) + ' a las ' + hour) + '; hasta entonces podés seguir con Codex.';
}
// Uso (WS-0067): sólo lo que el motor informa, por turno y sin estimar. Claude: `result.usage`, `modelUsage.<modelo>.contextWindow`,
// `total_cost_usd` y `rate_limit_event`; Codex: `turn.completed.usage` y telemetría de su sesión local.
function recordUsage(chat,turn,extra={}){
  const u=chat.usage||(chat.usage={turns:[]});
  u.turns.push({at:new Date().toISOString(),...turn});if(u.turns.length>500)u.turns.splice(0,u.turns.length-500);
  Object.assign(u,extra);
}
const num=v=>typeof v==='number'&&Number.isFinite(v)?v:undefined;
function sessionTail(file){
  const size=fs.statSync(file).size,fd=fs.openSync(file,'r'),len=Math.min(size,262144),buf=Buffer.alloc(len);
  try{fs.readSync(fd,buf,0,len,size-len);}finally{fs.closeSync(fd);}
  return buf.toString('utf8').split('\n');
}
// Los chats anteriores al registro de uso no tienen `usage`. Recuperar sólo la última llamada real de Claude:
// su fecha no cambia al abrir el chat, y no se deducen ventana de contexto ni cuotas del nombre del modelo.
function claudeLastUsage(nativeId,home=process.env.CLAUDE_CONFIG_DIR||path.join(os.homedir(),'.claude')){
  try{
    if(!UUID.test(String(nativeId||'')))return;
    const base=path.join(home,'projects');
    for(const dir of fs.readdirSync(base,{withFileTypes:true})){
      if(!dir.isDirectory())continue;
      const file=path.join(base,dir.name,nativeId+'.jsonl');if(!fs.existsSync(file))continue;
      const lines=sessionTail(file);
      for(let i=lines.length-1;i>=0;i--){
        let e;try{e=JSON.parse(lines[i]);}catch{continue;}
        const u=e.message?.usage,at=Date.parse(e.timestamp);
        if(e.type!=='assistant'||e.isSidechain||e.sessionId!==nativeId||!Number.isFinite(at)||!u)continue;
        if(num(u.input_tokens)===undefined||u.input_tokens<0||num(u.cache_read_input_tokens)===undefined||u.cache_read_input_tokens<0)continue;
        return{at:new Date(at).toISOString(),input:u.input_tokens+Math.max(0,num(u.cache_creation_input_tokens)||0)+u.cache_read_input_tokens,
          cached:u.cache_read_input_tokens,output:Math.max(0,num(u.output_tokens)||0)};
      }
    }
  }catch{/* Sin sesión legible: no fabricar uso ni modificar el chat. */}
}
function refreshClaudeUsage(chat){
  if(chat.provider!=='claude'||chat.usage?.turns?.length)return;
  const turn=claudeLastUsage(chat.nativeId);
  if(turn)(chat.usage||(chat.usage={turns:[]})).turns=[turn];
}
// Codex no manda sus límites por `exec --json`: los deja en el archivo de la sesión (`token_count.rate_limits`, % usado y hora
// de renovación de la ventana de 5 h y la semanal). Se lee lo último que escribió el motor, sin estimar; sin archivo, no se muestra.
function codexTelemetry(nativeId,home=process.env.CODEX_HOME||path.join(os.homedir(),'.codex')){
  try{
    if(!ID.test(String(nativeId||'')))return;
    const base=path.join(home,'sessions'),desc=d=>fs.readdirSync(d).sort().reverse();
    let file;
    for(const y of desc(base)){for(const m of desc(path.join(base,y))){for(const d of desc(path.join(base,y,m))){
      const hit=fs.readdirSync(path.join(base,y,m,d)).find(f=>f.endsWith(nativeId+'.jsonl'));if(hit){file=path.join(base,y,m,d,hit);break;}}
      if(file)break;}if(file)break;}
    if(!file)return;
    const lines=sessionTail(file).filter(l=>l.includes('"token_count"'));
    const telemetry={};
    for(let i=lines.length-1;i>=0;i--){
      let payload;try{payload=JSON.parse(lines[i])?.payload;}catch{continue;}
      if(payload?.type!=='token_count')continue;
      const info=payload.info,used=num(info?.last_token_usage?.total_tokens),window=num(info?.model_context_window);
      if(!telemetry.context&&used!==undefined&&used>=0&&window>0)telemetry.context={used,window};
      const rl=payload.rate_limits;
      if(!rl||telemetry.limit)continue;
      const windows={};
      for(const w of [rl.primary,rl.secondary]){
        if(!w||num(w.used_percent)===undefined||w.used_percent<0||![300,10080].includes(w.window_minutes))continue;
        windows[w.window_minutes===10080?'seven_day':'five_hour']={utilization:w.used_percent/100,resetsAt:num(w.resets_at)};
      }
      if(Object.keys(windows).length)telemetry.limit={windows};
      if(telemetry.context&&telemetry.limit)break;
    }
    if(Object.keys(telemetry).length)return telemetry;
  }catch{/* sin límites de Codex: el resto del uso se muestra igual */}
}
function codexLimits(nativeId,home){return codexTelemetry(nativeId,home)?.limit;}
function refreshCodexUsage(chat){
  if(chat.provider!=='codex')return;
  const telemetry=codexTelemetry(chat.nativeId);
  if(telemetry)Object.assign(chat.usage||(chat.usage={turns:[]}),telemetry);
}
function claudeUsage(chat,event){
  const u=event.usage;if(!u)return;
  const it=(Array.isArray(u.iterations)&&u.iterations.at(-1))||u;   // el contexto es el de la última vuelta, no la suma del turno
  const input=(num(u.input_tokens)||0)+(num(u.cache_read_input_tokens)||0)+(num(u.cache_creation_input_tokens)||0);
  const used=(num(it.input_tokens)||0)+(num(it.cache_read_input_tokens)||0)+(num(it.cache_creation_input_tokens)||0);
  const windows=Object.values(event.modelUsage||{}).map(m=>num(m?.contextWindow)).filter(Boolean);
  recordUsage(chat,{input,cached:num(u.cache_read_input_tokens)||0,output:num(u.output_tokens)||0,...(num(event.total_cost_usd)!==undefined?{costUsd:event.total_cost_usd}:{})},
    windows.length?{context:{used,window:Math.max(...windows)}}:{});
}
// Referencias del chat (WS-0107/0118, 08/12): lo que el trader eligió como contexto de la conversación (una cuenta, una
// posición, un gráfico con su período, un tablero…). Llegan estructuradas desde el monitor, se recortan acá y van al
// motor como un bloque al principio del pedido: lo que vio en pantalla, con su hora, y qué consultas lo amplían. No
// limitan la pregunta. Genérico por tipo: el Lab no conoce cada objeto, sólo el formato.
const REF_TEXT=(v,n)=>String(v??'').replace(/\s+/g,' ').trim().slice(0,n);
function refsOf(list){
  const out=[];let size=0;
  for(const r of (Array.isArray(list)?list:[]).slice(0,12)){
    if(!r||typeof r!=='object')continue;
    const ref={id:REF_TEXT(r.id,120),kind:REF_TEXT(r.kind,40),label:REF_TEXT(r.label,80),summary:REF_TEXT(r.summary,900),
      tools:(Array.isArray(r.tools)?r.tools:[]).slice(0,6).map(t=>REF_TEXT(t,160)).filter(Boolean),...(r.at?{at:REF_TEXT(r.at,40)}:{})};
    if(!ref.id||!ref.label)continue;
    size+=ref.label.length+ref.summary.length+ref.tools.join('').length;if(size>6000)break;
    out.push(ref);
  }
  return out;
}
function refsBlock(refs){
  if(!refs.length)return '';
  return '[Referencias que eligió el trader para esta conversación: lo que estaba viendo en GaleCore, con su hora. Son el punto de partida, no limitan la pregunta: si pregunta otra cosa, respondé eso. Para más detalle o datos frescos, consultá GaleCore.]\n'
    +refs.map(r=>'- '+r.label+(r.kind?' ('+r.kind+')':'')+(r.summary?': '+r.summary:'')+(r.at?' · visto '+r.at:'')+(r.tools.length?' · para ampliar: '+r.tools.join(' · '):'')).join('\n');
}
// «/skill» y «@agente» del chat (WS-0067): el trader elige una pieza de su espacio (o compartida con él) o una skill de la plataforma (se lee del repo) y el Lab se la indica al
// motor con el mismo mecanismo de siempre: leerla con `space show <tipo>/<clave>`. Igual para Claude y Codex (D-0014).
function mentionLine(list,root){
  const items=(Array.isArray(list)?list:[]).slice(0,8).filter(m=>m&&(m.kind==='skill'||m.kind==='agent')&&/^[\w.-]{1,80}$/.test(String(m.key||'')))
    .map(m=>({kind:m.kind,key:String(m.key),source:m.source,title:String(m.title||m.key).replace(/\s+/g,' ').slice(0,80)}))
    .filter(m=>m.source!=='platform'||(m.kind==='skill'&&root&&fs.existsSync(platformSkillFile(root,m.key))));   // de plataforma: la key tiene que existir en config/skills
  if(!items.length)return '';
  return '[El trader indicó: '+items.map(m=>{
    if(m.source==='platform')return 'aplicá la skill «'+m.title+'» (leela en '+platformSkillFile(root,m.key)+' y seguila)';
    return (m.kind==='skill'?'aplicá la skill «':'trabajá con el agente «')+m.title+'» (leela con `space show '+m.kind+'/'+m.key+'` y seguila)';
  }).join('; ')+'.]';
}
// Skills de la plataforma (BF-0024): se leen en vivo de galecore-ai/config/skills, las que figuran en catalog.yaml.
const platformSkillFile=(root,key)=>path.join(root,'galecore-ai','config','skills',key,'SKILL.md');
function frontmatter(text){
  const m=/^---\r?\n([\s\S]*?)\r?\n---/.exec(text);const out={};if(!m)return out;
  const lines=m[1].split(/\r?\n/);
  for(let i=0;i<lines.length;i++){
    const k=/^([\w-]+):\s*(.*)$/.exec(lines[i]);if(!k)continue;
    let v=k[2].trim();
    if(/^[>|][+-]?$/.test(v)){const parts=[];while(i+1<lines.length&&/^\s+\S/.test(lines[i+1]))parts.push(lines[++i].trim());v=parts.join(' ');}
    out[k[1]]=v.replace(/^(["'])(.*)\1$/,'$2');
  }
  return out;
}
function platformSkills(root){
  const base=path.join(root,'galecore-ai','config','skills');
  let catalog='';try{catalog=fs.readFileSync(path.join(root,'galecore-ai','config','catalog.yaml'),'utf8');}catch{return [];}
  const keys=[...new Set([...catalog.matchAll(/^\s*skill:\s*skills\/([\w.-]+)\/SKILL\.md\s*$/gm)].map(m=>m[1]))];
  const out=[];
  for(const key of keys){
    const dir=path.join(base,key);if(!fs.existsSync(path.join(dir,'SKILL.md')))continue;
    const files={};
    const walk=(d,rel)=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){
      const r=rel?rel+'/'+e.name:e.name;
      if(e.isDirectory()){walk(path.join(d,e.name),r);continue;}
      if(!e.isFile()||e.name==='history.yaml'||e.name==='__pycache__')continue;
      const buf=fs.readFileSync(path.join(d,e.name));if(buf.includes(0)||buf.length>500000)continue;   // sólo texto
      files[r]=buf.toString('utf8');}};
    walk(dir,'');
    const fm=frontmatter(files['SKILL.md']);
    out.push({key,title:fm.display_name||key,description:fm.description||'',version:fm.version||'',files});
  }
  return out;
}
// Segundo plano (WS-0067). Claude informa los subagentes y los comandos en segundo plano con eventos `system`
// (`task_started`, `task_progress`, `task_updated`, `task_notification`; los pasos del subagente traen `parent_tool_use_id`).
// Las tareas internas de un subagente (`owned_by_subagent`) no se muestran. Codex no informa nada parecido.
function consumeTask(chat,event){
  const tasks=chat.tasks||(chat.tasks=[]);
  const find=id=>tasks.find(t=>t.id===id);
  if(event.subtype==='task_started'&&!event.owned_by_subagent&&event.task_id){
    if(!find(event.task_id))tasks.push({id:event.task_id,kind:event.task_type==='local_agent'?'agent':'command',label:String(event.description||'').slice(0,120),...(event.subagent_type?{agentType:String(event.subagent_type)}:{}),status:'running'});
    if(tasks.length>12)tasks.splice(0,tasks.length-12);
  }
  const t=find(event.task_id);if(!t)return;
  if(event.subtype==='task_progress'){t.last=String(event.description||'').slice(0,110);if(num(event.usage?.total_tokens)!==undefined)t.tokens=event.usage.total_tokens;if(num(event.usage?.tool_uses)!==undefined)t.tools=event.usage.tool_uses;}
  if(event.subtype==='task_updated'&&event.patch?.status)t.status=String(event.patch.status);
  if(event.subtype==='task_notification'){t.status=String(event.status||'completed');if(event.summary)t.summary=String(event.summary).slice(0,200);}
}
function consumeEvent(chat, event, provider) {
  if(provider === 'codex') {
    if(event.type === 'thread.started') chat.nativeId = event.thread_id;
    // Owner 19/10: Codex narra en mensajes propios («Voy a comparar…»); sólo el último del turno es la respuesta, los
    // anteriores pasan a los pasos, como con Claude.
    if(event.type === 'item.completed' && event.item?.type === 'agent_message') {
      const prev=chat.messages.at(-1);
      if(chat.turnStartedAt&&prev?.role==='assistant'&&prev.turn===chat.turnStartedAt){chat.messages.pop();setNote(chat,prev.text);}
      chat.messages.push({id:crypto.randomUUID(),role:'assistant',text:event.item.text,at:new Date().toISOString(),...(chat.turnStartedAt?{turn:chat.turnStartedAt}:{})});
    }
    if(event.type === 'item.started') { const input=event.item?.type === 'command_execution' ? {command:event.item.command} : event.item?.type === 'file_change' ? {file_path:(event.item.changes||[])[0]?.path} : null;
      setActivity(chat, input ? describeStep(input.command ? 'Bash' : 'Write', input) : 'Pensando', input ? stepDetail('Bash', input) : ''); }
    if(event.type === 'item.completed' && event.item?.type === 'reasoning') setNote(chat, event.item.text);
    // BF-0022: una app de ChatGPT sin autorizar no corta el turno: la herramienta vuelve con connector_auth_failure. Se avisa cuál es.
    const authFail=event.type === 'item.completed' && event.item?.type === 'mcp_tool_call' ? event.item.result?._meta?._codex_apps?.connector_auth_failure : null;
    if(authFail?.is_auth_failure) chat.notice=(authFail.connector_name||'Un conector')+' no está autorizado en tu cuenta de ChatGPT: reconectalo en Configuración › Conectores o apagalo.';
    if(event.type === 'turn.completed' && event.usage) recordUsage(chat,{input:num(event.usage.input_tokens)||0,cached:num(event.usage.cached_input_tokens)||0,output:num(event.usage.output_tokens)||0});
    if(event.type === 'turn.completed')refreshCodexUsage(chat);
    if(event.type === 'turn.failed' || event.type === 'error') chat.error = engineFailure('codex', event.error?.message || event.message || '');
  } else {
    if(event.session_id) chat.nativeId = event.session_id;
    if(event.type === 'system' && /^task_/.test(event.subtype||'')) consumeTask(chat,event);
    if(event.type === 'assistant' && !event.parent_tool_use_id) {
      // WS-0027: los textos intermedios son narración interna («Now try the CLI…»), llegan en eventos propios y no
      // van al chat. En el chat queda sólo la respuesta final del turno (evento `result`).
      // Owner 19/10: la narración intermedia no va al chat como mensaje, pero sí a los pasos, como en Claude Code.
      for(const c of event.message?.content || []){
        if(c.type==='text'&&(event.message.content.some(x=>x.type==='tool_use')||event.message.stop_reason==='tool_use')) setNote(chat,c.text);
        if(c.type==='tool_use') setActivity(chat,describeStep(c.name,c.input),stepDetail(c.name,c.input));
      }
    }
    // Owner 24/10: si se terminó el límite de la suscripción, decirlo y cuándo vuelve (no «revisá permisos»).
    if(event.type === 'rate_limit_event' && event.rate_limit_info?.status === 'rejected') chat.limitResetsAt = event.rate_limit_info.resetsAt || true;
    if(event.type === 'rate_limit_event' && event.rate_limit_info){const i=event.rate_limit_info,w=i.unifiedWindows||{};
      (chat.usage||(chat.usage={turns:[]})).limit={status:i.status,resetsAt:num(i.resetsAt),utilization:num(i.utilization),type:i.rateLimitType,
        windows:Object.fromEntries(Object.entries(w).map(([k,v])=>[k,{utilization:num(v?.utilization),resetsAt:num(v?.resetsAt)}]))};}
    if(event.type === 'result') claudeUsage(chat,event);
    const limited = chat.limitResetsAt || (event.type === 'result' && event.is_error && /hit your .*limit|usage limit|rate.?limit/i.test(String(event.result || '')));
    if(event.type === 'result' && !event.is_error && event.result) chat.messages.push({id:crypto.randomUUID(),role:'assistant',text:event.result,at:new Date().toISOString()});
    if(event.type === 'result' && event.is_error) chat.error = limited ? limitText(chat.limitResetsAt) : engineFailure('claude', event.result || (event.errors||[]).join('\n'));
    // Con el Lab como host los permisos se preguntan en el chat; lo que el trader negó no es un error.
    const refused = (event.permission_denials || []).filter(d => !(chat.refused || []).includes(d.tool_use_id));
    // Owner 27/10: una regla del Lab (p. ej. no escribir en galecore-ai/) frena un paso aunque esté en Auto; si el turno
    // terminó, no es una falla: aviso de una línea con el paso, sin marcar el chat como fallido.
    if(event.type === 'result' && !event.is_error && refused.length) { const d = refused[0], detail = stepDetail(d.tool_name, d.tool_input); chat.notice = 'Un paso quedó sin hacer porque el Lab no lo permite' + (detail ? ' («' + detail + '»)' : '') + '; siguió por otro lado.'; }
  }
}
// Mapa de la idea (WS-0039): una página memory/mapa-<tema>.md que el agente reescribe en el turno. El Lab sólo anota
// cuál tocó cada chat y la sirve separada en secciones; no hay otra llamada al modelo.
const MAPA=/^mapa-[\w-]+\.md$/;
function latestMapa(dir,since){
  const mem=path.join(dir,'memory');if(!fs.existsSync(mem))return null;
  const found=fs.readdirSync(mem).filter(f=>MAPA.test(f)).map(f=>({f,t:fs.statSync(path.join(mem,f)).mtimeMs})).filter(x=>x.t>=since).sort((a,b)=>b.t-a.t)[0];
  return found?'memory/'+found.f:null;
}
function readMapa(dir,rel){
  const file=safeFile(dir,rel);
  return {path:rel,updatedAt:fs.statSync(file).mtime.toISOString(),...parseMapa(fs.readFileSync(file,'utf8'))};
}
function parseMapa(text){
  // Secciones fijas del diseño (Hipótesis, Objetivo, Entrada… Datos, Evidencia); las reglas y los datos van en tablas.
  // «- valor · qué es» = cifra grande; un bloque ```grafico con JSON = la serie que sostiene la evidencia, con su fuente.
  let title='';const intro=[],sections=[];let chart=null;
  for(const raw of text.split(/\r?\n/)){const line=raw.trim();
    if(chart!==null){if(line.startsWith('```')){try{const c=JSON.parse(chart);if(sections.length&&Array.isArray(c.series))sections.at(-1).chart=c;}catch{ /* JSON roto: sin gráfico */ }chart=null;}else chart+=raw+'\n';continue;}
    if(!line)continue;
    if(/^```grafico/.test(line)){chart='';continue;}
    if(/^# /.test(line)&&!title&&!sections.length){title=line.slice(2).trim();continue;}
    if(/^## /.test(line)){sections.push({heading:line.slice(3).trim(),lines:[]});continue;}
    if(!sections.length){intro.push(line);continue;}
    // Tablas markdown (owner 17/10: el mapa como la solapa Diseño): primera fila = encabezado, la de guiones se salta.
    if(line.startsWith('|')){const cells=line.replace(/^\||\|$/g,'').split('|').map(c=>c.trim());const sec=sections.at(-1);
      if(cells.every(c=>/^:?-{2,}:?$/.test(c)))continue;if(!sec.table)sec.table={head:cells,rows:[]};else sec.table.rows.push(cells);continue;}
    const item=line.replace(/^[-*]\s+/,''),mark=/^✓/.test(item)?'ok':/^✗/.test(item)?'missing':null;
    sections.at(-1).lines.push({mark,text:mark?item.slice(1).trim():item});
  }
  return {title,intro,sections};
}
// Proyecto sin tipo (WS-0071): workspace.json lleva strategies:[nombres]. Al leer se migra el formato viejo
// (type:'strategy' + strategyName → strategies:[strategyName]; el resto → []). La API sólo devuelve strategies.
const strategiesOf=(meta,fallback)=>Array.isArray(meta?.strategies)?[...new Set(meta.strategies.filter(n=>typeof n==='string'&&ID.test(n)))]:meta?.type==='strategy'?[typeof meta.strategyName==='string'&&ID.test(meta.strategyName)?meta.strategyName:fallback]:[];
const derived=(id,strategies)=>({strategies});
// Modos de permisos por motor (WS-0083). Ninguno saltea permisos: un modo desconocido (bypassPermissions, danger-full-access…)
// cae al seguro, nunca llega crudo al CLI. 'manual' y 'auto' son los de antes (compatibilidad con el front viejo).
const PERMISSION_MODES = { claude: ['default', 'acceptEdits', 'auto', 'plan'], codex: ['read-only', 'workspace-write', 'auto'] };
function permissionMode(provider, raw) {
  const engine = provider === 'codex' ? 'codex' : 'claude', safe = engine === 'codex' ? 'workspace-write' : 'default';
  return PERMISSION_MODES[engine].includes(raw) ? raw : safe;
}

function createWorkspaces({ root, kb, local, binaries, environment, legacyProjects, legacySessions, execute = execFile, spawnProcess = spawn, refreshBinaries = () => {}, autoSync = false, curation = process.env.GALECORE_LAB_CURATION === '1', curationDelayMs = 5 * 60 * 1000, now = Date.now, request, sessionFile, update = () => null, onAgentRequest = () => {}, contextDir = path.join(root, 'galecore-lab', 'context'), catalogTimeoutMs = 20000 }) {
  const AUTO_SYNC_EVERY_MS = 12 * 60 * 60 * 1000; let lastAutoSync = 0;   // hora del último sync automático (arranque o apertura)
  // Curaduría de memoria (WS-0106): sólo en el Lab del servidor. Abrir el Lab la lanza en segundo plano; la regla real
  // (≥12 h desde la última, a lo sumo 2 por día) la decide `task serve --on-use` con los eventos guardados: acá sólo un
  // freno de 1 h para no lanzar procesos de más. El arranque no cuenta como uso.
  // BF-0020: no arranca en el momento de abrir (el trader suele escribir enseguida) sino `curationDelayMs` después, y
  // sólo con el VPS 5 min sin chat; si hay chat, reintenta cada minuto. Un error se anota en el log del Lab.
  const CURATION_EVERY_MS = 60 * 60 * 1000; let lastCuration = 0, curationWaiting = false;
  const curationTry = () => {
    if (!chatQuiet(now())) { curationWaiting = true; setTimeout(curationTry, 60 * 1000).unref?.(); return; }
    curationWaiting = false;
    sharing.cli(['task', 'serve', '--on-use'], 30 * 60 * 1000)   // 30 min: el lock de la tarea (LOCK_STALE_MINUTES)
      .then(r => { for (const x of r?.runs || []) if (x.status === 'ERROR' || x.status === 'FAILED') console.error('[curaduría]', JSON.stringify(x)); })
      .catch(e => console.error('[curaduría] task serve --on-use falló:', e?.message || e));
  };
  const curationNow = () => { lastCuration = now(); if (curationWaiting) return; if (curationDelayMs > 0) setTimeout(curationTry, curationDelayMs).unref?.(); else curationTry(); };
  const autoSyncNow = () => { lastAutoSync = now(); sharing.syncAll(listProjects, { busy }).catch(() => {}); };
  const metadata = path.join(local,'lab-projects.json'), chatDir=path.join(local,'chats'), removedDir=path.join(local,'chats-borradas');
  // Nombre y archivado de cada proyecto, elegidos por el usuario en la lista (no tocan su carpeta ni sus registros).
  const overridesFile=path.join(local,'lab-project-overrides.json');
  fs.mkdirSync(chatDir,{recursive:true});
  let registry=read(metadata,[]);
  const jobs=new Map();
  const shellProjects=new Map();
  const designReads=new Map();
  function designFingerprint(name) {
    const dir=path.join(kb,'strategies',name), digest=crypto.createHash('sha256');
    const files=fs.existsSync(dir)?fs.readdirSync(dir).filter(f=>/^\d+\.\d+\.\d+\.(proposal|approval|critique)\.json$/.test(f)).sort():[];
    for(const file of files){digest.update(file);digest.update(fs.readFileSync(path.join(dir,file)));}
    const log=path.join(kb,'projects',name+'.json');if(fs.existsSync(log))digest.update(fs.readFileSync(log));
    return digest.digest('hex');
  }
  async function readStrategy(p, design, strategy) {
    if(p.externalStrategy)return {missing:true,reason:'El diseño referenciado no está incluido en esta copia compartida.'};
    const fingerprint=design?designFingerprint(strategy):null;
    const cached=designReads.get(strategy);
    if(design&&cached?.fingerprint===fingerprint)return cached.promise;
    const promise=new Promise((resolve,reject)=>execute('python',['-B','-m','galecore_ai.adapters.cli','project',design?'design':'show','strategy:'+strategy],{cwd:root,env:environment(),windowsHide:true,timeout:60000,maxBuffer:2*1024*1024},(e,out)=>{
      let data;try{data=JSON.parse(out);}catch{return reject(fail('No se pudo leer la estrategia desde el harness.',502));}
      if(e&&!data.current){if(String(data.error||'').includes('no strategy named'))return resolve({missing:true});if(!data.integrity_failed?.length)return reject(fail('No se pudo verificar la estrategia con el harness.',502));}
      try{if(design&&designFingerprint(strategy)!==fingerprint)return reject(fail('La estrategia cambió durante la lectura. Volvé a actualizar.',409));}catch{return reject(fail('Los archivos cambiaron durante la lectura. Volvé a actualizar.',409));}
      resolve(data);
    }));
    if(design){const entry={fingerprint,promise};designReads.set(strategy,entry);promise.catch(()=>{if(designReads.get(strategy)===entry)designReads.delete(strategy);});}
    return promise;
  }
  const chatFiles=()=>fs.readdirSync(chatDir).filter(f=>UUID.test(f.replace('.json','')) && f.endsWith('.json'));
  const loadChat=id=>{if(!UUID.test(id))throw fail('Conversación desconocida.',404);const c=read(path.join(chatDir,id+'.json'),null);if(!c)throw fail('Conversación desconocida.',404);return c;};
  const saveChat=c=>atomic(path.join(chatDir,c.id+'.json'),c);
  for(const f of chatFiles()){const c=read(path.join(chatDir,f),null);if(c?.state==='running'){c.state='interrupted';c.activity='Servicio reiniciado';saveChat(c);}}
  function listProjects(){
    const old=legacyProjects().map(p=>({...p,...derived(p.id,p.id==='portfolio'?[]:[p.id])}));
    const descriptors=[];
    for(const folder of ['workspaces','strategies']){
      const base=path.join(kb,folder);if(!fs.existsSync(base))continue;
      for(const entry of fs.readdirSync(base,{withFileTypes:true})){
        if(!entry.isDirectory()||!ID.test(entry.name))continue;
        const dir=path.join(base,entry.name);if(!fs.realpathSync(dir).startsWith(fs.realpathSync(kb)+path.sep))continue;
        const syncState=read(path.join(dir,'.sync.json'),null);
        const received=!!syncState;
        const meta=read(path.join(dir,'workspace.json'),null)||(syncState?.projectName?{id:entry.name,label:syncState.projectName,...(syncState.kind==='strategy'?{type:'strategy'}:{})}:null);
        if(!meta)continue;
        if(received&&meta.strategyName===meta.id&&meta.id!==entry.name)meta.strategyName=entry.name;
        if(received&&folder==='strategies')meta.strategyName=entry.name;
        const strategies=strategiesOf(meta,entry.name);
        const externalStrategy=received&&(!syncState.owner||syncState.owner!==syncState.context?.user)&&folder==='workspaces'&&strategies.length>0&&!strategies.includes(entry.name);
        if((meta.id===entry.name||received)&&typeof meta.label==='string'&&meta.label.length<=100&&(folder!=='strategies'||strategies.length))descriptors.push({id:entry.name,label:meta.label,relative:folder+'/'+entry.name,...(externalStrategy?{...derived(entry.name,strategies),externalStrategy:true}:derived(entry.name,strategies)),dir});
      }
    }
    const all=old.map(p=>({...p,...registry.find(r=>r.id===p.id),...descriptors.find(d=>d.id===p.id)}));
    for(const p of descriptors)if(!all.some(o=>o.id===p.id))all.push(p);
    // Una estrategia con carpeta propia no abre un proyecto aparte si otro proyecto ya la declara (strategyName en su workspace.json).
    const declared=new Set(descriptors.flatMap(d=>d.strategies.filter(n=>n!==d.id)));
    for(let i=all.length-1;i>=0;i--)if(declared.has(all[i].id)&&!descriptors.some(d=>d.id===all[i].id))all.splice(i,1);
    for(const p of registry){if(all.some(o=>o.id===p.id)||!p.relative)continue;const dir=path.join(kb,p.relative);if(fs.existsSync(dir) && fs.realpathSync(dir).startsWith(fs.realpathSync(kb)+path.sep))all.push({...p,dir});}
    const overrides=read(overridesFile,{});
    return all.map(p=>({...p,...(overrides[p.id]?.label?{label:overrides[p.id].label}:{}),...(overrides[p.id]?.archived?{archived:true}:{})}));
  }
  function setOverride(id,change){const all=read(overridesFile,{});all[id]={...all[id],...change};atomic(overridesFile,all);}
  // Borra la carpeta del proyecto (sólo dentro de knowledge/workspaces|strategies) y lo que cuelga: seguimientos, registro,
  // investigaciones que lo nombran, tareas (canceladas con el harness) y conversaciones (a chats-borradas/).
  async function removeProject(p){
    const kbReal=fs.realpathSync(kb), inside=(d,sub)=>{try{const r=fs.realpathSync(d);return r.startsWith(path.join(kbReal,sub)+path.sep);}catch{return false;}};
    const dirs=['workspaces','strategies'].map(f=>path.join(kb,f,p.id)).filter(d=>fs.existsSync(d)&&!fs.lstatSync(d).isSymbolicLink()&&inside(d,path.basename(path.dirname(d))));
    if(!dirs.length||!ID.test(p.id)){setOverride(p.id,{archived:true});return {archived:true};}
    const named=new RegExp('^([0-9]{4}-[0-9]{2}-[0-9]{2}-)?('+p.id+'|'+p.id.replace(/_/g,'-')+')([^a-z0-9_-]|$)','i'), gone=[...dirs];
    const research=path.join(kb,'research');
    if(fs.existsSync(research))for(const f of fs.readdirSync(research))if(named.test(f))gone.push(path.join(research,f));
    for(const f of projectResearch(kb,p.id))if(!gone.includes(path.join(research,f)))gone.push(path.join(research,f));
    for(const x of [path.join(kb,'followups',p.id),path.join(kb,'projects',p.id+'.json')])if(fs.existsSync(x))gone.push(x);
    const cancelled=[], tasksDir=path.join(kb,'tasks');
    for(const t of fs.existsSync(tasksDir)?fs.readdirSync(tasksDir):[]){
      const def=read(path.join(tasksDir,t,'task.json'),null);if(def?.strategy!==p.id||def.status==='cancelled')continue;
      await new Promise((ok,bad)=>execute('python',['-B','-m','galecore_ai.adapters.cli','task','cancel',t,'--prompt','Proyecto '+p.id+' eliminado en el Lab'],{cwd:root,env:environment(),windowsHide:true,timeout:60000},e=>e?bad(fail('No se pudo cancelar la tarea '+t+'; el proyecto no se borró.',502)):ok()));
      cancelled.push(t);
    }
    fs.mkdirSync(removedDir,{recursive:true});
    for(const f of chatFiles()){const c=read(path.join(chatDir,f),null);if(c?.project===p.id)fs.renameSync(path.join(chatDir,f),path.join(removedDir,f));}
    for(const x of gone)fs.rmSync(x,{recursive:true,force:true});
    const reg=registry.filter(r=>r.id!==p.id);if(reg.length!==registry.length){registry=reg;atomic(metadata,registry);}
    const ov=read(overridesFile,{});if(ov[p.id]){delete ov[p.id];atomic(overridesFile,ov);}
    let commit=null;
    if(fs.existsSync(path.join(kb,'.git'))){
      const rel=gone.map(x=>path.relative(kb,x).split(path.sep).join('/')), git=(...a)=>new Promise(ok=>execute('git',['-C',kb,...a],{windowsHide:true,timeout:60000},(e,out)=>ok(e?null:String(out).trim())));
      const staged=[];for(const r of rel)if(await git('add','-A','--',r)!==null)staged.push(r);   // lo que nunca se versionó no está en el commit
      if(staged.length&&await git('commit','-m','lab: proyecto '+p.id+' eliminado','--',...staged)!==null)commit=await git('rev-parse','--short','HEAD');
    }
    return {deleted:true,archived:true,cancelled,removed:gone.map(x=>path.relative(kb,x).split(path.sep).join('/')),commit};
  }
  function project(id){const p=listProjects().find(p=>p.id===id);if(!p)throw fail('Proyecto desconocido.',404);return p;}
  function readOverview(p){
    return new Promise((resolve,reject)=>execute('python',['-B','-m','galecore_ai.adapters.cli','project','overview',p.id],{cwd:root,env:environment(),windowsHide:true,timeout:60000,maxBuffer:2*1024*1024},(e,out)=>{
      let parsed;try{parsed=JSON.parse(out);}catch{return reject(fail('No se pudo leer la portada del proyecto desde el harness.',502));}
      // Proyectos de estrategia o heredados no tienen workspace.json en el harness: portada vacía (sólo conversaciones), no error.
      if(!parsed?.project&&/^no project /.test(String(parsed?.error||'')))return resolve({project:p.id,label:p.label,agents:[],alerts:[],strategies:[],files:[],boards:[]});
      if(e&&!parsed?.project)return reject(fail('No se pudo leer la portada del proyecto desde el harness.',502));
      resolve(parsed);
    }));
  }
  // La clave del símbolo es la misma del gráfico (WS-0144, 80011e23): sin espacios y en mayúsculas.
  const symbolKey=value=>String(value||'').trim().toUpperCase();
  // WS-0144 (ajuste del contrato): portadas en paralelo con tope fijo; el catálogo de compartidos sólo si alguna copia
  // recibida publica el símbolo, con tiempo máximo. Si falla o tarda, esas copias no se muestran: nunca de más.
  const LINKS_CONCURRENCY=4;
  async function inBatches(items,limit,run){
    const queue=[...items];
    await Promise.all(Array.from({length:Math.min(limit,queue.length)},async()=>{while(queue.length)await run(queue.shift());}));
  }
  async function instrumentLinks(raw){
    let symbol;try{symbol=symbolKey(decodeURIComponent(raw));}catch{throw fail('Símbolo inválido (ej. SPY).');}
    if(!/^[A-Z0-9][A-Z0-9.\-\/]{0,11}$/.test(symbol))throw fail('Símbolo inválido (ej. SPY).');
    const partial=[],found=[];let catalogReads=0;
    const visible=listProjects().filter(p=>!p.archived);
    await inBatches(visible,LINKS_CONCURRENCY,async p=>{
      let data;try{data=await readOverview(p);}catch{partial.push({source:'harness',project:p.id,label:p.label,reason:'No se pudo leer la portada del proyecto.'});return;}
      const strategies=(data.strategies||[]).filter(s=>!s.shared_without_design&&symbolKey(s.symbol)===symbol)
        .map(s=>({id:s.id,name:s.name||s.id,stage:s.stage??null,mode:s.mode??null}));
      if(!strategies.length)return;
      const shared=sharing.inThisEnvironment(p);
      // Todas las estrategias del proyecto: un agente que sirve a otra de ellas no se presenta como vínculo de este símbolo.
      const strategyIds=(data.strategies||[]).map(s=>s.id).filter(Boolean);
      found.push({id:p.id,label:p.label,shared,mine:!shared||sharing.isMine(p),strategies,strategyIds,agents:data.agents||[]});
    });
    // Una copia recibida vale sólo si GaleCore todavía la comparte con este usuario.
    let projects=found;
    if(found.some(p=>!p.mine)){
      let allowed=null,timer;catalogReads=1;
      try{
        const late=new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('timeout')),catalogTimeoutMs);});
        const listing=await Promise.race([sharing.catalog({projectsOf:listProjects}),late]);
        allowed=new Set(listing.projects.filter(r=>r.local&&!r.removed&&r.member!==false&&!r.needsConfirmation).map(r=>r.local));
      }catch{partial.push({source:'shared',reason:'No se pudo confirmar con GaleCore qué proyectos siguen compartidos.'});}
      finally{clearTimeout(timer);}
      projects=found.filter(p=>p.mine||(allowed&&allowed.has(p.id)));
    }
    projects.sort((a,b)=>String(a.label).localeCompare(String(b.label),'es'));
    partial.sort((a,b)=>String(a.project||'').localeCompare(String(b.project||'')));
    return {symbol,projects,partial,reads:{projects:visible.length,overviews:visible.length,catalog:catalogReads,concurrency:LINKS_CONCURRENCY}};
  }
  function createProject(body){
    const label=String(body.label||'').trim(), type=body.type||'analysis';   // owner 19/10: se crea sólo con nombre; la estrategia llega por intención (mark_strategy.py)
    if(!label || label.length>100 || !TYPES.includes(type))throw fail('Indicá el nombre del proyecto.');
    const slug=label.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_|_$/g,'').slice(0,60);
    // adopt: la carpeta de la estrategia ya la creó el CLI (duplicar) y cuenta como proyecto legado; sólo se le da el proyecto, sin tocar lo que tiene.
    const adopt=body.adopt===true&&type==='strategy';
    if(!ID.test(slug) || (adopt?registry.some(p=>p.id===slug):listProjects().some(p=>p.id===slug)))throw fail('Ya existe ese proyecto o el nombre no es válido.',409);
    const relative=(type==='strategy'?'strategies/':'workspaces/')+slug, dir=path.join(kb,relative);
    if(fs.existsSync(dir)&&!(adopt&&!fs.existsSync(path.join(dir,'workspace.json'))))throw fail('La carpeta ya existe. No se modificó su contenido.',409);
    fs.mkdirSync(path.dirname(dir),{recursive:true});
    if(!fs.realpathSync(path.dirname(dir)).startsWith(fs.realpathSync(kb)+path.sep))throw fail('Carpeta fuera del conocimiento local.',403);
    fs.mkdirSync(dir,{recursive:adopt});
    fs.writeFileSync(path.join(dir,'README.md'),'# '+label+'\n\nWorkspace de '+(type==='strategy'?'estrategia':type==='personal'?'trabajo personal':'análisis')+'.\n\nLos resultados y memorias se guardan acá. Las conversaciones permanecen en el historial local del Lab.\n',{flag:'wx'});
    fs.writeFileSync(path.join(dir,'AGENTS.md'),'# Convenciones de '+label+'\n\nTrabajá en este proyecto. Leé README.md y memory/README.md (el criterio vigente, por tema) y recuperá antecedentes antes de preguntar.\nUsá galecore-ai/ para memoria canónica y GaleCore (galecore-app/) para datos/cálculos financieros.\n'+'No guardes secretos. No mezcles cambios de otros proyectos. Guardar no aprueba ni despliega.\n',{flag:'wx'});
    fs.mkdirSync(path.join(dir,'memory'),{recursive:true});if(type!=='personal')fs.writeFileSync(path.join(dir,'memory','README.md'),'# Memoria de '+label+'\n\nCriterio vigente del proyecto, una página por tema. Índice:\n\n',{flag:'wx'});fs.mkdirSync(path.join(dir,'files'),{recursive:true});
    const strategies=type==='strategy'?[slug]:[], p={id:slug,label,relative,...derived(slug,strategies)};fs.writeFileSync(path.join(dir,'workspace.json'),JSON.stringify({id:slug,label,relative,strategies},null,2)+'\n',{flag:'wx'});registry.push(p);atomic(metadata,registry);return p;
  }
  // Un workspace personal explícito y separado del conocimiento financiero compartido.
  if(!listProjects().some(p=>p.id==='personal'))createProject({label:'Personal',type:'personal'});
  // Proyectos compartidos (WS-0064): el CLI del harness sincroniza; acá sólo se dispara y se avisa si hubo conflictos.
  const sharing=createSharing({root,kb,environment,execute,...(request&&{request}),...(sessionFile&&{sessionFile})});
  const busy=p=>[...jobs.values()].some(j=>j.project===p.id)||shellProjects.has(p.id);
  const publicProject=({dir,...p})=>sharing.inThisEnvironment({dir})?{...p,shared:true,following:sharing.isFollowing({dir}),mine:sharing.isMine({dir}),syncNotice:sharing.notice(p),lastSync:sharing.lastSync({dir}),...sharing.health({dir,...p})}:p;
  // Las conversaciones de prueba (origin «prueba») no se listan: el trader ve sólo las suyas.
  function listChats(){return chatFiles().map(f=>read(path.join(chatDir,f),null)).filter(c=>c&&c.origin!=='prueba').map(({messages,usage,...c})=>({...c,messageCount:messages.length}));}
  // Al abrir una conversación nueva en un proyecto, el final de la anterior del mismo proyecto (ya guardada por el Lab):
  // retomar sin depender de que el modelo haya guardado (WS-0029 H8). No genera datos nuevos.
  function previousTail(chat){
    const prev=chatFiles().map(f=>read(path.join(chatDir,f),null)).filter(c=>c&&c.project===chat.project&&c.id!==chat.id&&(c.messages||[]).some(m=>m.role==='assistant')).sort((a,b)=>String(b.createdAt||'').localeCompare(String(a.createdAt||'')))[0];
    if(!prev)return '';
    const tail=prev.messages.slice(-4).map(m=>(m.role==='user'?'Trader: ':'Respuesta: ')+m.text).join('\n\n').slice(-4000);
    return 'Final de la conversación anterior de este proyecto («'+prev.title+'»), para retomar sin preguntar (lo vigente está en memory/ y en los registros):\n'+tail;
  }
  // Los scripts de contexto del producto (galecore-lab/context) los corre el Lab, no el motor (D-0014).
  // Asíncrono para no frenar el servidor; si falla o tarda más de un minuto, avisa sin perder los otros bloques (WS-0059).
  // lab-server pasa la carpeta real (junto al Lab): en el VPS el Lab vive en /srv/galecore/lab, no bajo `root`, y no
  // había ni contexto ni respaldo (WS-0113).
  function script(name,input){
    const label={'session_context.py':'hechos del momento','match_request.py':'capacidad del pedido'}[name];
    const missing=label?'['+label+'] contexto no disponible: falló su preparación.':name==='commit_knowledge.py'?'este turno no se respaldó: falló el script de respaldo.':'';
    const file=path.join(contextDir,name);
    if(!fs.existsSync(file)){console.error('[lab] falta '+file);return Promise.resolve(missing);}
    return new Promise(done=>{
      let out='',timedOut=false;const proc=spawn('python',[file],{cwd:input.cwd,env:{...environment(),GALECORE_KNOWLEDGE_DIR:kb},windowsHide:true});
      const timer=setTimeout(()=>{timedOut=true;proc.kill();},60000);
      proc.stdout.setEncoding('utf8');proc.stdout.on('data',d=>{out+=d;});proc.stderr.on('data',()=>{});
      proc.on('error',()=>{clearTimeout(timer);done(missing);});proc.on('close',code=>{clearTimeout(timer);done([out.trim(),code!==0||timedOut?missing:''].filter(Boolean).join('\n'));});
      proc.stdin.end(JSON.stringify(input));
    });
  }
  // Lo único propio de cada motor: cómo recibe el contexto, cómo limita navegador y conectores, y cómo retoma
  // (D-0014). El resto (qué contexto, qué datos, qué se guarda) es igual para todos. El contexto va por archivo, no por
  // la línea de comando (Windows la corta en ~32.000 caracteres); el archivo se borra al terminar el turno.
  function engineArgs(chat,p,context,mode){
    if(chat.provider==='codex'){
      const brokers=codexConnectors(local);
      if(brokers)context+=brokers.instructions;
      // Sin esto Codex espera los comandos de a 1 s y cada espera es una vuelta entera del modelo (WS-0123).
      context+=CODEX_WAITS;
      const added=[...(brokers?[{name:'instrucciones de los brókers conectados',size:Buffer.byteLength(brokers.instructions)}]:[]),{name:'cómo esperar los comandos (Codex)',size:Buffer.byteLength(CODEX_WAITS)}];
      // Codex no lee instrucciones de un archivo suelto: van como perfil (<CODEX_HOME>/<nombre>.config.toml, -p).
      const name='galecore-lab-'+chat.id, file=path.join(environment().CODEX_HOME||path.join(os.homedir(),'.codex'),name+'.config.toml');
      fs.mkdirSync(path.dirname(file),{recursive:true});
      fs.writeFileSync(file,'developer_instructions = '+JSON.stringify(context)+'\n');
      // Búsqueda web sí (GaleCore primero, PRODUCT.md); navegador no; brokers sólo con opt-in local de consulta;
      // red para la API local de GaleCore;
      // escribe en el proyecto y en knowledge/.
      const sandbox=['-c','web_search="live"','--disable','browser_use','--disable','computer_use','--disable','in_app_browser',...(brokers?brokers.args:['--disable','apps']),
        '-c','sandbox_workspace_write.network_access=true','-c','sandbox_workspace_write.writable_roots='+JSON.stringify([kb])];
      // Instrucciones base propias en vez de las de Codex (28 k de programación y diseño web en cada vuelta, WS-0123).
      // Si el archivo falta, Codex usa las suyas en vez de fallar el turno.
      const instructions=path.join(__dirname,'codex-instructions.md');
      const base=fs.existsSync(instructions)?['-c','model_instructions_file='+JSON.stringify(instructions)]:[];
      if(base.length)added.push({name:'instrucciones base del Lab para Codex',size:fs.statSync(instructions).size});
      const args=['--no-daemon','exec','--json','--skip-git-repo-check','-p',name,...base,...modelFlags(chat),...(mode==='auto'?['--approve-for-me']:[]),...sandbox];
      // --approve-for-me ya usa el sandbox workspace-write y Codex rechaza los dos juntos (0.164): en Auto no va --sandbox.
      // `exec resume` no tiene --sandbox: ahí el sandbox del modo (p. ej. read-only) va como -c, antes de `resume`.
      const box=mode==='auto'?[]:chat.nativeId?['-c','sandbox_mode='+JSON.stringify(mode)]:['--sandbox',mode];
      return {file,added,args:chat.nativeId?[...args,...box,'resume',chat.nativeId,'-']:[...args,...box,'-C',p.dir,'-']};
    }
    // Claude: con la configuración propia del Lab (CLAUDE_CONFIG_DIR, fuente `user`: sin los plugins ni hooks de la PC); los conectores de claude.ai se cargan y se niegan los apagados en Configuración (WS-0091); los permisos
    // (web después de GaleCore, sin tocar el código) salen de knowledge/.claude/settings.json. Sonnet/medium por defecto
    // (GALECORE_LAB_MODEL / GALECORE_LAB_EFFORT).
    const broker=claudeConnectors(local);
    if(broker)context+=broker.instructions;
    const added=broker?.instructions?[{name:'instrucciones de los brókers conectados',size:Buffer.byteLength(broker.instructions)}]:[];
    const file=path.join(local,'contexts',chat.id+'.md');fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,context);
    // Un solo --settings: el del producto con las reglas del usuario (lab-permissions.js) y las de IOL si va.
    const settings=mergedSettings(kb,local);
    const guard=protectedRules({root,kb,local});
    for(const k of ['allow','deny'])settings.permissions[k]=[...new Set([...(settings.permissions[k]||[]),...broker[k],...(guard[k]||[])])];
    const settingsFile=path.join(local,'contexts',chat.id+'.settings.json');fs.writeFileSync(settingsFile,JSON.stringify(settings));
    // stdio mantiene los permisos en el chat también en CLI anteriores a --permission-prompts.
    // Los modos son los de PERMISSION_MODES: nunca bypassPermissions.
    const args=['-p',...modelFlags(chat),'--input-format','stream-json','--output-format','stream-json','--verbose','--append-system-prompt-file',file,
      '--permission-prompt-tool','stdio','--permission-mode',mode,
      '--setting-sources','user,project,local','--settings',settingsFile];
    return {file,added,args:chat.nativeId?[...args,'--resume',chat.nativeId]:args};
  }
  function send(chat, words, options={}){
    const mode=permissionMode(chat.provider,options.mode);
    const p=project(chat.project);
    if(sharing.isRunning(p))throw fail('El proyecto está sincronizando. Esperá a que termine para enviar.',409);
    if(jobs.has(chat.id))throw fail('La conversación está respondiendo.',409);
    if(jobs.size>=4)throw fail('Hay cuatro conversaciones trabajando.',409);
    if(!binaries[chat.provider])throw fail('El motor no está instalado.',409);
    // Legacy chats have no recoverable original model metadata. Freeze the fallback once,
    // before the next send; subsequent environment changes cannot alter this selection.
    if(chat.model === undefined || chat.effort === undefined){Object.assign(chat,normalize(chat.provider,chat),{selectionSource:'legacy-fallback'});saveChat(chat);}
    const ask={id:crypto.randomUUID(),role:'user',text:words,at:new Date().toISOString(),...(options.attachments?.length?{attachments:options.attachments}:{}),...(options.refs?.length?{refs:options.refs,refsText:options.refsText}:{})};chat.messages.push(ask);
    if(!chat.titleLocked&&chat.messages.filter(m=>m.role==='user').length===1)chat.title=(words||options.attachments?.[0]?.replace(/^adjuntos\/\d+-/,'')||'Adjunto').replace(/\s+/g,' ').slice(0,65);
    chat.state='running';chat.error=null;chat.notice=null;chat.activity='Pensando';chat.steps=[];chat.permission=null;chat.refused=[];chat.tasks=[];delete chat.limitResetsAt;chat.mode=mode;chat.turnStartedAt=Date.now()-1000;saveChat(chat);
    const skill=path.join(root,'galecore-lab','skills','lab-strategy-bootstrap','SKILL.md');
    const mapaSkill=path.join(root,'galecore-lab','skills','mapa','SKILL.md');
    const agentesSkill=path.join(root,'galecore-lab','skills','agentes-nube','SKILL.md');
    const crearSkill=path.join(root,'galecore-ai','config','skills','capability-builder','SKILL.md');
    // El método de diseño es una sola copia, en galecore-ai/config/skills.
    const designSkill=path.join(root,'galecore-ai','config','skills','strategy-design','SKILL.md');
    // El contexto del turno, igual para cualquier motor y cualquier tipo de proyecto (owner 15/10: «no importa el
    // proveedor ni el modelo»; Personal sin filtro). Capas (D-0012, D-0014): final de la conversación anterior
    // (estrategia), núcleo PRODUCT.md, proyecto, hechos del momento y capacidad del pedido. Las reglas del entorno
    // (knowledge/AGENTS.md) y las del proyecto (su AGENTS.md) las lee cada motor solo desde la carpeta.
    const product=fs.readFileSync(path.join(root,'galecore-ai','PRODUCT.md'),'utf8');
    const mine=p.strategies||[];
    const resume=mine.length&&!chat.nativeId?previousTail(chat):'';  // sólo estrategia: en cartera los pedidos son sueltos
    const here='Proyecto: '+p.id+', carpeta '+p.dir+'.'+(fs.existsSync(path.join(p.dir,'AGENTS.md'))?' Leé AGENTS.md de este proyecto.':'')+' Si el usuario quiere construir una estrategia o trabajar una en un símbolo, aplicá la skill '+skill+' (el método de diseño, strategy_design, está en '+designSkill+': es la única copia; no busques otra).'+(p.id==='personal'?'':' Estrategias de este proyecto: '+(mine.length?mine.join(', '):'ninguna todavía')+'. Si la conversación va hacia una estrategia, vinculala sin preguntar: si es sobre lo mismo que una de las que ya tiene, seguí esa; si no, es nueva. Decilo en la misma línea en que la anotás y corré python "'+path.join(root,'galecore-lab','mark_strategy.py')+'" <nombre> desde esta carpeta (nombre en minúsculas con guion bajo, p. ej. bonos_ar; una estrategia ya existente no se duplica y una que es de otro proyecto se rechaza) y seguí; no abras otro proyecto.')+' Registrarla no es estrategia aprobada; el bootstrap no despliega.'+' Si el trader pide el mapa de una estrategia («armame el mapa de …»), aplicá la skill '+mapaSkill+'; no armes ni reescribas mapas por tu cuenta en los demás turnos.'+' Si el trader pide un agente que corra solo («creame un agente que…»), aplicá la skill '+agentesSkill+'.'+' Si el trader pide una skill con código (un cálculo reutilizable), aplicá la skill '+crearSkill+' (sección «Skill con código»).';
    const job={proc:null,project:p.id,chat,asks:new Map()};jobs.set(chat.id,job);let done=false;const started=chat.turnStartedAt;
    // BF-0020: el chat nunca espera ni se rechaza; su marca frena las tareas de fondo mientras corre y 5 min después.
    touchChatMark();job.mark=setInterval(touchChatMark,60*1000);job.mark.unref?.();
    function finish(code,stderr=''){if(done)return;done=true;jobs.delete(chat.id);clearInterval(job.mark);touchChatMark();chat.permission=null;for(const t of chat.tasks||[])if(t.status==='running')t.status='ended';chat.state=chat.state==='cancelled'?'cancelled':code===0&&!chat.error?'idle':'failed';chat.activity='';if(code!==0&&!chat.error&&chat.state!=='cancelled')chat.error=engineFailure(chat.provider,stderr);try{const m=latestMapa(p.dir,started);if(m)chat.mapa=m;}catch{ /* sin mapa, el chat sigue */ }saveChat(chat);if(job.file)fs.rmSync(job.file,{force:true});for(const x of ['.settings.json'])fs.rmSync(path.join(local,'contexts',chat.id+x),{force:true});script('commit_knowledge.py',{cwd:p.dir}).then(out=>{if(!out)return;console.error('[lab] respaldo de knowledge/: '+out);chat.notice=[chat.notice,'Respaldo: '+out].filter(Boolean).join(' ');saveChat(chat);});   /* una falla de respaldo nunca queda callada (WS-0113) */try{onAgentRequest();}catch{ /* el aviso es best-effort */ }}
    Promise.all([script('session_context.py',{prompt:words,cwd:p.dir}),script('match_request.py',{prompt:words,cwd:p.dir})]).then(([facts,asked])=>{
      if(chat.state==='cancelled')return finish(1);
      const context=[resume,product,here,facts,asked].filter(Boolean).join('\n\n');
      const engine=engineArgs(chat,p,context,mode);job.file=engine.file;
      // Lo mide el arnés de pruebas y lo ve el trader en «Qué recibió el modelo» (WS-0129): el pedido tal cual (menciones,
      // aviso de reemplazo), los hechos y la capacidad; lo fijo y lo que suma el adaptador del motor, por nombre y tamaño.
      ask.context={...(options.preface?{preface:options.preface}:{}),facts,asked,fixed:{product:Buffer.byteLength(product),project:p.id,projectSize:Buffer.byteLength(here),...(resume?{resume:Buffer.byteLength(resume)}:{}),...(engine.added?.length?{adapter:engine.added}:{})}};saveChat(chat);
      const proc=job.proc=spawnProcess(binaries[chat.provider],engine.args,{cwd:p.dir,env:engineEnvironment({...environment(),GALECORE_HOST_PROVIDER:chat.provider||'',GALECORE_HOST_MODEL:chat.model||'',GALECORE_CHAT_ID:chat.id||'',GALECORE_PROJECT_ID:p.id||'',...(chat.provider==='codex'?{}:{BASH_DEFAULT_TIMEOUT_MS:'300000',BASH_MAX_TIMEOUT_MS:'600000'})}),windowsHide:true,stdio:['pipe','pipe','pipe']});
      const decoder=new StringDecoder('utf8');let pending='';
      const claude=chat.provider!=='codex';
      job.write=o=>{if(!proc.stdin.destroyed&&!proc.stdin.writableEnded)proc.stdin.write(JSON.stringify(o)+'\n');};
      // Un pedido de permiso queda en el chat hasta que el trader responde (POST /chats/<id>/permission); los otros pedidos
      // de control no los usa el Lab y se contestan con error para que el motor no espere.
      const control=e=>{
        if(e.request?.subtype!=='can_use_tool'){job.write({type:'control_response',response:{subtype:'error',request_id:e.request_id,error:'El Lab no atiende '+e.request?.subtype}});return;}
        const r=e.request;job.asks.set(e.request_id,r);
        const mcp=describeMcp(local,r.tool_name);
        chat.permission={id:e.request_id,tool:r.tool_name,label:mcp?mcp.connector+' › '+mcp.label:describeStep(r.tool_name,r.input),detail:stepDetail(r.tool_name,r.input)||r.description||'',always:!!mcp||(r.permission_suggestions||[]).length>0,...(mcp?{connector:mcp.connector,toolLabel:mcp.label}:{})};
        chat.activity='Esperando tu permiso';saveChat(chat);
      };
      proc.stdout.on('data',chunk=>{pending+=decoder.write(chunk);if(pending.length>2*1024*1024){proc.kill();chat.error='La salida superó el límite del chat.';return;}let end;while((end=pending.indexOf('\n'))>=0){const line=pending.slice(0,end);pending=pending.slice(end+1);try{const e=JSON.parse(line);if(claude&&e.type==='control_request'){control(e);continue;}if(claude&&e.type==='control_response')continue;if(claude&&e.type==='system'&&e.subtype==='init'){try{recordClaudeInit(local,e);}catch{ /* el catálogo se actualiza en el próximo turno */ }}consumeEvent(chat,e,chat.provider);if(claude&&e.type==='result')proc.stdin.end();saveChat(chat);}catch{ /* Sólo eventos JSON, sin mostrar transcripciones internas. */ }}});
      let stderrBuf='';proc.stderr.on('data',d=>{stderrBuf+=String(d);});proc.on('error',()=>{chat.error='No se pudo iniciar el motor local.';finish(1);});proc.on('close',code=>{if(stderrBuf.trim())console.error('[lab] stderr de '+chat.provider+':\n'+stderrBuf.slice(0,2000));if(pending.trim()){try{consumeEvent(chat,JSON.parse(pending),chat.provider);}catch{}}finish(code,stderrBuf);});
      if(claude){job.write({type:'control_request',request_id:'init-'+chat.id,request:{subtype:'initialize'}});job.write({type:'user',message:{role:'user',content:options.prompt||words},parent_tool_use_id:null,session_id:''});}
      else proc.stdin.end((options.prompt||words)+'\n');
    }).catch(()=>{chat.error='No se pudo iniciar el motor local.';finish(1);});
    return chat;
  }
  const codexLogin=createCodexLogin({binary:()=>{refreshBinaries();return binaries.codex||null;},spawnProcess});
  const claudeLogin=createClaudeLogin({binary:()=>{refreshBinaries();return binaries.claude||null;},spawnProcess});
  const connectorOpts=()=>({local,binary:binaries.claude,codexBinary:binaries.codex,env:engineEnvironment(environment()),spawnProcess});
  async function route(req,res,url,json,readBody){
    const parts=url.pathname.split('/').filter(Boolean);
    // WS-0098: versiones, editar (versión nueva), activar y duplicar estrategias desde la ficha (CLI del harness, sin shell).
    if(parts[0]==='strategies'&&parts.length>=3&&parts.length<=5){
      const NAME=/^[a-z0-9_]{1,80}$/,VER=/^\d+\.\d+\.\d+$/,USER=/^[A-Za-z0-9._@-]{1,60}$/,NEW=/^[a-z][a-z0-9_]{2,59}$/;
      // Los mensajes del harness que la ficha puede ver, en castellano; lo que no se conoce se dice genérico y deja el original en `detail`.
      const KNOWN=[[/INVALID/,'La versión no pasó la verificación (INVALID) y no se puede usar.'],[/no such strategy version/i,'Esa versión de la estrategia no existe.'],[/already has versions|already exists/i,'Ese nombre ya está tomado: elegí otro.'],[/name the versions|names? version|version\(s\)/i,'El texto de la estrategia nombra otra versión; hay que corregirlo antes.'],[/sesión|session|GaleCore (rechaz|no )|no se desplegó|frenala|vigente/i,null],[/not a valid strategy name/i,'El nombre no es válido.'],[/no se edita desde la ficha|no tiene ese parámetro|tiene que ser|no hay cambios/,null]];
      const translate=raw=>{const text=String(raw||'');for(const [re,es] of KNOWN)if(re.test(text))return es===null?{error:text}:{error:es,detail:text};return {error:'El harness rechazó la operación.',detail:text};};
      const cli=args=>new Promise(resolve=>execute('python',['-B','-m','galecore_ai.adapters.cli','strategy',...args],{cwd:root,env:environment(),windowsHide:true,timeout:60000,maxBuffer:2*1024*1024},(e,out)=>{
        let data;try{data=JSON.parse(out);}catch{data=null;}
        if(!e&&data)return resolve({ok:true,data});
        if(data&&typeof data==='object'&&!Array.isArray(data)){const {error,...rest}=data;return resolve({ok:false,status:e?.code===2?400:409,data:{...rest,...translate([error,...(Array.isArray(data.problems)?data.problems:[]).filter(x=>!String(error||'').includes(x))].filter(Boolean).join(': '))}});}
        resolve({ok:false,status:500,data:{error:'No se pudo leer la respuesta del harness.'}});
      }));
      const name=parts[1];
      const bad=(m)=>{json(res,400,{error:m});return true;};
      const reply=r=>{json(res,r.ok?200:r.status,r.data);return true;};
      if(req.method==='GET'&&parts.length===3&&parts[2]==='versions'){
        if(!NAME.test(name))return bad('Nombre de estrategia no válido.');
        return reply(await cli(['versions','--name',name]));
      }
      if(req.method==='GET'&&parts.length===5&&parts[2]==='versions'&&parts[4]==='editable'){
        if(!NAME.test(name))return bad('Nombre de estrategia no válido.');
        if(!VER.test(parts[3]))return bad('Versión no válida.');
        return reply(await cli(['editable','--ref','strategy:'+name+'/'+parts[3]]));
      }
      // «Renombrar»: el nombre de la versión es un dato aparte (no toca la spec ni crea versión); vacío lo borra.
      if(req.method==='POST'&&parts.length===5&&parts[2]==='versions'&&parts[4]==='label'){
        const version=parts[3],b=await readBody(req)||{},{user,label}=b;
        if(!NAME.test(name))return bad('Nombre de estrategia no válido.');
        if(!VER.test(version))return bad('Versión no válida.');
        if(typeof user!=='string'||!USER.test(user))return bad('Usuario no válido.');
        if(typeof label!=='string'||label.length>60||/[\r\n]/.test(label))return bad('El nombre tiene hasta 60 caracteres, en una línea.');
        return reply(await cli(['label','--ref','strategy:'+name+'/'+version,'--label',label]));
      }
      // «Editar» = versión nueva con parámetros numéricos cambiados; nunca pisa una existente.
      if(req.method==='POST'&&parts.length===5&&parts[2]==='versions'&&parts[4]==='revise'){
        const version=parts[3],b=await readBody(req)||{},{user,changes,reason}=b;
        if(!NAME.test(name))return bad('Nombre de estrategia no válido.');
        if(!VER.test(version))return bad('Versión no válida.');
        if(typeof user!=='string'||!USER.test(user))return bad('Usuario no válido.');
        if(!changes||typeof changes!=='object'||Array.isArray(changes)||!Object.keys(changes).length)return bad('No hay cambios para guardar.');
        const sets=[];
        for(const [k,v] of Object.entries(changes)){
          if(!/^[a-z0-9_/]+$/.test(k))return bad('Parámetro no válido.');
          if(!((typeof v==='number'&&Number.isFinite(v))||(typeof v==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(v))))return bad('Valor no válido para '+k+': tiene que ser un número o una hora HH:MM.');
          sets.push('--set',k+'='+v);
        }
        if(reason!==undefined&&(typeof reason!=='string'||reason.length>500))return bad('El motivo tiene hasta 500 caracteres.');
        return reply(await cli(['revise','--ref','strategy:'+name+'/'+version,...sets,...(reason?['--reason',reason]:[]),'--host-provider','monitor','--host-model','ficha']));
      }
      // «Activar esta versión»: el clic confirmado es la aprobación del owner (sin crítica; sólo este camino) y deja la versión corriendo en SHADOW.
      if(req.method==='POST'&&parts.length===5&&parts[2]==='versions'&&parts[4]==='activate'){
        const version=parts[3],b=await readBody(req),user=b&&b.user,ref='strategy:'+name+'/'+version;
        if(!NAME.test(name))return bad('Nombre de estrategia no válido.');
        if(!VER.test(version))return bad('Versión no válida.');
        if(typeof user!=='string'||!USER.test(user))return bad('Usuario no válido.');
        const listed=await cli(['versions','--name',name]);
        if(!listed.ok)return reply(listed);
        const found=(listed.data.versions||[]).find(v=>v.version===version);
        if(!found){json(res,404,{error:'Esa versión de la estrategia no existe.'});return true;}
        if(!found.approved){
          const ap=await cli(['approve','--without-critique','--ref',ref,'--owner-words','Activada desde la ficha por '+user+', con confirmación en pantalla: '+name+' '+version+' en SHADOW','--host-provider','monitor','--host-model','ficha']);
          if(!ap.ok)return reply(ap);
        }
        const dep=await cli(['deploy','--without-critique','--ref',ref]);
        if(!dep.ok)return reply({...dep,data:{...dep.data,error:(found.approved?'':'La versión quedó aprobada pero no activa. ')+dep.data.error,approved:true}});
        return reply(dep);
      }
      if(req.method==='POST'&&parts.length===3&&parts[2]==='duplicate'){
        const b=await readBody(req)||{},{version,newName,user}=b;
        if(!NAME.test(name))return bad('Nombre de estrategia no válido.');
        if(typeof version!=='string'||!VER.test(version))return bad('Versión no válida.');
        if(typeof newName!=='string'||!NEW.test(newName)||newName.includes('__')||newName.endsWith('_'))return bad('Nombre nuevo no válido.');
        if(typeof user!=='string'||!USER.test(user))return bad('Usuario no válido.');
        const r=await cli(['duplicate','--ref','strategy:'+name+'/'+version,'--as',newName,'--host-provider','monitor','--host-model','ficha']);
        if(!r.ok)return reply(r);
        const created=createProject({label:newName,type:'strategy',adopt:true});
        if(created.id!==newName){json(res,500,{error:'El proyecto creado no coincide con la estrategia duplicada.'});return true;}
        json(res,200,{ref:r.data.ref,duplicatedFrom:r.data.duplicatedFrom||r.data.duplicated_from||'strategy:'+name+'/'+version,projectId:created.id});return true;
      }
    }
    // Conectores por motor (WS-0091): GaleCore va siempre; el resto se prende o apaga por motor y por conector (lab-brokers.js).
    // WS-0106: estado de los motores y login de Codex contra este Lab.
    if(url.pathname==='/providers/auth'&&req.method==='GET'){refreshBinaries();json(res,200,{providers:await Promise.all(['codex','claude'].map(id=>authStatus(id,binaries[id]||null,execute))),codexLoginPending:codexLogin.pending(),claudeLoginPending:claudeLogin.pending()});return true;}
    if(url.pathname==='/providers/codex/login'&&req.method==='POST'){try{json(res,200,await codexLogin.start());}catch(e){json(res,e.status||500,{error:e.message});}return true;}
    if(url.pathname==='/providers/codex/login/cancel'&&req.method==='POST'){codexLogin.cancel();json(res,200,{ok:true});return true;}
    if(url.pathname==='/providers/claude/login'&&req.method==='POST'){try{json(res,200,await claudeLogin.start());}catch(e){json(res,e.status||500,{error:e.message});}return true;}
    if(url.pathname==='/providers/claude/login/code'&&req.method==='POST'){try{const b=await readBody(req)||{};claudeLogin.submit(b.code);json(res,200,{ok:true});}catch(e){json(res,e.status||500,{error:e.message});}return true;}
    if(url.pathname==='/providers/claude/login/cancel'&&req.method==='POST'){claudeLogin.cancel();json(res,200,{ok:true});return true;}
    if(url.pathname==='/connectors'&&req.method==='GET'){json(res,200,await listConnectors(connectorOpts()));return true;}
    if(url.pathname==='/connectors'&&req.method==='POST'){
      const b=await readBody(req);
      if(!['claude','codex'].includes(b.engine)||typeof b.id!=='string'||typeof b.enabled!=='boolean')throw fail('Indicá el motor, el conector y si querés prenderlo o apagarlo.');
      if(!await knownConnector(connectorOpts(),b.engine,b.id))throw fail('Ese conector no está en la lista del motor.',404);
      setConnector(local,b.engine,b.id,b.enabled);json(res,200,{engine:b.engine,id:b.id,enabled:b.enabled});return true;
    }
    // BF-0022: permiso por herramienta (Siempre permitir / Pedir aprobación / Nunca), una o todo un grupo (read|write).
    if(url.pathname==='/connectors/tools'&&req.method==='POST'){
      const b=await readBody(req);
      if(!['claude','codex'].includes(b.engine)||typeof b.id!=='string'||(typeof b.tool!=='string'&&typeof b.group!=='string'))throw fail('Indicá el motor, el conector, la herramienta o el grupo y el permiso.');
      const changed=await setToolMode(connectorOpts(),b.engine,b.id,typeof b.tool==='string'?{tool:b.tool}:{group:b.group},b.value);
      json(res,200,{engine:b.engine,id:b.id,value:b.value,tools:changed});return true;
    }
    // Reglas de permisos de Claude Code: las del producto (fijas) y las del usuario (lab-permissions.js).
    if(url.pathname==='/permissions/claude'&&req.method==='GET'){json(res,200,permissionRules(kb,local));return true;}
    if(url.pathname==='/permissions/claude'&&req.method==='POST'){saveUserRules(local,await readBody(req),fail);json(res,200,permissionRules(kb,local));return true;}
    if(req.method==='GET' && url.pathname==='/workspaces'){if(autoSync&&now()-lastAutoSync>AUTO_SYNC_EVERY_MS)autoSyncNow();if(autoSync&&curation&&now()-lastCuration>=CURATION_EVERY_MS)curationNow();   // al abrir el Lab, si el último fue hace más de 12 h; en segundo plano
      const shown=listProjects().filter(p=>!p.archived);json(res,200,{projects:shown.map(publicProject),chats:listChats().filter(c=>shown.some(p=>p.id===c.project)),chatOptions:modelOptions(),update:update(),defaultProvider:process.env.GALECORE_LAB_PROVIDER==='claude'?'claude':'codex',providers:['codex','claude'].map(id=>({id,label:id==='codex'?'Codex':'Claude Code',installed:!!binaries[id]}))});return true;}
    if(req.method==='POST' && url.pathname==='/workspaces'){json(res,201,createProject(await readBody(req)));return true;}
    if(req.method==='GET' && url.pathname==='/workspaces/users'){json(res,200,await sharing.searchUsers(url.searchParams.get('q')));return true;}
    if(req.method==='GET' && url.pathname==='/skills/platform'){json(res,200,{skills:platformSkills(root)});return true;}
    if(req.method==='GET' && url.pathname==='/workspaces/shared'){json(res,200,await sharing.catalog({busy,projectsOf:listProjects}));return true;}
    if(req.method==='POST' && url.pathname==='/workspaces/sync'){json(res,200,await sharing.syncAll(listProjects,{busy}));return true;}
    if(req.method==='POST' && parts[0]==='shared-projects'&&parts.length===3&&['subscribe','pause','add'].includes(parts[2])){
      if(parts[2]==='add'){json(res,200,await sharing.add(parts[1],listProjects,{busy}));return true;}
      json(res,200,await sharing.subscribe(parts[1],parts[2]==='subscribe',listProjects,{busy}));return true;
    }
    if(parts[0]==='workspaces'&&parts[1]&&['sharing','share','access','unshare','sync','notice'].includes(parts[2])&&parts.length===3){
      const p=project(parts[1]);
      if(req.method==='GET'&&parts[2]==='sharing'){json(res,200,{...(await sharing.status(p)),notice:sharing.notice(p)});return true;}
      if(req.method!=='POST')return false;
      if(parts[2]==='share'){json(res,200,await sharing.share(p,await readBody(req),{busy}));return true;}
      if(parts[2]==='access'){json(res,200,await sharing.setAccess(p,await readBody(req),{busy}));return true;}
      if(parts[2]==='unshare'){json(res,200,await sharing.unshare(p,await readBody(req)));return true;}
      if(parts[2]==='notice'){sharing.clearNotice(p);json(res,200,{cleared:true});return true;}
      if(!sharing.isShared(p))throw fail('Este proyecto no está compartido.',409);
      const summary=await sharing.sync(p,{busy});json(res,200,{...summary,notice:sharing.notice(p)});return true;
    }
    if(req.method==='POST'&&parts[0]==='workspaces'&&parts[1]&&(parts[2]==='rename'||parts[2]==='archive')&&parts.length===3){
      const p=project(parts[1]);
      if(sharing.isRunning(p))throw fail('El proyecto se está sincronizando; volvé a intentar en un momento.',409);   // un turno del chat no bloquea mover piezas
      if(parts[2]==='rename'){const label=String((await readBody(req)).label||'').trim();if(!label||label.length>100)throw fail('Indicá un nombre de hasta 100 caracteres.');setOverride(p.id,{label});json(res,200,{...publicProject(p),label});return true;}
      // Eliminar un proyecto lo borra de verdad con lo que cuelga de él (WS-0063); queda un commit en knowledge/ para deshacerlo.
      if(p.id==='personal')throw fail('El espacio personal no se elimina.');
      if(p.id==='portfolio')throw fail('Cartera no se elimina.');
      if([...jobs.values()].some(j=>j.project===p.id))throw fail('El proyecto tiene una conversación respondiendo.',409);
      json(res,200,await removeProject(p));return true;
    }
    if(req.method==='POST'&&parts[0]==='workspaces'&&parts[2]==='files'&&parts[3]&&parts.length===4){
      const p=project(parts[1]), b=await readBody(req), op=parts[3];
      if(sharing.isRunning(p))throw fail('El proyecto se está sincronizando; volvé a intentar en un momento.',409);   // un turno del chat no bloquea mover piezas
      if(op==='write'){
        const target=projectPath(p.dir,b.path,{editable:true});const text=String(b.text??'');
        if(!TEXT.test(target))throw fail('Sólo se editan archivos de texto (md, txt, csv, yaml, py).');
        if(Buffer.byteLength(text)>512*1024)throw fail('El archivo supera 512 KB.',413);
        if(b.create&&fs.existsSync(target))throw fail('Ya existe un archivo con ese nombre.',409);
        if(!b.create&&!fs.existsSync(target))throw fail('No existe.',404);
        fs.writeFileSync(target,text);json(res,200,{path:b.path});return true;
      }
      if(op==='mkdir'){const target=projectPath(p.dir,b.path);if(fs.existsSync(target))throw fail('Ya existe.',409);fs.mkdirSync(target);json(res,201,{path:b.path});return true;}
      if(op==='rename'){
        const from=projectPath(p.dir,b.from,{exists:true,editable:true}), to=projectPath(p.dir,b.to,{editable:true});
        if(fs.existsSync(to))throw fail('Ya existe uno con ese nombre.',409);if(holdsRecords(from))throw fail('La carpeta tiene registros del harness; no se mueve desde Archivos.',403);
        fs.renameSync(from,to);json(res,200,{path:b.to});return true;
      }
      if(op==='delete'){
        const target=projectPath(p.dir,b.path,{exists:true,editable:true});
        if(holdsRecords(target))throw fail('Tiene registros del harness; no se borra desde Archivos.',403);
        fs.rmSync(target,{recursive:true});json(res,200,{deleted:b.path});return true;
      }
      throw fail('Operación desconocida.',404);
    }
    // Al elegir un proyecto sin conversación, el panel muestra el último mapa del proyecto.
    if(req.method==='GET'&&parts[0]==='workspaces'&&parts[1]&&parts[2]==='mapa'&&parts.length===3){
      const dir=project(parts[1]).dir, rel=latestMapa(dir,0);
      json(res,200,{mapa:rel?readMapa(dir,rel):null});return true;}
    if(req.method==='GET'&&parts[0]==='workspaces'&&parts[2]==='strategy'){
      const p=project(parts[1]); if(!p.strategies?.length&&!p.externalStrategy)throw fail('Este proyecto no tiene estrategias.');
      const asked=url.searchParams.get('name');
      if(asked&&!(p.strategies||[]).includes(asked)&&!p.externalStrategy)throw fail('Esa estrategia no es de este proyecto.',404);
      const value=await readStrategy(p,url.searchParams.get('view')==='design',asked||p.strategies?.[0]);json(res,200,value);return true;
    }
    if(req.method==='GET'&&parts[0]==='workspaces'&&parts[2]==='attachments'&&parts.length===3){
      const p=project(parts[1]), rel=url.searchParams.get('path')||'', file=attachmentFile(p.dir,rel);
      const type=IMAGE_TYPES[path.extname(rel).toLowerCase()];
      res.writeHead(200,{'Content-Type':type||'application/octet-stream','Content-Disposition':(type?'inline':'attachment')+'; filename="'+path.basename(rel)+'"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      res.end(fs.readFileSync(file));return true;
    }
    if(req.method==='GET'&&parts[0]==='workspaces'&&parts[2]==='raw'&&parts.length===3){
      // Imágenes de cualquier carpeta del proyecto para la vista previa (WS-0083 AC-10).
      const p=project(parts[1]), rel=url.searchParams.get('path')||'', file=safeFile(p.dir,rel,IMAGE_FILE,15*1024*1024);
      const type=IMAGE_TYPES[path.extname(rel).toLowerCase()];
      res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...(type==='image/svg+xml'?{'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'"}:{})});
      res.end(fs.readFileSync(file));return true;
    }
    if(req.method==='POST'&&parts[0]==='workspaces'&&parts[2]==='attachments'){
      // Un adjunto del chat (WS-0036): cuerpo crudo, nombre en X-File-Name, hasta 15 MB, a adjuntos/ del proyecto.
      const p=project(parts[1]), raw=decodeURIComponent(String(req.headers['x-file-name']||'archivo'));
      await sharing.settle(p,60000);
      if(sharing.isRunning(p))throw fail('El proyecto está sincronizando; volvé a intentar al terminar.',409);
      const safe=raw.replace(/[^\w.\- ]+/g,'_').replace(/^[.\s]+/,'').slice(-80)||'archivo';
      const chunks=[];let size=0;
      await new Promise((ok,ko)=>{req.on('data',d=>{size+=d.length;if(size>15*1024*1024){ko(fail('El archivo supera 15 MB.',413));req.destroy();}else chunks.push(d);});req.on('end',ok);req.on('error',ko);});
      await sharing.settle(p,60000);
      if(sharing.isRunning(p))throw fail('El proyecto está sincronizando; volvé a intentar al terminar.',409);
      // Desde Archivos («Subir») va a la carpeta elegida, con su nombre; desde el chat, a adjuntos/.
      const folder=url.searchParams.get('dir');
      if(folder!==null){const rel=(folder?folder.replace(/\/+$/,'')+'/':'')+safe;const target=projectPath(p.dir,rel,{editable:true});if(fs.existsSync(target))throw fail('Ya existe un archivo con ese nombre.',409);fs.writeFileSync(target,Buffer.concat(chunks));json(res,201,{path:rel,name:safe,size});return true;}
      const rel='adjuntos/'+Date.now()+'-'+safe;fs.mkdirSync(path.join(p.dir,'adjuntos'),{recursive:true});
      fs.writeFileSync(path.join(p.dir,rel),Buffer.concat(chunks));json(res,201,{path:rel,name:safe,size});return true;
    }
    // Informes del proyecto (WS-0071 AC-3): lo de memory/ y files/ más las investigaciones guardadas desde el proyecto, más nuevo primero, para el panel «Proyecto».
    if(req.method==='GET'&&parts[0]==='workspaces'&&parts[1]&&parts[2]==='informes'&&parts.length===3){
      const p=project(parts[1]),items=[];
      for(const folder of ['memory','files']){
        const base=path.join(p.dir,folder);if(!fs.existsSync(base))continue;
        for(const f of fs.readdirSync(base,{withFileTypes:true})){
          if(!f.isFile()||f.name.startsWith('.')||/^README\.md$/i.test(f.name))continue;
          try{const st=fs.statSync(safeFile(p.dir,folder+'/'+f.name));items.push({path:folder+'/'+f.name,name:f.name,updatedAt:st.mtime.toISOString()});}catch{ /* fuera del proyecto o ilegible */ }
        }
      }
      for(const f of projectResearch(kb,p.id)){try{items.push({path:RESEARCH_DIR+'/'+f,name:f,updatedAt:fs.statSync(path.join(kb,'research',f)).mtime.toISOString()});}catch{ /* se borró mientras se leía */ }}
      json(res,200,{informes:items.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))});return true;
    }
    // Vínculos de un instrumento (WS-0144 H1): los proyectos visibles cuyas estrategias publican el símbolo en su portada,
    // con sus estrategias y agentes. Se lee al abrir: una portada por proyecto visible y, si hay copias recibidas, una
    // consulta del catálogo de compartidos para confirmar que el dueño no revocó el acceso. Sin caché ni escritura.
    if(req.method==='GET'&&parts[0]==='instruments'&&parts[1]&&parts[2]==='links'&&parts.length===3){
      json(res,200,await instrumentLinks(parts[1]));return true;
    }
    // Portada del proyecto (WS-0107, D-0018): agentes con sus corridas, avisos, estrategias, tableros y archivos los lee el harness (`project overview`); el Lab suma las conversaciones. Sin caché: cada apertura lee el estado de ese momento.
    if(req.method==='GET'&&parts[0]==='workspaces'&&parts[1]&&parts[2]==='overview'&&parts.length===3){
      const p=project(parts[1]);
      const data=await readOverview(p);
      const chats=listChats().filter(c=>c.project===p.id).map(c=>{const m=loadChat(c.id).messages;return {id:c.id,title:c.title,updated:m.at(-1)?.at||c.createdAt||null};}).sort((a,b)=>String(b.updated||'').localeCompare(String(a.updated||'')));
      json(res,200,{...data,chats});return true;
    }
    // Tablero editable (WS-0107 paso 4): biblioteca de piezas y edición por ops las resuelve el harness (`board library|apply`); nunca llama al modelo.
    const boardCli=(args,bad)=>new Promise((resolve,reject)=>execute('python',['-B','-m','galecore_ai.adapters.cli',...args],{cwd:root,env:environment(),windowsHide:true,timeout:60000,maxBuffer:4*1024*1024},(e,out)=>{
      let parsed;try{parsed=JSON.parse(out);}catch{return reject(fail('No se pudo leer la respuesta del harness para el tablero.',502));}
      resolve({status:parsed&&parsed.ok===false&&!Array.isArray(parsed.applied)?bad:200,body:parsed});   // apply con fallas parciales: 200 tal cual (applied/failed)
    }));
    if(req.method==='GET'&&parts[0]==='workspaces'&&parts[1]&&parts[2]==='boards'&&parts[3]==='library'&&parts.length===4){
      project(parts[1]);const r=await boardCli(['board','library'],502);json(res,r.status,r.body);return true;
    }
    if(req.method==='POST'&&parts[0]==='workspaces'&&parts[1]&&parts[2]==='boards'&&parts[3]&&parts[4]==='apply'&&parts.length===5){
      const p=project(parts[1]),b=await readBody(req)||{};
      if(!/^[a-zA-Z0-9-]+$/.test(parts[3]))throw fail('Nombre de tablero inválido: sólo letras, números y guiones.');
      if(!Array.isArray(b.ops)||!b.ops.length)throw fail('Indicá al menos un cambio (ops).');
      if(sharing.isRunning(p))throw fail('El proyecto se está sincronizando; volvé a intentar en un momento.',409);   // un turno del chat no bloquea mover piezas
      const title=typeof b.title==='string'&&b.title.trim()?['--title',b.title.trim().slice(0,120)]:[];   // plantilla de ＋ Abrir: crea el tablero si no existe
      const r=await boardCli(['board','apply',parts[3],'--project',p.id,'--ops',JSON.stringify(b.ops),...title],400);json(res,r.status,r.body);return true;
    }
    if(req.method==='GET'&&parts[0]==='workspaces'&&parts[2]==='files'){
      const p=project(parts[1]), rel=url.searchParams.get('path');
      if(rel&&rel.startsWith(RESEARCH_DIR+'/')){json(res,200,{path:rel,text:readResearch(kb,p.id,rel)});return true;}
      if(rel){json(res,200,{path:rel,text:readProjectText(safeFile(p.dir,rel))});return true;}
      const mine=projectResearch(kb,p.id),nodes=tree(p.dir).filter(n=>n.name!==RESEARCH_DIR);
      if(mine.length)nodes.push({path:RESEARCH_DIR,name:RESEARCH_DIR,kind:'folder',children:mine.map(f=>({path:RESEARCH_DIR+'/'+f,name:f,kind:'file'}))});
      json(res,200,{tree:nodes,folder:p.relative});return true;
    }
    if(req.method==='POST'&&url.pathname==='/chats'){const b=await readBody(req);project(b.project);if(!['codex','claude'].includes(b.provider))throw fail('Motor desconocido.');let chosen;try{chosen=selection(b.provider,b);}catch(e){throw fail(e.message);}const c={id:crypto.randomUUID(),project:b.project,provider:b.provider,...chosen,...(b.origin==='prueba'?{origin:'prueba'}:{}),title:'Nueva conversación',createdAt:new Date().toISOString(),nativeId:null,state:'idle',activity:'',error:null,messages:[]};saveChat(c);json(res,201,c);return true;}
    if(parts[0]==='chats'&&parts[1]){const c=loadChat(parts[1]);
      if(req.method==='GET'&&parts.length===2){refreshCodexUsage(c);refreshClaudeUsage(c);json(res,200,c);return true;}
      if(req.method==='GET'&&parts[2]==='mapa'){
        // Mientras responde, el mapa que se escribió en este turno ya se muestra (no espera al final).
        // WS-0044: en un proyecto de estrategia (una idea), una conversación que todavía no tocó el mapa ve el último del proyecto.
        const p=project(c.project), dir=p.dir, live=c.state==='running'&&c.turnStartedAt?latestMapa(dir,c.turnStartedAt):null, rel=live||c.mapa||(p.strategies?.length?latestMapa(dir,0):null);
        if(!rel){json(res,200,{mapa:null});return true;}
        json(res,200,{mapa:readMapa(dir,rel)});return true;}
      if(req.method==='POST'&&parts[2]==='messages'){const b=await readBody(req);
        // Ctrl+S del chat: se corta el turno y se manda el siguiente enseguida; el proceso tarda un instante en cerrar.
        if(c.state==='cancelled')for(let i=0;i<100&&jobs.has(c.id);i++)await new Promise(r=>setTimeout(r,50));const words=String(b.text||'').trim();if(words.length>12000)throw fail('El mensaje debe tener hasta 12000 caracteres.');
        // Adjuntos subidos antes a /workspaces/<id>/attachments: sólo rutas de adjuntos/ del proyecto, que existan.
        const targetProject=project(c.project);
        await sharing.settle(targetProject,60000);
        if(sharing.isRunning(targetProject))throw fail('El proyecto está sincronizando. Esperá a que termine para enviar.',409);
        const dir=targetProject.dir, files=(Array.isArray(b.attachments)?b.attachments:[]).slice(0,10).map(String);
        if(!words&&!files.length)throw fail('Escribí un mensaje o adjuntá un archivo.');
        for(const rel of files)attachmentFile(dir,rel);
        const text=files.length?words+'\n\nArchivos adjuntos (en la carpeta del proyecto): '+files.join(', '):words;
        // Editar el último mensaje (WS-0067): el motor no rebobina; el Lab saca del transcript ese pedido y su respuesta y le avisa que el texto nuevo lo reemplaza.
        let prompt;if(b.replace===true){if(jobs.has(c.id))throw fail('La conversación está respondiendo.',409);const at=c.messages.map(m=>m.role).lastIndexOf('user');if(at<0)throw fail('No hay un mensaje para reemplazar.',409);const old=c.messages[at].text;c.messages.splice(at);saveChat(c);if(b.retry!==true)prompt='[Este mensaje reemplaza al pedido anterior ("'+old.replace(/\s+/g,' ').slice(0,300)+'"): ignorá ese pedido y tu respuesta; lo que ya hiciste en archivos sigue ahí.]\n\n'+text;}
        const mentions=mentionLine(b.mentions,root);if(mentions)prompt=mentions+'\n\n'+(prompt||text);
        const preface=prompt?prompt.slice(0,prompt.length-text.length).trim():'';   // menciones y aviso de reemplazo, tal cual los recibe el motor
        const refs=refsOf(b.refs),block=refsBlock(refs);if(block)prompt=block+'\n\n'+(prompt||text);
        json(res,202,send(c,words,{mode:b.mode,attachments:files,prompt:prompt||text,refs,refsText:block,preface}));return true;}
      if(req.method==='POST'&&parts[2]==='rename'){const title=String((await readBody(req)).title||'').trim();if(!title||title.length>100)throw fail('Indicá un nombre de hasta 100 caracteres.');c.title=title;c.titleLocked=true;saveChat(c);json(res,200,{id:c.id,title});return true;}
      // Mover la conversación a otro proyecto (WS-0107): el proyecto destino tiene que existir y la conversación no puede estar respondiendo.
      if(req.method==='POST'&&parts[2]==='move'){const to=String((await readBody(req)).project||'').trim();project(to);if(jobs.has(c.id))throw fail('La conversación está respondiendo. Detenela antes de moverla.',409);c.project=to;saveChat(c);json(res,200,{id:c.id,project:to});return true;}
      // Eliminar saca la conversación del historial; el archivo pasa a chats-borradas/ (local, no se muestra).
      if(req.method==='POST'&&parts[2]==='delete'){if(jobs.has(c.id))throw fail('La conversación está respondiendo. Detenela antes de eliminarla.',409);fs.mkdirSync(removedDir,{recursive:true});fs.renameSync(path.join(chatDir,c.id+'.json'),path.join(removedDir,c.id+'.json'));json(res,200,{deleted:c.id});return true;}
      // Respuesta del trader a un pedido de permiso: permitir, permitir siempre (la sugerencia del motor, como «no volver a
      // preguntar» del CLI) o no permitir.
      if(req.method==='POST'&&parts[2]==='permission'){const b=await readBody(req),j=jobs.get(c.id),r=j?.asks.get(b.id);
        if(!r)throw fail('Ese pedido de permiso ya no está activo.',409);
        const decision=['allow','always','deny'].includes(b.decision)?b.decision:'deny';j.asks.delete(b.id);
        const response=decision==='deny'?{behavior:'deny',message:'El trader no lo permitió. Seguí sin eso o proponé otra forma.'}:{behavior:'allow',updatedInput:r.input,...(decision==='always'&&r.permission_suggestions?.length?{updatedPermissions:r.permission_suggestions}:{})};
        if(decision==='deny')j.chat.refused=[...(j.chat.refused||[]),r.tool_use_id];
        if(decision==='always'&&String(r.tool_name).startsWith('mcp__')){try{allowAlways(local,r.tool_name);}catch{ /* la regla del CLI igual rige en este turno */ }}
        j.write({type:'control_response',response:{subtype:'success',request_id:b.id,response}});
        j.chat.permission=null;j.chat.activity='Trabajando';saveChat(j.chat);json(res,200,{decision});return true;}
      // Cambiar el modo de permisos en medio de una respuesta (Claude): el motor sigue con el modo nuevo.
      if(req.method==='POST'&&parts[2]==='mode'){const j=jobs.get(c.id),target=j?.chat||c,mode=permissionMode(c.provider,(await readBody(req)).mode);
        if(j?.write&&c.provider!=='codex')j.write({type:'control_request',request_id:'mode-'+Date.now(),request:{subtype:'set_permission_mode',mode}});
        target.mode=mode;saveChat(target);json(res,200,{mode,live:!!j});return true;}
      if(req.method==='POST'&&parts[2]==='stop'){const j=jobs.get(c.id);if(j){j.chat.state='cancelled';saveChat(j.chat);j.proc?.kill();}json(res,200,{requested:!!j});return true;}
    }
    return false;
  }
  if(autoSync)autoSyncNow();   // al arrancar: sólo los proyectos seguidos; no descarga los nuevos
  function reserveShell(p){
    if(sharing.isRunning(p))throw fail('El proyecto está sincronizando; volvé a abrir la terminal al terminar.',409);
    shellProjects.set(p.id,(shellProjects.get(p.id)||0)+1);
    let released=false;
    return ()=>{if(released)return;released=true;const n=shellProjects.get(p.id)-1;if(n)shellProjects.set(p.id,n);else shellProjects.delete(p.id);};
  }
  return {route,listProjects,reserveShell,isBusy:()=>jobs.size>0||listProjects().some(p=>sharing.isRunning(p)),shutdown(){for(const j of jobs.values())j.proc?.kill();}};
}
module.exports={CODEX_WAITS,engineFailure,permissionMode,mentionLine,refsOf,refsBlock,platformSkills,createWorkspaces,safeFile,tree,consumeEvent,parseMapa,describeStep,codexLimits,codexTelemetry,claudeLastUsage};
