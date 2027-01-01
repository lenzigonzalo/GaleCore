const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('fs');const path=require('path');const os=require('os');const {CODEX_WAITS,engineFailure,createWorkspaces,safeFile,consumeEvent,codexLimits}=require('./lab-workspaces');
function setup(t){const base=fs.mkdtempSync(path.join(os.tmpdir(),'gc-lab-test-'));t.after(()=>{assert.ok(path.resolve(base).startsWith(path.resolve(os.tmpdir())+path.sep+'gc-lab-test-'));fs.rmSync(base,{recursive:true,force:true});});const kb=path.join(base,'knowledge'),local=path.join(base,'local');fs.mkdirSync(kb);fs.mkdirSync(local);const service=createWorkspaces({root:base,kb,local,binaries:{codex:null,claude:null},environment:()=>({}),instructions:()=>'',legacyProjects:()=>[],legacySessions:()=>[]});return{base,kb,local,service};}
async function route(service,method,url,body){let answer;await service.route({method},{},new URL(url,'http://localhost'),(res,status,value)=>{answer={status,value};},async()=>body);return answer;}

test('tablero HTML de Codex: lee el enlace relativo con más de 512 KB sin habilitar rutas ajenas',async t=>{
 const {kb,service}=setup(t),dir=path.join(kb,'workspaces/personal');
 fs.mkdirSync(path.join(dir,'files'),{recursive:true});
 const rel='files/tablero-gamma-spy.html',html='<html>'+' '.repeat(571740-13)+'</html>';
 fs.writeFileSync(path.join(dir,rel),html);
 const response=await route(service,'GET','/workspaces/personal/files?path='+encodeURIComponent(rel));
 assert.equal(response.status,200);assert.equal(response.value.text,html);
 const informes=await route(service,'GET','/workspaces/personal/informes');
 assert.ok(informes.value.informes.some(f=>f.path===rel));
 fs.writeFileSync(path.join(dir,'files/grande.htm'),' '.repeat(2*1024*1024+1));
 fs.writeFileSync(path.join(dir,'files/grande.md'),' '.repeat(512*1024+1));
 fs.writeFileSync(path.join(dir,'.privado.html'),html);
 fs.writeFileSync(path.join(kb,'afuera.html'),html);
 for(const bad of ['files/grande.htm','files/grande.md'])await assert.rejects(route(service,'GET','/workspaces/personal/files?path='+encodeURIComponent(bad)),e=>e.status===413);
 for(const bad of ['.privado.html','../../afuera.html',path.join(dir,rel)])await assert.rejects(route(service,'GET','/workspaces/personal/files?path='+encodeURIComponent(bad)),e=>e.status===404);
});

test('Archivos decodifica texto UTF-8 y UTF-16 de PowerShell sin BOM ni nulos',async t=>{
 const {kb,service}=setup(t);await route(service,'GET','/workspaces');
 const text=JSON.stringify({titulo:'Datos de GaleCore al 30/10',dato:'Variación −12,64 %'});
 const dir=path.join(kb,'workspaces/personal');
 for(const [name,bytes] of [['utf8.json',Buffer.from(text,'utf8')],['bom.json',Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from(text,'utf8')])],['powershell.json',Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from(text,'utf16le')])]]){
  fs.writeFileSync(path.join(dir,name),bytes);
  const response=await route(service,'GET','/workspaces/personal/files?path='+name);
  assert.equal(response.status,200);assert.equal(response.value.text,text);assert.equal(response.value.text.includes('\u0000'),false);
 }
});
test('proyectos personales tienen archivos propios; no crea propuesta ni aprobación',async t=>{const {kb,service}=setup(t);const state=await route(service,'GET','/workspaces');assert.equal(state.value.projects[0].type,undefined);assert.ok(fs.existsSync(path.join(kb,'workspaces/personal/AGENTS.md')));const p=await route(service,'POST','/workspaces',{label:'Estrategia SPY',type:'strategy'});assert.ok(p.value.strategies.includes('estrategia_spy'));assert.ok(fs.existsSync(path.join(kb,'strategies/estrategia_spy/README.md')));assert.equal(fs.existsSync(path.join(kb,'strategies/estrategia_spy/approval.json')),false);await assert.rejects(()=>route(service,'POST','/workspaces',{label:'Estrategia SPY',type:'strategy'}));});
test('Files limita lectura al proyecto y excluye archivos secretos',async t=>{const {kb,service}=setup(t);const dir=path.join(kb,'workspaces/personal');fs.writeFileSync(path.join(kb,'outside.md'),'otro proyecto');fs.writeFileSync(path.join(dir,'.env'),'secreto de test');assert.throws(()=>safeFile(dir,'../../outside.md'));assert.throws(()=>safeFile(dir,'.env'));const files=await route(service,'GET','/workspaces/personal/files');assert.ok(files.value.tree.some(f=>f.name==='AGENTS.md'));assert.equal(files.value.tree.some(f=>f.name==='.env'),false);const content=await route(service,'GET','/workspaces/personal/files?path=README.md');assert.match(content.value.text,/Personal/);});
test('WS-0083 AC-10: html se lista y lee como texto; raw sirve imágenes del proyecto y rechaza lo demás',async t=>{
 const {kb,service}=setup(t);const dir=path.join(kb,'workspaces/personal');fs.mkdirSync(path.join(dir,'files'),{recursive:true});
 fs.writeFileSync(path.join(dir,'files/t.html'),'<h1>hola</h1>');fs.writeFileSync(path.join(dir,'files/g.png'),Buffer.from([137,80,78,71]));fs.writeFileSync(path.join(dir,'.secreto.png'),'x');
 const tree=(await route(service,'GET','/workspaces/personal/files')).value.tree.find(f=>f.name==='files').children;
 assert.equal(tree.find(f=>f.name==='t.html').text,undefined);assert.equal(tree.find(f=>f.name==='g.png').image,true);assert.equal(tree.find(f=>f.name==='g.png').text,false);
 assert.equal((await route(service,'GET','/workspaces/personal/files?path=files/t.html')).value.text,'<h1>hola</h1>');
 const res={writeHead(status,headers){this.status=status;this.headers=headers;},end(value){this.bytes=value;}};
 await service.route({method:'GET'},res,new URL('http://localhost/workspaces/personal/raw?path=files/g.png'),()=>{},async()=>({}));
 assert.equal(res.status,200);assert.equal(res.headers['Content-Type'],'image/png');assert.equal(res.headers['Cache-Control'],'no-store');assert.equal(res.headers['X-Content-Type-Options'],'nosniff');assert.deepEqual(res.bytes,Buffer.from([137,80,78,71]));
 for(const bad of ['../x.png','.secreto.png','files/t.html'])await assert.rejects(()=>service.route({method:'GET'},res,new URL('http://localhost/workspaces/personal/raw?path='+encodeURIComponent(bad)),()=>{},async()=>({})));
});
test('historial local separado por proyecto; motor ausente no inventa respuesta',async t=>{const {service}=setup(t);const p=await route(service,'POST','/workspaces',{label:'Análisis',type:'analysis'});const a=await route(service,'POST','/chats',{project:'personal',provider:'codex'}),b=await route(service,'POST','/chats',{project:p.value.id,provider:'claude'});assert.notEqual(a.value.id,b.value.id);await assert.rejects(()=>route(service,'POST','/chats/'+a.value.id+'/messages',{text:'hola'}),/no está instalado/);const loaded=await route(service,'GET','/chats/'+a.value.id);assert.deepEqual(loaded.value.messages,[]);const state=await route(service,'GET','/workspaces');assert.equal(state.value.chats.length,2);assert.equal('messages' in state.value.chats[0],false);});
test('eventos reales de CLI preservan identidad y texto; no muestran razonamiento ni salida de herramientas',()=>{const c={messages:[]};consumeEvent(c,{type:'thread.started',thread_id:'id'},'codex');consumeEvent(c,{type:'item.completed',item:{type:'reasoning',text:'interno'}},'codex');consumeEvent(c,{type:'item.completed',item:{type:'command_execution',aggregated_output:'salida'}},'codex');consumeEvent(c,{type:'item.completed',item:{type:'agent_message',text:'Respuesta'}},'codex');assert.equal(c.nativeId,'id');assert.equal(c.messages.length,1);assert.equal(c.messages[0].text,'Respuesta');consumeEvent(c,{type:'assistant',session_id:'claude-id',message:{content:[{type:'thinking',thinking:'interno'},{type:'text',text:'Otra respuesta'}]}},'claude');consumeEvent(c,{type:'result',is_error:false,result:'Otra respuesta'},'claude');assert.equal(c.nativeId,'claude-id');assert.equal(c.messages.length,2);consumeEvent(c,{type:'result',permission_denials:[{tool_name:'Bash',tool_use_id:'t1',tool_input:{command:'mkdir -p .scratch'}}]},'claude');assert.ok(!c.error);assert.match(c.notice,/sin hacer porque el Lab no lo permite \(«mkdir -p \.scratch»\); siguió/);c.notice=null;c.refused=['t2'];consumeEvent(c,{type:'result',permission_denials:[{tool_name:'Write',tool_use_id:'t2'}]},'claude');assert.ok(!c.error);assert.ok(!c.notice);consumeEvent(c,{type:'rate_limit_event',rate_limit_info:{status:'rejected',resetsAt:Math.floor(Date.now()/1000)+3600}},'claude');consumeEvent(c,{type:'result',is_error:true,result:"You've hit your session limit"},'claude');assert.match(c.error,/límite de uso de Claude\. Vuelve (a las|el)/);const d={messages:[]};consumeEvent(d,{type:'result',is_error:true,result:"You've hit your session limit · resets 3pm"},'claude');assert.match(d.error,/límite de uso/);});

test('Cartera tiene su carpeta, ve sólo sus archivos y no se elimina',async t=>{const {kb,local}=setup(t);const dir=path.join(kb,'workspaces/portfolio');fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'README.md'),'cartera');const service=createWorkspaces({root:kb,kb,local,binaries:{},environment:()=>({}),instructions:()=>'',legacyProjects:()=>[{id:'portfolio',label:'Cartera',dir,relative:'workspaces/portfolio'}],legacySessions:()=>[]});const files=await route(service,'GET','/workspaces/portfolio/files');assert.equal(files.value.folder,'workspaces/portfolio');assert.ok(files.value.tree.some(f=>f.name==='README.md'));assert.equal(files.value.tree.some(f=>f.name==='personal'),false);await assert.rejects(()=>route(service,'GET','/workspaces/portfolio/files?path=..%2Fpersonal%2FREADME.md'));await assert.rejects(()=>route(service,'POST','/workspaces/portfolio/archive'),/Cartera no se elimina/);});

test('workspace se recupera desde su descriptor versionable aunque falte el índice local',async t=>{const {kb,local}=setup(t);fs.unlinkSync(path.join(local,'lab-projects.json'));const service=createWorkspaces({root:kb,kb,local,binaries:{},environment:()=>({}),instructions:()=>'',legacyProjects:()=>[],legacySessions:()=>[]});const state=await route(service,'GET','/workspaces');assert.equal(state.value.projects[0].id,'personal');assert.equal(state.value.projects[0].type,undefined);});

test('claude: la narración junto a una consulta no entra al chat; la respuesta sí',()=>{const chat={messages:[]};consumeEvent(chat,{type:'assistant',message:{content:[{type:'text',text:'Now try the CLI'},{type:'tool_use',name:'Bash'}]}},'claude');assert.equal(chat.messages.length,0);assert.equal(chat.activity,'Trabajando');consumeEvent(chat,{type:'assistant',message:{content:[{type:'text',text:'Mi recomendación: esperá.'}]}},'claude');assert.equal(chat.messages.length,0);consumeEvent(chat,{type:'result',is_error:false,result:'Mi recomendación: esperá.'},'claude');assert.deepEqual(chat.messages.map(m=>m.text),['Mi recomendación: esperá.']);});

test('adjuntos y modo Auto: sube a adjuntos/, rechaza rutas ajenas y pasa el permiso al motor',async t=>{
 const {base,kb,local}=setup(t);const calls=[];let hold=false;const inputs=[];const {EventEmitter}=require('events');
 fs.mkdirSync(path.join(base,'galecore-ai'));fs.writeFileSync(path.join(base,'galecore-ai','PRODUCT.md'),'núcleo de test');
 // El contexto va por archivo (D-0014): se lee al lanzar el motor, porque se borra al terminar el turno.
 const codexHome=path.join(base,'codex');fs.mkdirSync(codexHome);const contexts=[];
 const spawnProcess=(bin,args)=>{calls.push(args);const f=args.includes('-p')&&bin==='codex'?path.join(codexHome,args[args.indexOf('-p')+1]+'.config.toml'):args[args.indexOf('--append-system-prompt-file')+1];contexts.push(fs.readFileSync(f,'utf8'));const proc=new EventEmitter();proc.stdout=new EventEmitter();proc.stderr=new EventEmitter();proc.stdin={write(value){inputs.push(value);},end(value){if(value)inputs.push(value);}};proc.kill=()=>{};setImmediate(()=>proc.emit('close',0));return proc;};
 const service=createWorkspaces({root:path.dirname(kb),kb,local,binaries:{claude:'claude',codex:'codex'},environment:()=>({CODEX_HOME:codexHome}),legacyProjects:()=>[],legacySessions:()=>[],spawnProcess});
 const req=Object.assign(new EventEmitter(),{method:'POST',headers:{'x-file-name':encodeURIComponent('nota ñ.txt')}});
 let up;const pending=service.route(req,{},new URL('http://localhost/workspaces/personal/attachments'),(res,status,value)=>{up={status,value};},async()=>({}));
 setImmediate(()=>{req.emit('data',Buffer.from('hola'));req.emit('end');});await pending;
 assert.equal(up.status,201);assert.match(up.value.path,/^adjuntos\/\d+-nota _\.txt$/);
 assert.equal(fs.readFileSync(path.join(kb,'workspaces/personal',up.value.path),'utf8'),'hola');
 const binaryRes={writeHead(status,headers){this.status=status;this.headers=headers;},end(value){this.bytes=value;}};
 await service.route({method:'GET'},binaryRes,new URL('http://localhost/workspaces/personal/attachments?path='+encodeURIComponent(up.value.path)),()=>{},async()=>({}));
 assert.equal(binaryRes.status,200);assert.equal(binaryRes.bytes.toString(),'hola');
 assert.equal(binaryRes.headers['Content-Disposition'].startsWith('attachment'),true);
 await assert.rejects(route(service,'GET','/workspaces/personal/attachments?path=../secreto.txt'),/Adjunto no encontrado/);
 await assert.rejects(route(service,'GET','/workspaces/personal/attachments?path=adjuntos/ausente.png'),/Adjunto no encontrado/);
 const png='adjuntos/1-captura.png';fs.writeFileSync(path.join(kb,'workspaces/personal',png),Buffer.from([137,80,78,71]));
 await service.route({method:'GET'},binaryRes,new URL('http://localhost/workspaces/personal/attachments?path='+png),()=>{},async()=>({}));
 assert.equal(binaryRes.headers['Content-Type'],'image/png');assert.deepEqual(binaryRes.bytes,Buffer.from([137,80,78,71]));

 const chat=(await route(service,'POST','/chats',{project:'personal',provider:'claude'})).value;
 await assert.rejects(route(service,'POST','/chats/'+chat.id+'/messages',{text:'mirá',attachments:['../secreto.txt']}),/Adjunto no encontrado/);
 await route(service,'POST','/chats/'+chat.id+'/messages',{text:'mirá esto',attachments:[up.value.path],mode:'auto'});
 const args=calls.at(-1);assert.deepEqual(args.slice(args.indexOf('--permission-mode'),args.indexOf('--permission-mode')+2),['--permission-mode','auto']);assert.deepEqual(args.slice(args.indexOf('--permission-prompt-tool'),args.indexOf('--permission-prompt-tool')+2),['--permission-prompt-tool','stdio']);assert.ok(!args.includes('--permission-prompts'));
 // WS-0037: Personal también lleva el núcleo del producto, con Claude y con Codex.
 assert.match(contexts.at(-1),/núcleo de test/);
 // WS-0099: el contexto del proyecto nombra la skill de skills con código.
 assert.match(contexts.at(-1),/Si el trader pide una skill con código \(un cálculo reutilizable\), aplicá la skill [^\r\n]*capability-builder[\\/]SKILL\.md \(sección «Skill con código»\)\./);
 await new Promise(r=>setTimeout(r,50));
 const cx=(await route(service,'POST','/chats',{project:'personal',provider:'codex'})).value;
 await route(service,'POST','/chats/'+cx.id+'/messages',{text:'hola'});
 const cargs=calls.at(-1);assert.ok(cargs.includes('web_search="live"'));assert.ok(cargs.includes('browser_use'));
 // WS-0123: instrucciones base propias, no las de programación de Codex.
 const baseFile=cargs.find(a=>a.startsWith('model_instructions_file='));assert.ok(baseFile&&fs.existsSync(JSON.parse(baseFile.split('=').slice(1).join('='))));
 // D-0014: el mismo contexto para los dos motores (Codex suma sólo su línea de esperas, WS-0123); nada del contexto en la línea de comando.
 const sameMap=t=>t.replace(/mapa-[0-9a-f]{8}\.md/g,'mapa-<chat>.md');  // la ruta del mapa es de cada conversación
 assert.equal(sameMap(contexts.at(-1)),'developer_instructions = '+JSON.stringify(sameMap(contexts.at(-2))+CODEX_WAITS)+'\n');
 assert.ok(!cargs.some(a=>a.includes('núcleo de test')));
 // Codex 0.164 rechaza --approve-for-me junto con --sandbox: en Manual va el sandbox; en Auto, sólo --approve-for-me.
 assert.ok(cargs.includes('--sandbox')&&!cargs.includes('--approve-for-me'));
 await new Promise(r=>setTimeout(r,50));
 const ca=(await route(service,'POST','/chats',{project:'personal',provider:'codex'})).value;
 await route(service,'POST','/chats/'+ca.id+'/messages',{text:'hola',mode:'auto'});
 const aargs=calls.at(-1);assert.ok(aargs.includes('--approve-for-me')&&!aargs.includes('--sandbox'));
 await new Promise(r=>setTimeout(r,50));

 const imageChat=(await route(service,'POST','/chats',{project:'personal',provider:'claude'})).value;
 await route(service,'POST','/chats/'+imageChat.id+'/messages',{text:'',attachments:[png]});
 await new Promise(r=>setTimeout(r,50));
 const restarted=createWorkspaces({root:base,kb,local,binaries:{},environment:()=>({}),legacyProjects:()=>[],legacySessions:()=>[]});
 const saved=(await route(restarted,'GET','/chats/'+imageChat.id)).value;
 assert.equal(saved.messages[0].text,'');assert.deepEqual(saved.messages[0].attachments,[png]);assert.equal(saved.title,'captura.png');
 assert.ok(inputs.some(value=>value.includes(png)));
 assert.deepEqual(fs.readdirSync(codexHome),[]);  // el perfil del turno se borra al terminar
});
test('mapa de la idea: el Lab anota la página que tocó el turno y la sirve por secciones (WS-0039)',async t=>{
 const {base,kb,local}=setup(t);const {EventEmitter}=require('events');
 fs.mkdirSync(path.join(base,'galecore-ai'));fs.writeFileSync(path.join(base,'galecore-ai','PRODUCT.md'),'núcleo');
 const mem=path.join(kb,'workspaces/personal/memory');
 fs.mkdirSync(mem,{recursive:true});fs.writeFileSync(path.join(mem,'mapa-vieja.md'),'# Vieja\n## Idea\nno\n');
 const old=new Date(Date.now()-60000);fs.utimesSync(path.join(mem,'mapa-vieja.md'),old,old);
 let write=true;
 const spawnProcess=()=>{const proc=new EventEmitter();proc.stdout=new EventEmitter();proc.stderr=new EventEmitter();proc.stdin={write(){},end(){}};proc.kill=()=>{};
  setImmediate(()=>{if(write)fs.writeFileSync(path.join(mem,'mapa-apple-earnings.md'),'# Earnings de Apple\n\n## Idea\nVender prima en el balance\n## Con qué datos\n- ✓ Balance 02/11\n- ✗ Comisiones\n');proc.emit('close',0);});return proc;};
 const service=createWorkspaces({root:base,kb,local,binaries:{claude:'claude'},environment:()=>({}),legacyProjects:()=>[],legacySessions:()=>[],spawnProcess});
 const chat=(await route(service,'POST','/chats',{project:'personal',provider:'claude'})).value;
 assert.deepEqual((await route(service,'GET','/chats/'+chat.id+'/mapa')).value,{mapa:null});
 await route(service,'POST','/chats/'+chat.id+'/messages',{text:'estrategia de earnings de Apple'});
 await new Promise(r=>setTimeout(r,300));
 const m=(await route(service,'GET','/chats/'+chat.id+'/mapa')).value.mapa;
 assert.equal(m.path,'memory/mapa-apple-earnings.md');assert.equal(m.title,'Earnings de Apple');
 assert.deepEqual(m.sections.map(s=>s.heading),['Idea','Con qué datos']);
 assert.deepEqual(m.sections[1].lines,[{mark:'ok',text:'Balance 02/11'},{mark:'missing',text:'Comisiones'}]);
 // Un turno que no toca el mapa conserva el último (la página vieja de otra idea no lo reemplaza).
 write=false;await route(service,'POST','/chats/'+chat.id+'/messages',{text:'gracias'});await new Promise(r=>setTimeout(r,300));
 assert.equal((await route(service,'GET','/chats/'+chat.id+'/mapa')).value.mapa.path,'memory/mapa-apple-earnings.md');
});
test('la actividad dice en palabras del trader qué está haciendo el motor (WS-0039)',()=>{
 const c={messages:[]};
 consumeEvent(c,{type:'assistant',message:{content:[{type:'text',text:'Now fetch'},{type:'tool_use',name:'Bash',input:{command:'python -B -m galecore_ai.adapters.cli galecore get market_data.option_chains --symbol AAPL --out .scratch/c.json'}}]}},'claude');
 assert.equal(c.activity,'Trayendo la cadena de opciones de AAPL');assert.equal(c.messages.length,0);
 consumeEvent(c,{type:'item.started',item:{type:'command_execution',command:'python -B -m galecore_ai.adapters.cli kb search --text AAPL'}},'codex');
 assert.equal(c.activity,'Buscando antecedentes');
 consumeEvent(c,{type:'assistant',message:{content:[{type:'tool_use',name:'Write',input:{file_path:'C:/k/memory/mapa-ab12cd34.md'}}]}},'claude');
 assert.equal(c.activity,'Actualizando el mapa');
});
test('mapa como tablero: dónde estamos, números y gráfico con su fuente (WS-0044)',()=>{
 const {parseMapa}=require('./lab-workspaces');
 const m=parseMapa('# VRP\nEstamos: probando si se cobra\nFalta: 30 operaciones\n## Números\n- 84 % · días con prima\n## Implícita vs realizada\n```grafico\n{"fuente":"GaleCore","series":[{"nombre":"VIX","puntos":[["2020-01-31",14.1]]}]}\n```\n## Roto\n```grafico\n{no\n```\n');
 assert.deepEqual(m.intro,['Estamos: probando si se cobra','Falta: 30 operaciones']);
 assert.deepEqual(m.sections[0].lines,[{mark:null,text:'84 % · días con prima'}]);
 assert.equal(m.sections[1].chart.fuente,'GaleCore');assert.deepEqual(m.sections[1].lines,[]);
 assert.equal(m.sections[2].chart,undefined);
});
test('proyecto de estrategia: una conversación nueva ve el último mapa del proyecto (WS-0044)',async t=>{
 const {kb,service}=setup(t);const p=(await route(service,'POST','/workspaces',{label:'VRP',type:'strategy'})).value;
 const mem=path.join(kb,'strategies',p.strategies[0],'memory');fs.mkdirSync(mem,{recursive:true});fs.writeFileSync(path.join(mem,'mapa-vrp.md'),'# VRP\nEstamos: midiendo\n');
 const chat=(await route(service,'POST','/chats',{project:p.id,provider:'claude'})).value;
 const m=(await route(service,'GET','/chats/'+chat.id+'/mapa')).value.mapa;
 assert.equal(m.path,'memory/mapa-vrp.md');assert.deepEqual(m.intro,['Estamos: midiendo']);
 const personal=(await route(service,'POST','/chats',{project:'personal',provider:'claude'})).value;
 assert.equal((await route(service,'GET','/chats/'+personal.id+'/mapa')).value.mapa,null);
});
test('Archivos como explorador: crea, edita, renombra y borra dentro del proyecto; los JSON no se tocan (owner 17/10)',async t=>{
 const {kb,service}=setup(t);const dir=path.join(kb,'workspaces/personal');
 await route(service,'POST','/workspaces/personal/files/mkdir',{path:'notas'});
 await route(service,'POST','/workspaces/personal/files/write',{path:'notas/idea.md',text:'hola',create:true});
 await assert.rejects(route(service,'POST','/workspaces/personal/files/write',{path:'notas/idea.md',text:'x',create:true}),/Ya existe/);
 await route(service,'POST','/workspaces/personal/files/write',{path:'notas/idea.md',text:'chau'});
 assert.equal(fs.readFileSync(path.join(dir,'notas/idea.md'),'utf8'),'chau');
 await route(service,'POST','/workspaces/personal/files/rename',{from:'notas/idea.md',to:'notas/tesis.md'});
 assert.ok(fs.existsSync(path.join(dir,'notas/tesis.md')));
 await assert.rejects(route(service,'POST','/workspaces/personal/files/write',{path:'../afuera.md',text:'x',create:true}),/no válida|fuera/);
 await assert.rejects(route(service,'POST','/workspaces/personal/files/write',{path:'workspace.json',text:'{}'}),/harness/);
 await assert.rejects(route(service,'POST','/workspaces/personal/files/delete',{path:'workspace.json'}),/harness/);
 await route(service,'POST','/workspaces/personal/files/delete',{path:'notas'});
 assert.equal(fs.existsSync(path.join(dir,'notas')),false);
});
test('mover una conversación a otro proyecto: valida el destino y cambia su proyecto',async t=>{
 const {service}=setup(t);const p=(await route(service,'POST','/workspaces',{label:'Idea',type:'analysis'})).value;
 const c=(await route(service,'POST','/chats',{project:'personal',provider:'claude'})).value;
 await assert.rejects(route(service,'POST','/chats/'+c.id+'/move',{project:'no-existe'}),/Proyecto desconocido/);
 const r=await route(service,'POST','/chats/'+c.id+'/move',{project:p.id});assert.equal(r.value.project,p.id);
 const state=(await route(service,'GET','/workspaces')).value;assert.equal(state.chats.find(x=>x.id===c.id).project,p.id);
});
test('proyectos y conversaciones: renombrar, eliminar y ocultar las de prueba',async t=>{
 const {kb,service}=setup(t);const p=(await route(service,'POST','/workspaces',{label:'Idea',type:'analysis'})).value;
 await route(service,'POST','/workspaces/'+p.id+'/rename',{label:'Idea nueva'});
 let state=(await route(service,'GET','/workspaces')).value;assert.equal(state.projects.find(x=>x.id===p.id).label,'Idea nueva');
 const a=(await route(service,'POST','/chats',{project:p.id,provider:'claude'})).value;
 await route(service,'POST','/chats',{project:p.id,provider:'claude',origin:'prueba'});
 await route(service,'POST','/chats/'+a.id+'/rename',{title:'Mi charla'});
 state=(await route(service,'GET','/workspaces')).value;assert.deepEqual(state.chats.map(c=>c.title),['Mi charla']);
 await route(service,'POST','/chats/'+a.id+'/delete',{});
 state=(await route(service,'GET','/workspaces')).value;assert.equal(state.chats.length,0);
 await assert.rejects(route(service,'POST','/workspaces/personal/archive',{}),/no se elimina/);
 fs.mkdirSync(path.join(kb,'followups',p.id),{recursive:true});fs.writeFileSync(path.join(kb,'followups',p.id,'a.json'),'{}');
 fs.mkdirSync(path.join(kb,'research'),{recursive:true});fs.writeFileSync(path.join(kb,'research','2026-10-26-'+p.id+'.md'),'x');fs.writeFileSync(path.join(kb,'research','otra.md'),'x');
 const b=(await route(service,'POST','/chats',{project:p.id,provider:'claude'})).value;
 const r=await route(service,'POST','/workspaces/'+p.id+'/archive',{});assert.equal(r.value.deleted,true);
 state=(await route(service,'GET','/workspaces')).value;assert.equal(state.projects.some(x=>x.id===p.id),false);
 assert.equal(fs.existsSync(path.join(kb,'workspaces',p.id)),false);  // WS-0063: se borra de verdad con lo que cuelga
 assert.equal(fs.existsSync(path.join(kb,'followups',p.id)),false);assert.equal(fs.existsSync(path.join(kb,'research','2026-10-26-'+p.id+'.md')),false);assert.ok(fs.existsSync(path.join(kb,'research','otra.md')));
 assert.equal(state.chats.some(c=>c.id===b.id),false);
});
test('mapa como diseño: secciones con tablas de reglas y datos, gráfico en Evidencia (owner 17/10)',()=>{
 const {parseMapa}=require('./lab-workspaces');
 const m=parseMapa('# Prima SPY\n## Hipótesis\nLa implícita supera a la realizada.\n## Entrada\n| Concepto | Condición | Umbral | Acción |\n|---|---|---|---|\n| VIX menos realizada | > | 2 puntos | Abrir |\n## Salida\n## Evidencia\n- 83 % · días con VIX arriba\n```grafico\n{"series":[{"nombre":"x","puntos":[["2026-01-01",1]]}]}\n```\n');
 assert.equal(m.title,'Prima SPY');assert.deepEqual(m.sections.map(s=>s.heading),['Hipótesis','Entrada','Salida','Evidencia']);
 assert.deepEqual(m.sections[1].table,{head:['Concepto','Condición','Umbral','Acción'],rows:[['VIX menos realizada','>','2 puntos','Abrir']]});
 assert.equal(m.sections[2].lines.length,0);assert.ok(m.sections[3].chart);assert.equal(m.sections[3].lines[0].text,'83 % · días con VIX arriba');
});
test('pasos como Claude Code: cada herramienta con su detalle y la narración entre medio; leer el mapa no es actualizarlo (owner 19/10)',()=>{const chat={messages:[]};consumeEvent(chat,{type:'assistant',message:{content:[{type:'text',text:'Primero miro el mapa.'},{type:'tool_use',name:'Read',input:{file_path:'C:\\kb\\memory\\mapa-vrp.md'}}]}},'claude');consumeEvent(chat,{type:'assistant',message:{content:[{type:'tool_use',name:'Bash',input:{command:'cd "C:/kb" && python -B -m galecore_ai.adapters.cli galecore get market.gex_analysis --symbol SPY 2>&1'}}]}},'claude');consumeEvent(chat,{type:'assistant',message:{content:[{type:'tool_use',name:'Bash',input:{command:'echo hola'}}]}},'claude');assert.deepEqual(chat.steps.map(s=>[s.label,s.detail]),[['Primero miro el mapa.',''],['Leyendo el mapa','memory/mapa-vrp.md'],['Trayendo el GEX de SPY','galecore-ai galecore get market.gex_analysis --symbol SPY 2>&1'],['Trabajando','echo hola']]);assert.equal(chat.steps[0].kind,'note');assert.equal(chat.messages.length,0);});
test('proyecto sin tipo: se crea sólo con nombre y pasa a estrategia cuando el trader dice sí (owner 19/10)',async t=>{const {kb,service}=setup(t);const p=(await route(service,'POST','/workspaces',{label:'Idea QQQ'})).value;assert.equal(p.type,undefined);assert.equal(p.strategyName,undefined);const dir=path.join(kb,'workspaces','idea_qqq');const out=require('child_process').execFileSync('python',[path.join(__dirname,'mark_strategy.py')],{cwd:dir,encoding:'utf8'});assert.equal(JSON.parse(out).ok,true);const again=(await route(service,'GET','/workspaces')).value.projects.find(x=>x.id==='idea_qqq');assert.equal(again.type,undefined);assert.ok(again.strategies.includes('idea_qqq'));assert.equal(again.relative,'workspaces/idea_qqq');assert.equal(fs.existsSync(path.join(kb,'strategies','idea_qqq')),false);});
test('codex: la narración intermedia pasa a los pasos; en el chat queda sólo la respuesta del turno (owner 19/10)',()=>{const chat={messages:[{id:'a',role:'assistant',text:'Respuesta de antes',turn:1}],turnStartedAt:2};for(const text of ['Voy a comparar las cinco.','MSFT es la candidata.','**MSFT es la mejor candidata.**'])consumeEvent(chat,{type:'item.completed',item:{type:'agent_message',text}},'codex');assert.deepEqual(chat.messages.map(m=>m.text),['Respuesta de antes','**MSFT es la mejor candidata.**']);assert.deepEqual(chat.steps.map(s=>s.label),['Voy a comparar las cinco.','MSFT es la candidata.']);});
test('el detalle de un paso no guarda secretos (revisión 19/10)',()=>{const c={messages:[]};consumeEvent(c,{type:'assistant',message:{content:[{type:'tool_use',name:'Bash',input:{command:'curl -H "Authorization: Bearer abc123" http://x?token=zzz'}}]}},'claude');assert.doesNotMatch(c.steps[0].detail,/abc123|zzz/);});

test('varias conversaciones a la vez: el mismo proyecto y Cartera no se bloquean; el tope global y la propia conversación sí (WS-0057 J)',async t=>{
 const {base,kb,local}=setup(t);const {EventEmitter}=require('events');const procs=[];
 fs.mkdirSync(path.join(base,'galecore-ai'));fs.writeFileSync(path.join(base,'galecore-ai','PRODUCT.md'),'núcleo de test');
 const spawnProcess=()=>{const proc=new EventEmitter();proc.stdout=new EventEmitter();proc.stderr=new EventEmitter();proc.stdin={write(){},end(){}};proc.kill=()=>{};procs.push(proc);return proc;};
 const service=createWorkspaces({root:path.dirname(kb),kb,local,binaries:{claude:'claude'},environment:()=>({}),legacyProjects:()=>[{id:'portfolio',label:'Cartera',dir:kb,relative:'.'}],legacySessions:()=>[{id:'s',state:'running',project:'portfolio'}],spawnProcess});
 const mk=async project=>(await route(service,'POST','/chats',{project,provider:'claude'})).value;
 const [a,b,c,d,e]=[await mk('personal'),await mk('personal'),await mk('portfolio'),await mk('personal'),await mk('personal')];
 const say=ch=>route(service,'POST','/chats/'+ch.id+'/messages',{text:'hola'});
 await say(a);await say(b);await say(c);          // dos del mismo proyecto y una de Cartera, todas corriendo
 await assert.rejects(say(a),/está respondiendo/);   // la propia conversación sigue protegida
 await say(d);
 await assert.rejects(say(e),/cuatro conversaciones/); // tope global
 for(const p of procs)p.emit('close',0);
});

test('WS-0059: el contexto común conserva bloques útiles y avisa fallos sin copiar stderr',async t=>{
 const {base,kb,local}=setup(t);const {EventEmitter}=require('events');
 fs.mkdirSync(path.join(base,'galecore-ai'));fs.writeFileSync(path.join(base,'galecore-ai/PRODUCT.md'),'núcleo único');
 const dir=path.join(base,'galecore-lab/context');fs.mkdirSync(dir,{recursive:true});
 fs.writeFileSync(path.join(dir,'session_context.py'),"import sys\nprint('[reloj] fixture')\nprint('private-token', file=sys.stderr)\nsys.exit(1)\n");
 fs.writeFileSync(path.join(dir,'match_request.py'),"print('[method] fixture')\n");
 const contexts=[];
 const service=createWorkspaces({root:base,kb,local,binaries:{claude:'fixture'},environment:()=>({}),legacyProjects:()=>[],legacySessions:()=>[],spawnProcess:(_,args)=>{
  contexts.push(fs.readFileSync(args[args.indexOf('--append-system-prompt-file')+1],'utf8'));
  const proc=new EventEmitter();proc.stdout=new EventEmitter();proc.stderr=new EventEmitter();proc.stdin={write(){},end(){}};proc.kill=()=>{};setImmediate(()=>proc.emit('close',0));return proc;
 }});
 const chat=(await route(service,'POST','/chats',{project:'personal',provider:'claude'})).value;
 const send=async()=>{
  await route(service,'POST','/chats/'+chat.id+'/messages',{text:'consulta fixture'});
  for(let i=0;i<100;i++){
   const c=(await route(service,'GET','/chats/'+chat.id)).value;
   if(c.state==='idle')return contexts.at(-1);
   await new Promise(r=>setTimeout(r,20));
  }
  assert.fail('no terminó el turno fixture');
 };
 const failed=await send();
 assert.match(failed,/\[reloj\] fixture/);assert.match(failed,/\[method\] fixture/);
 assert.match(failed,/\[hechos del momento\] contexto no disponible/);assert.doesNotMatch(failed,/private-token/);
 assert.equal(failed.split('núcleo único').length-1,1);
 fs.writeFileSync(path.join(dir,'session_context.py'),'');
 const empty=await send();assert.doesNotMatch(empty,/contexto no disponible/);assert.match(empty,/\[method\] fixture/);
 fs.unlinkSync(path.join(dir,'match_request.py'));
 const missing=await send();assert.match(missing,/\[capacidad del pedido\] contexto no disponible/);
});

test('WS-0113: el Lab corre el respaldo desde contextDir y una falla queda a la vista en el chat',async t=>{
 const {base,kb,local}=setup(t);const {EventEmitter}=require('events');
 fs.mkdirSync(path.join(base,'galecore-ai'));fs.writeFileSync(path.join(base,'galecore-ai/PRODUCT.md'),'núcleo');
 const dir=path.join(base,'lab/context');fs.mkdirSync(dir,{recursive:true});   // como en el VPS: no está bajo root/galecore-lab
 fs.writeFileSync(path.join(dir,'commit_knowledge.py'),"print('no se pudo subir a GitHub (fixture)')\n");
 const service=createWorkspaces({root:base,contextDir:dir,kb,local,binaries:{claude:'fixture'},environment:()=>({}),legacyProjects:()=>[],legacySessions:()=>[],spawnProcess:()=>{
  const proc=new EventEmitter();proc.stdout=new EventEmitter();proc.stderr=new EventEmitter();proc.stdin={write(){},end(){}};proc.kill=()=>{};setImmediate(()=>proc.emit('close',0));return proc;
 }});
 const chat=(await route(service,'POST','/chats',{project:'personal',provider:'claude'})).value;
 await route(service,'POST','/chats/'+chat.id+'/messages',{text:'consulta fixture'});
 for(let i=0;i<200;i++){
  const c=(await route(service,'GET','/chats/'+chat.id)).value;
  if(c.state==='idle'&&c.notice){assert.match(c.notice,/Respaldo: no se pudo subir a GitHub \(fixture\)/);return;}
  await new Promise(r=>setTimeout(r,20));
 }
 assert.fail('el aviso de respaldo no llegó al chat');
});

test('permisos en el chat como en el CLI: el pedido queda a la vista, el trader responde y puede pasar a Auto en medio (owner 24/10)',async t=>{
 const {base,kb,local}=setup(t);const {EventEmitter}=require('events');let proc;const sent=[];
 fs.mkdirSync(path.join(base,'galecore-ai'));fs.writeFileSync(path.join(base,'galecore-ai','PRODUCT.md'),'núcleo de test');
 let engineArgs;
 const spawnProcess=(_,args)=>{engineArgs=args;proc=new EventEmitter();proc.stdout=new EventEmitter();proc.stderr=new EventEmitter();proc.stdin={write(l){sent.push(JSON.parse(l));},end(){this.writableEnded=true;}};proc.kill=()=>{};return proc;};
 const service=createWorkspaces({root:path.dirname(kb),kb,local,binaries:{claude:'claude'},environment:()=>({}),legacyProjects:()=>[],legacySessions:()=>[],spawnProcess});
 const chat=(await route(service,'POST','/chats',{project:'personal',provider:'claude'})).value;
 await route(service,'POST','/chats/'+chat.id+'/messages',{text:'guardá la investigación'});
 await new Promise(r=>setTimeout(r,300));
 assert.deepEqual(engineArgs.slice(engineArgs.indexOf('--permission-mode'),engineArgs.indexOf('--permission-mode')+2),['--permission-mode','default']);
 assert.deepEqual(engineArgs.slice(engineArgs.indexOf('--permission-prompt-tool'),engineArgs.indexOf('--permission-prompt-tool')+2),['--permission-prompt-tool','stdio']);
 assert.ok(!engineArgs.includes('bypassPermissions')&&!engineArgs.includes('--permission-prompts'));
 assert.equal(sent[0].request.subtype,'initialize');assert.equal(sent[1].message.content,'guardá la investigación');
 const ask=(id,file)=>proc.stdout.emit('data',Buffer.from(JSON.stringify({type:'control_request',request_id:id,request:{subtype:'can_use_tool',tool_name:'Write',input:{file_path:file,content:'x'},permission_suggestions:[{type:'setMode',mode:'acceptEdits',destination:'session'}],tool_use_id:'u-'+id}})+'\n'));
 ask('r1','C:/k/files/research.json');
 let c=(await route(service,'GET','/chats/'+chat.id)).value;
 assert.equal(c.permission.id,'r1');assert.equal(c.permission.label,'Guardando research.json');assert.equal(c.permission.always,true);assert.equal(c.activity,'Esperando tu permiso');
 await route(service,'POST','/chats/'+chat.id+'/permission',{id:'r1',decision:'always'});
 assert.deepEqual(sent.at(-1).response.response,{behavior:'allow',updatedInput:{file_path:'C:/k/files/research.json',content:'x'},updatedPermissions:[{type:'setMode',mode:'acceptEdits',destination:'session'}]});
 assert.equal((await route(service,'GET','/chats/'+chat.id)).value.permission,null);
 await assert.rejects(route(service,'POST','/chats/'+chat.id+'/permission',{id:'r1',decision:'allow'}),/ya no está activo/);
 ask('r2','C:/k/files/otra.json');await route(service,'POST','/chats/'+chat.id+'/permission',{id:'r2',decision:'deny'});
 assert.equal(sent.at(-1).response.response.behavior,'deny');
 // Auto en medio de la respuesta: el motor recibe el modo nuevo.
 await route(service,'POST','/chats/'+chat.id+'/mode',{mode:'auto'});assert.deepEqual(sent.at(-1).request,{subtype:'set_permission_mode',mode:'auto'});
 await route(service,'POST','/chats/'+chat.id+'/mode',{mode:'manual'});assert.deepEqual(sent.at(-1).request,{subtype:'set_permission_mode',mode:'default'});
 await route(service,'POST','/chats/'+chat.id+'/mode',{mode:'auto'});
 // Lo que el trader negó no se muestra como error; al terminar el turno se cierra la entrada del motor.
 proc.stdout.emit('data',Buffer.from(JSON.stringify({type:'result',is_error:false,result:'Listo sin guardar otra.json',permission_denials:[{tool_name:'Write',tool_use_id:'u-r2'}]})+'\n'));
 assert.ok(proc.stdin.writableEnded);proc.emit('close',0);
 c=(await route(service,'GET','/chats/'+chat.id)).value;assert.equal(c.error,null);assert.equal(c.state,'idle');assert.equal(c.mode,'auto');
});

test('el contexto no lleva el mapa existente (es a pedido) y sí la skill de diseño y la del mapa de galecore-ai/config',async t=>{
 const {base,kb,local}=setup(t);const {EventEmitter}=require('events');
 fs.mkdirSync(path.join(base,'galecore-ai'));fs.writeFileSync(path.join(base,'galecore-ai','PRODUCT.md'),'núcleo');
 const p0=path.join(kb,'workspaces/personal');fs.mkdirSync(path.join(p0,'memory'),{recursive:true});
 const contexts=[];
 const spawnProcess=(bin,args)=>{const proc=new EventEmitter();proc.stdout=new EventEmitter();proc.stderr=new EventEmitter();proc.stdin={write(){},end(){}};proc.kill=()=>{};
  const f=args[args.indexOf('--append-system-prompt-file')+1];contexts.push(fs.readFileSync(f,'utf8'));setImmediate(()=>proc.emit('close',0));return proc;};
 const service=createWorkspaces({root:base,kb,local,binaries:{claude:'claude'},environment:()=>({}),legacyProjects:()=>[],legacySessions:()=>[],spawnProcess});
 const chat=(await route(service,'POST','/chats',{project:'personal',provider:'claude'})).value;
 fs.writeFileSync(path.join(p0,'memory','mapa-19cfc2d9.md'),'# Mapa\n');
 await route(service,'POST','/chats/'+chat.id+'/messages',{text:'seguimos con la idea'});
 await new Promise(r=>setTimeout(r,300));
 const ctx=contexts.at(-1);
 assert.ok(ctx.includes(path.join(base,'galecore-ai','config','skills','strategy-design','SKILL.md')));
 assert.ok(!ctx.includes('mapa-19cfc2d9.md'));assert.ok(ctx.includes(path.join(base,'galecore-lab','skills','mapa','SKILL.md')));   // WS-0071 AC-4: el mapa es a pedido, el turno no lleva su ruta
 assert.ok(!ctx.includes('.worktrees'));
});

test('un proyecto puede declarar su estrategia con otro nombre y mark_strategy conserva el vínculo (owner 26/10)',async t=>{const {kb,service}=setup(t);await route(service,'POST','/workspaces',{label:'Sandwich SPY',type:'strategy'});const dir=path.join(kb,'strategies','sandwich_spy'),file=path.join(dir,'workspace.json');const meta=JSON.parse(fs.readFileSync(file,'utf8'));fs.writeFileSync(file,JSON.stringify({id:meta.id,label:meta.label,type:'strategy',strategyName:'sandwich_spx_0dte_1345'}));const linked=(await route(service,'GET','/workspaces')).value.projects.find(x=>x.id==='sandwich_spy');assert.ok(linked.strategies.includes('sandwich_spx_0dte_1345'));require('child_process').execFileSync('python',[path.join(__dirname,'mark_strategy.py')],{cwd:dir,encoding:'utf8'});assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')).strategies,['sandwich_spx_0dte_1345']);fs.writeFileSync(file,JSON.stringify({id:meta.id,label:meta.label,type:'strategy',strategyName:'../fuera'}));assert.deepEqual((await route(service,'GET','/workspaces')).value.projects.find(x=>x.id==='sandwich_spy').strategies,['sandwich_spy']);});

test('la carpeta de una estrategia no abre un proyecto aparte si otro proyecto ya la declara (owner 26/10)',async t=>{const {base,kb,local}=setup(t);const make=legacy=>createWorkspaces({root:base,kb,local,binaries:{codex:null,claude:null},environment:()=>({}),instructions:()=>'',legacyProjects:()=>legacy,legacySessions:()=>[]});const legacy=[{id:'sandwich_spx',label:'sandwich spx',relative:'strategies/sandwich_spx'}];const solo=make(legacy);assert.ok((await route(solo,'GET','/workspaces')).value.projects.some(x=>x.id==='sandwich_spx'));await route(solo,'POST','/workspaces',{label:'Sandwich SPY',type:'strategy'});const file=path.join(kb,'strategies','sandwich_spy','workspace.json');const m=JSON.parse(fs.readFileSync(file,'utf8'));fs.writeFileSync(file,JSON.stringify({id:m.id,label:m.label,type:'strategy',strategyName:'sandwich_spx'}));const ids=(await route(make(legacy),'GET','/workspaces')).value.projects.filter(x=>x.strategies.includes('sandwich_spx')).map(x=>x.id);assert.deepEqual(ids,['sandwich_spy']);});

test('el mapa del proyecto se lee sin conversación: el último de memory/, o vacío (owner 26/10)',async t=>{const {kb,service}=setup(t);const p=(await route(service,'POST','/workspaces',{label:'Sandwich SPY',type:'strategy'})).value;assert.equal((await route(service,'GET','/workspaces/'+p.id+'/mapa')).value.mapa,null);const mem=path.join(kb,'strategies',p.id,'memory');fs.mkdirSync(mem,{recursive:true});fs.writeFileSync(path.join(mem,'mapa-viejo.md'),'# Viejo\n');await new Promise(r=>setTimeout(r,20));fs.writeFileSync(path.join(mem,'mapa-nuevo.md'),'# Sandwich SPX\n');const mapa=(await route(service,'GET','/workspaces/'+p.id+'/mapa')).value.mapa;assert.equal(mapa.path,'memory/mapa-nuevo.md');assert.equal(mapa.title,'Sandwich SPX');});

test('investigaciones del proyecto: carpeta de sólo lectura con las anotadas con su id; cuerpo legible; borrar el proyecto las borra (WS-0066)',async t=>{
 const {kb,service}=setup(t);const p=(await route(service,'POST','/workspaces',{label:'Empresas test',type:'analysis'})).value;const other=(await route(service,'POST','/workspaces',{label:'Otro test',type:'analysis'})).value;
 const research=path.join(kb,'research');fs.mkdirSync(research,{recursive:true});
 const doc=(project,title)=>'---\nschema_version: "1"\ncreated_at: \'2026-10-27T10:00:00Z\'\n'+(project?'project: '+project+'\n':'')+'kind: research\nrevisions: []\n---\n\n# '+title+'\n\nHallazgo legible.\n';
 fs.writeFileSync(path.join(research,'2026-10-27-mia.md'),doc(p.id,'Mia'));
 fs.writeFileSync(path.join(research,'2026-10-27-ajena.md'),doc(other.id,'Ajena'));
 fs.writeFileSync(path.join(research,'2026-10-27-comun.md'),doc(null,'Comun'));
 fs.writeFileSync(path.join(research,'2026-10-27-crlf.md'),doc('"'+p.id+'"','Crlf').replace(/\n/g,'\r\n'));
 const files=(await route(service,'GET','/workspaces/'+p.id+'/files')).value;
 const folder=files.tree.find(n=>n.name==='investigaciones');assert.equal(folder.kind,'folder');
 assert.deepEqual(folder.children.map(c=>c.path).sort(),['investigaciones/2026-10-27-crlf.md','investigaciones/2026-10-27-mia.md']);
 const mine=(await route(service,'GET','/workspaces/'+p.id+'/files?path=investigaciones/2026-10-27-mia.md')).value;
 assert.match(mine.text,/^# Mia/);assert.match(mine.text,/Hallazgo legible/);assert.doesNotMatch(mine.text,/schema_version|project:/);
 assert.match((await route(service,'GET','/workspaces/'+p.id+'/files?path=investigaciones/2026-10-27-crlf.md')).value.text,/^# Crlf/);
 await assert.rejects(route(service,'GET','/workspaces/'+p.id+'/files?path=investigaciones/2026-10-27-ajena.md'),/no encontrado/);
 await assert.rejects(route(service,'GET','/workspaces/'+p.id+'/files?path=investigaciones/2026-10-27-comun.md'),/no encontrado/);
 assert.equal((await route(service,'GET','/workspaces/'+other.id+'/files')).value.tree.find(n=>n.name==='investigaciones').children.length,1);
 fs.writeFileSync(path.join(kb,'workspaces',p.id,'notas.md'),'n');
 for(const [op,body] of [['write',{path:'investigaciones/x.md',text:'x',create:true}],['write',{path:'investigaciones/2026-10-27-mia.md',text:'x'}],['mkdir',{path:'investigaciones/sub'}],['rename',{from:'investigaciones/2026-10-27-mia.md',to:'otra.md'}],['rename',{from:'notas.md',to:'investigaciones/z.md'}],['delete',{path:'investigaciones/2026-10-27-mia.md'}]])
  await assert.rejects(route(service,'POST','/workspaces/'+p.id+'/files/'+op,body),/sólo de lectura/);
 assert.ok(fs.existsSync(path.join(research,'2026-10-27-mia.md')));
 const r=await route(service,'POST','/workspaces/'+p.id+'/archive',{});assert.equal(r.value.deleted,true);
 assert.equal(fs.existsSync(path.join(research,'2026-10-27-mia.md')),false);assert.equal(fs.existsSync(path.join(research,'2026-10-27-crlf.md')),false);
 assert.ok(fs.existsSync(path.join(research,'2026-10-27-ajena.md')));assert.ok(fs.existsSync(path.join(research,'2026-10-27-comun.md')));
});
test('editar el último mensaje saca el pedido y su respuesta y le avisa al motor (WS-0067)',async t=>{
 const {EventEmitter}=require('events');const {base,kb,local}=setup(t);fs.mkdirSync(path.join(base,'galecore-ai'),{recursive:true});fs.writeFileSync(path.join(base,'galecore-ai','PRODUCT.md'),'núcleo');
 const sent=[];const spawnProcess=()=>{const proc=new EventEmitter();proc.stdout=new EventEmitter();proc.stderr=new EventEmitter();proc.stdin={write(v){sent.push(String(v));},end(v){if(v)sent.push(String(v));}};proc.kill=()=>{};setImmediate(()=>proc.emit('close',0));return proc;};
 const service=createWorkspaces({root:base,kb,local,binaries:{claude:'claude',codex:'codex'},environment:()=>({}),instructions:()=>'',legacyProjects:()=>[],legacySessions:()=>[],spawnProcess});
 const chat=(await route(service,'POST','/chats',{project:'personal',provider:'claude'})).value;
 await route(service,'POST','/chats/'+chat.id+'/messages',{text:'primero'});await new Promise(r=>setTimeout(r,100));
 const before=(await route(service,'GET','/chats/'+chat.id)).value.messages.length;
 await route(service,'POST','/chats/'+chat.id+'/messages',{text:'segundo mejor',replace:true});
 const after=(await route(service,'GET','/chats/'+chat.id)).value.messages;
 assert.equal(before,1);assert.deepEqual(after.map(m=>m.text),['segundo mejor']);   // sólo el texto nuevo queda a la vista
 assert.ok(sent.some(s=>s.includes('reemplaza al pedido anterior')&&s.includes('primero')&&s.includes('segundo mejor')));
 await new Promise(r=>setTimeout(r,300));
});
test('mandar ya: tras cortar el turno, el envío siguiente espera a que cierre el proceso y no da 409 (WS-0067)',async t=>{
 const {EventEmitter}=require('events');const {base,kb,local}=setup(t);fs.mkdirSync(path.join(base,'galecore-ai'),{recursive:true});fs.writeFileSync(path.join(base,'galecore-ai','PRODUCT.md'),'núcleo');
 const procs=[];const spawnProcess=()=>{const proc=new EventEmitter();proc.stdout=new EventEmitter();proc.stderr=new EventEmitter();proc.stdin={write(){},end(){}};
  proc.kill=()=>setTimeout(()=>proc.emit('close',1),150);procs.push(proc);if(procs.length>1)setImmediate(()=>proc.emit('close',0));return proc;};   // el primero sólo cierra al cortarlo
 const service=createWorkspaces({root:base,kb,local,binaries:{claude:'claude',codex:'codex'},environment:()=>({}),instructions:()=>'',legacyProjects:()=>[],legacySessions:()=>[],spawnProcess});
 const chat=(await route(service,'POST','/chats',{project:'personal',provider:'claude'})).value;
 await route(service,'POST','/chats/'+chat.id+'/messages',{text:'largo'});await new Promise(r=>setTimeout(r,100));
 await route(service,'POST','/chats/'+chat.id+'/stop',{});
 await route(service,'POST','/chats/'+chat.id+'/messages',{text:'ya'});   // sin esperar: antes daba 409
 await new Promise(r=>setTimeout(r,300));
 assert.equal(procs.length,2);
});
test('uso: se guarda lo que informan Claude y Codex en eventos reales, sin estimar (WS-0067)',()=>{
 const read=f=>fs.readFileSync(path.join(__dirname,'fixtures',f),'utf8').trim().split('\n').map(l=>JSON.parse(l));
 const claude={messages:[],turnStartedAt:1};read('eventos-reales-claude.jsonl').forEach(e=>consumeEvent(claude,e,'claude'));
 assert.equal(claude.usage.turns.length,1);
 const t=claude.usage.turns[0];assert.ok(t.input>=14763&&t.output===4&&t.cached===13813);assert.equal(typeof t.costUsd,'number');
 assert.ok(claude.usage.context.window>=200000&&claude.usage.context.used>0);
 assert.equal(claude.usage.limit.status,'allowed_warning');assert.equal(typeof claude.usage.limit.windows.five_hour.utilization,'number');
 const previousHome=process.env.CODEX_HOME;process.env.CODEX_HOME=fs.mkdtempSync(path.join(os.tmpdir(),'codex-empty-'));   // sin sesiones: el test no depende del ~/.codex de quien lo corre
 const codex={messages:[],turnStartedAt:1};read('eventos-reales-codex.jsonl').forEach(e=>consumeEvent(codex,e,'codex'));
 if(previousHome===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=previousHome;
 assert.deepEqual(codex.usage.turns.map(({at,...x})=>x),[{input:17340,cached:13440,output:5}]);
 assert.equal(codex.usage.context,undefined);assert.equal(codex.usage.limit,undefined);   // no lo informa: no se inventa
});
test('/skill y @agente: el Lab le indica al motor leer la pieza con space show, igual en Claude y Codex (WS-0067)',async t=>{
 const {EventEmitter}=require('events');const {base,kb,local}=setup(t);fs.mkdirSync(path.join(base,'galecore-ai'),{recursive:true});fs.writeFileSync(path.join(base,'galecore-ai','PRODUCT.md'),'núcleo');
 const sent=[];const spawnProcess=()=>{const proc=new EventEmitter();proc.stdout=new EventEmitter();proc.stderr=new EventEmitter();proc.stdin={write(v){sent.push(String(v));},end(v){if(v)sent.push(String(v));}};proc.kill=()=>{};setImmediate(()=>proc.emit('close',0));return proc;};
 const service=createWorkspaces({root:base,kb,local,binaries:{claude:'claude',codex:'codex'},environment:()=>({CODEX_HOME:path.join(local,'codex')}),instructions:()=>'',legacyProjects:()=>[],legacySessions:()=>[],spawnProcess});
 const mentions=[{kind:'skill',key:'valuar-empresa',title:'Valuar empresa'},{kind:'agent',key:'oportunidades',title:'Oportunidades'},{kind:'skill',key:'../malo',title:'x'},{kind:'data',key:'otro',title:'y'}];
 for(const provider of ['claude','codex']){
  sent.length=0;const chat=(await route(service,'POST','/chats',{project:'personal',provider})).value;
  await route(service,'POST','/chats/'+chat.id+'/messages',{text:'/valuar-empresa de AAPL con @oportunidades',mentions});await new Promise(r=>setTimeout(r,100));
  const prompt=sent.join('\n');
  assert.match(prompt,/aplicá la skill «Valuar empresa» \(leela con `space show skill\/valuar-empresa`/);
  assert.match(prompt,/trabajá con el agente «Oportunidades» \(leela con `space show agent\/oportunidades`/);
  assert.ok(!prompt.includes('malo')&&!prompt.includes('otro'));                       // sólo skills y agentes, con clave válida
  assert.equal((await route(service,'GET','/chats/'+chat.id)).value.messages[0].text,'/valuar-empresa de AAPL con @oportunidades');   // el chat conserva lo que escribió
 }
});
test('segundo plano: subagentes y comandos en segundo plano salen de los eventos reales y los pasos del subagente no se mezclan (WS-0067)',()=>{
 const events=fs.readFileSync(path.join(__dirname,'fixtures','eventos-reales-segundo-plano.jsonl'),'utf8').trim().split('\n').map(l=>JSON.parse(l));
 const chat={messages:[],steps:[],tasks:[],turnStartedAt:1};const seen=[];
 for(const e of events){consumeEvent(chat,e,'claude');seen.push(chat.tasks.map(t=>t.id.slice(0,4)+':'+t.status).join(','));}
 const agent=chat.tasks.find(t=>t.kind==='agent'),cmd=chat.tasks.find(t=>t.kind==='command');
 assert.equal(chat.tasks.length,2);                                   // la tarea interna del subagente (owned_by_subagent) no se muestra
 assert.deepEqual([agent.label,agent.agentType,agent.status],['Contar archivos del directorio','Explore','completed']);
 assert.equal(cmd.label,'Sleep 4 seconds in background');assert.equal(cmd.status,'completed');
 assert.ok(agent.tools>=3&&agent.tokens>20000&&agent.last);            // progreso del subagente
 assert.match(agent.summary,/720/);
 assert.ok(seen.some(s=>/ab4e:running/.test(s)&&/bpmv:running/.test(s)));   // los dos corrieron a la vez
 assert.ok(!(chat.steps||[]).some(s=>/find |PowerShell|Measure-Object/.test(s.detail||'')));   // los pasos internos del subagente no van a los pasos del chat
});
test('Codex: los límites de 5 h y semanal salen del archivo de su sesión (lo último que escribió el motor)',()=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'codex-home-')),id='01a18486-73cd-7261-9074-8400c2ef0a40',dir=path.join(home,'sessions','2026','10','28');
 fs.mkdirSync(dir,{recursive:true});
 const line=(p,s)=>JSON.stringify({type:'event_msg',payload:{type:'token_count',rate_limits:{primary:{used_percent:p,window_minutes:300,resets_at:1793242588},secondary:{used_percent:s,window_minutes:10080,resets_at:1793801859}}}});
 fs.writeFileSync(path.join(dir,'rollout-2026-10-28T18-59-26-'+id+'.jsonl'),[line(3,5),JSON.stringify({type:'x'}),line(7,6)].join('\n')+'\n');
 const l=codexLimits(id,home);
 assert.deepEqual(l,{windows:{five_hour:{utilization:0.07,resetsAt:1793242588},seven_day:{utilization:0.06,resetsAt:1793801859}}});
 assert.equal(codexLimits('no-existe',home),undefined);assert.equal(codexLimits('../x',home),undefined);
 fs.rmSync(home,{recursive:true,force:true});
});


test('Codex: abrir un chat existente recupera contexto y cuotas de su sesión, sin sumar tokens de todo el turno',async t=>{
 const {base,local,service}=setup(t),home=path.join(base,'codex'),id='01a18486-73cd-7261-9074-8400c2ef0a40';
 const previous=process.env.CODEX_HOME;process.env.CODEX_HOME=home;
 t.after(()=>{if(previous===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=previous;});
 const dir=path.join(home,'sessions','2025','01','01');fs.mkdirSync(dir,{recursive:true});
 const file=path.join(dir,'rollout-'+id+'.jsonl');
 const token=payload=>JSON.stringify({type:'event_msg',payload:{type:'token_count',...payload}});
 const limits={primary:{used_percent:9,window_minutes:300},secondary:{used_percent:7,window_minutes:10080}};
 fs.writeFileSync(file,[token({rate_limits:limits}),token({info:{last_token_usage:{total_tokens:52912},total_token_usage:{total_tokens:226710},model_context_window:475000},rate_limits:null}),'partial'].join('\n'));
 const created=await route(service,'POST','/chats',{project:'personal',provider:'codex'});
 const chat={...created.value,nativeId:id,usage:{turns:[{at:'2026-10-28T19:00:00Z',input:1,cached:1,output:1}]}};
 fs.writeFileSync(path.join(local,'chats',chat.id+'.json'),JSON.stringify(chat));
 const loaded=(await route(service,'GET','/chats/'+chat.id)).value;
 assert.deepEqual(loaded.usage.context,{used:52912,window:475000});
 assert.equal(loaded.usage.limit.windows.five_hour.utilization,.09);
 assert.equal(loaded.usage.limit.windows.seven_day.utilization,.07);
 assert.equal(loaded.usage.turns.length,1);
 const {codexTelemetry}=require('./lab-workspaces');
 fs.appendFileSync(file,'\n'+token({info:{last_token_usage:{total_tokens:0},model_context_window:475000},rate_limits:{primary:{used_percent:0,window_minutes:300}}}));
 assert.deepEqual(codexTelemetry(id,home).context,{used:0,window:475000});
 assert.equal(codexLimits(id,home).windows.five_hour.utilization,0);
 assert.equal(codexTelemetry('../outside',home),undefined);
 fs.writeFileSync(file,token({info:{last_token_usage:{total_tokens:100},model_context_window:0},rate_limits:{primary:{used_percent:10,window_minutes:60}}}));
 assert.equal(codexTelemetry(id,home),undefined);
});

test('Claude: chats anteriores recuperan caché con su fecha original y no pisan métricas ya guardadas',async t=>{
 const {base,local,service}=setup(t),home=path.join(base,'claude'),nativeId='2a0b42dd-5afa-4872-835a-8fb3d7974ddb';
 const previous=process.env.CLAUDE_CONFIG_DIR;process.env.CLAUDE_CONFIG_DIR=home;
 t.after(()=>{if(previous===undefined)delete process.env.CLAUDE_CONFIG_DIR;else process.env.CLAUDE_CONFIG_DIR=previous;});
 const dir=path.join(home,'projects','project');fs.mkdirSync(dir,{recursive:true});
 const file=path.join(dir,nativeId+'.jsonl'),at='2026-10-27T17:57:05.962Z';
 const event={type:'assistant',sessionId:nativeId,timestamp:at,message:{usage:{input_tokens:2,cache_creation_input_tokens:2318,cache_read_input_tokens:45137,output_tokens:1091}}};
 fs.writeFileSync(file,[JSON.stringify(event),JSON.stringify({...event,isSidechain:true,message:{usage:{input_tokens:999,cache_read_input_tokens:999}}}),'partial'].join('\n'));
 const chat=(await route(service,'POST','/chats',{project:'personal',provider:'claude'})).value;
 chat.nativeId=nativeId;
 const saved=path.join(local,'chats',chat.id+'.json');fs.writeFileSync(saved,JSON.stringify(chat));
 const loaded=(await route(service,'GET','/chats/'+chat.id)).value;
 assert.deepEqual(loaded.usage.turns,[{at,input:47457,cached:45137,output:1091}]);
 assert.equal(loaded.usage.context,undefined);assert.equal(loaded.usage.limit,undefined);
 assert.equal(JSON.parse(fs.readFileSync(saved,'utf8')).usage,undefined); // GET no migra ni duplica turnos.
 assert.deepEqual((await route(service,'GET','/chats/'+chat.id)).value.usage,loaded.usage);
 chat.usage={turns:[{at:'2026-10-28T20:00:00Z',input:200,cached:100,output:10}],context:{used:200,window:1000},limit:{windows:{}}};
 fs.writeFileSync(saved,JSON.stringify(chat));
 assert.deepEqual((await route(service,'GET','/chats/'+chat.id)).value.usage,chat.usage);
 const {claudeLastUsage}=require('./lab-workspaces');
 assert.equal(claudeLastUsage('../outside',home),undefined);
 fs.writeFileSync(file,JSON.stringify({...event,timestamp:'bad'}));assert.equal(claudeLastUsage(nativeId,home),undefined);
 fs.writeFileSync(file,JSON.stringify({...event,sessionId:'another-session'}));assert.equal(claudeLastUsage(nativeId,home),undefined);
 fs.unlinkSync(file);assert.equal(claudeLastUsage(nativeId,home),undefined);
});

test('WS-0071 AC-1: workspace.json sin tipo lleva strategies; los formatos viejos se migran al leer sin reescribirse',async t=>{const {kb,service}=setup(t);const a=(await route(service,'POST','/workspaces',{label:'Argentina'})).value;assert.deepEqual(a.strategies,[]);assert.equal(a.strategyName,undefined);const file=path.join(kb,'workspaces','argentina','workspace.json');const saved=JSON.parse(fs.readFileSync(file,'utf8'));assert.equal('type' in saved,false);assert.deepEqual(saved.strategies,[]);
 fs.writeFileSync(file,JSON.stringify({id:'argentina',label:'Argentina',type:'strategy',strategyName:'bonos_ar'}));const before=fs.readFileSync(file,'utf8');const migrated=(await route(service,'GET','/workspaces')).value.projects.find(x=>x.id==='argentina');assert.deepEqual(migrated.strategies,['bonos_ar']);assert.ok(migrated.strategies.includes('bonos_ar'));assert.equal(fs.readFileSync(file,'utf8'),before);
 fs.writeFileSync(file,JSON.stringify({id:'argentina',label:'Argentina',type:'analysis'}));assert.deepEqual((await route(service,'GET','/workspaces')).value.projects.find(x=>x.id==='argentina').strategies,[]);
 const s=(await route(service,'POST','/workspaces',{label:'VRP',type:'strategy'})).value;assert.deepEqual(s.strategies,['vrp']);assert.equal(s.relative,'strategies/vrp');});
test('WS-0071 AC-2: mark_strategy agrega varias estrategias al mismo proyecto, es idempotente y rechaza la de otro proyecto',async t=>{const {kb,service}=setup(t);await route(service,'POST','/workspaces',{label:'Argentina'});await route(service,'POST','/workspaces',{label:'Brasil'});
 const run=(project,name)=>{try{return JSON.parse(require('child_process').execFileSync('python',[path.join(__dirname,'mark_strategy.py'),name],{cwd:path.join(kb,'workspaces',project),encoding:'utf8'}));}catch(e){return JSON.parse(e.stdout);}};
 assert.equal(run('argentina','bonos_ar').ok,true);assert.equal(run('argentina','evento_ar').ok,true);assert.equal(run('argentina','bonos_ar').changed,false);
 const rejected=run('brasil','bonos_ar');assert.equal(rejected.ok,false);assert.match(rejected.error,/argentina/);
 const list=(await route(service,'GET','/workspaces')).value.projects;assert.deepEqual(list.find(x=>x.id==='argentina').strategies,['bonos_ar','evento_ar']);assert.deepEqual(list.find(x=>x.id==='brasil').strategies,[]);});
test('WS-0071 AC-2: mark_strategy rechaza la estrategia de un proyecto viejo cuya carpeta se llama igual',async t=>{const {kb,service}=setup(t);await route(service,'POST','/workspaces',{label:'Argentina'});
 const old=path.join(kb,'workspaces','bonos_ar');fs.mkdirSync(old,{recursive:true});fs.writeFileSync(path.join(old,'workspace.json'),JSON.stringify({id:'bonos_ar',label:'bonos_ar',type:'strategy',strategyName:'bonos_ar'}));
 let r;try{r=JSON.parse(require('child_process').execFileSync('python',[path.join(__dirname,'mark_strategy.py'),'bonos_ar'],{cwd:path.join(kb,'workspaces','argentina'),encoding:'utf8'}));}catch(e){r=JSON.parse(e.stdout);}
 assert.equal(r.ok,false);assert.match(r.error,/bonos_ar/);
 assert.deepEqual((await route(service,'GET','/workspaces')).value.projects.find(x=>x.id==='argentina').strategies,[]);});
test('WS-0071 AC-3: el contexto del turno lista las estrategias del proyecto y pregunta «¿nueva o una de las que ya tiene?», sin tipos',async t=>{
 const {base,kb,local}=setup(t);const {EventEmitter}=require('events');
 fs.mkdirSync(path.join(base,'galecore-ai'));fs.writeFileSync(path.join(base,'galecore-ai','PRODUCT.md'),'núcleo de test');
 const contexts=[];
 const spawnProcess=(bin,args)=>{contexts.push(fs.readFileSync(args[args.indexOf('--append-system-prompt-file')+1],'utf8'));const proc=new EventEmitter();proc.stdout=new EventEmitter();proc.stderr=new EventEmitter();proc.stdin={write(){},end(){}};proc.kill=()=>{};setImmediate(()=>proc.emit('close',0));return proc;};
 const service=createWorkspaces({root:path.dirname(kb),kb,local,binaries:{claude:'claude'},environment:()=>({}),legacyProjects:()=>[],legacySessions:()=>[],spawnProcess});
 const say=async project=>{const chat=(await route(service,'POST','/chats',{project,provider:'claude'})).value;await route(service,'POST','/chats/'+chat.id+'/messages',{text:'hola'});await new Promise(r=>setTimeout(r,50));return contexts.at(-1);};
 await route(service,'POST','/workspaces',{label:'Argentina'});await route(service,'POST','/workspaces',{label:'Brasil'});
 fs.writeFileSync(path.join(kb,'workspaces','argentina','workspace.json'),JSON.stringify({id:'argentina',label:'Argentina',strategies:['bonos_ar','evento_ar']}));
 const withTwo=await say('argentina');
 assert.match(withTwo,/Estrategias de este proyecto: bonos_ar, evento_ar\./);
 assert.match(withTwo,/vinculala sin preguntar/);assert.doesNotMatch(withTwo,/¿es una estrategia nueva/);
 assert.match(withTwo,/mark_strategy\.py" <nombre>/);assert.doesNotMatch(withTwo,/\((analysis|strategy|personal)\)/);
 assert.doesNotMatch(withTwo,/reescribí/);assert.match(withTwo,/armame el mapa de/);assert.ok(withTwo.includes(path.join(base,'galecore-lab','skills','mapa','SKILL.md')));   // AC-4: el mapa es a pedido, no por turno
 const none=await say('brasil');assert.match(none,/Estrategias de este proyecto: ninguna todavía\./);assert.doesNotMatch(none,/¿es una estrategia nueva/);
 assert.doesNotMatch(await say('personal'),/Estrategias de este proyecto/);
});

test('modos de permisos por motor (WS-0083): cada modo se traduce a su bandera; lo desconocido cae al seguro',async t=>{
 const {permissionMode}=require('./lab-workspaces');
 for(const m of ['default','acceptEdits','auto','plan'])assert.equal(permissionMode('claude',m),m);
 for(const m of ['read-only','workspace-write','auto'])assert.equal(permissionMode('codex',m),m);
 // compatibilidad ('manual') y nunca se saltea: lo ajeno al motor o inventado cae a default / workspace-write
 for(const bad of ['manual',undefined,'bypassPermissions','danger-full-access','dontAsk','read-only','--x'])assert.equal(permissionMode('claude',bad),'default');
 for(const bad of ['manual',undefined,'bypassPermissions','danger-full-access','plan','acceptEdits','default'])assert.equal(permissionMode('codex',bad),'workspace-write');
 const {base,kb,local}=setup(t);const calls=[];let hold=false;
 fs.mkdirSync(path.join(base,'galecore-ai'));fs.writeFileSync(path.join(base,'galecore-ai','PRODUCT.md'),'núcleo de test');
 const {EventEmitter}=require('events');
 const spawnProcess=(_,args)=>{calls.push(args);const proc=new EventEmitter();proc.stdout=new EventEmitter();proc.stderr=new EventEmitter();proc.stdin={write(){},end(){this.writableEnded=true;}};proc.kill=()=>{};if(!hold)setTimeout(()=>proc.emit('close',0),30);return proc;};
 const service=createWorkspaces({root:path.dirname(kb),kb,local,binaries:{claude:'claude',codex:'codex'},environment:()=>({CODEX_HOME:path.join(base,'codex')}),legacyProjects:()=>[],legacySessions:()=>[],spawnProcess});
 fs.mkdirSync(path.join(base,'codex'),{recursive:true});
 const after=(a,flag)=>a[a.indexOf(flag)+1];
 const turn=async(provider,mode,nativeId)=>{
  const c=(await route(service,'POST','/chats',{project:'personal',provider})).value;
  if(nativeId){const f=path.join(local,'chats',c.id+'.json');const j=JSON.parse(fs.readFileSync(f,'utf8'));j.nativeId=nativeId;fs.writeFileSync(f,JSON.stringify(j));}
  await route(service,'POST','/chats/'+c.id+'/messages',{text:'hola',...(mode?{mode}:{})});
  await new Promise(r=>setTimeout(r,100));
  return {args:calls.at(-1),chat:(await route(service,'GET','/chats/'+c.id)).value};
 };
 for(const [sent,want] of [[undefined,'default'],['manual','default'],['acceptEdits','acceptEdits'],['auto','auto'],['plan','plan'],['bypassPermissions','default']]){
  const {args,chat}=await turn('claude',sent);assert.equal(after(args,'--permission-mode'),want);assert.equal(chat.mode,want);assert.ok(!args.includes('bypassPermissions'));
 }
 // Codex nuevo: --sandbox <modo> (Auto: sólo --approve-for-me)
 for(const [sent,want] of [[undefined,'workspace-write'],['manual','workspace-write'],['read-only','read-only'],['danger-full-access','workspace-write']]){
  const {args}=await turn('codex',sent);assert.equal(after(args,'--sandbox'),want);assert.ok(!args.includes('--approve-for-me')&&!args.includes('danger-full-access'));
 }
 const auto=await turn('codex','auto');assert.ok(auto.args.includes('--approve-for-me')&&!auto.args.includes('--sandbox'));
 // Codex retomando: `exec resume` no tiene --sandbox; read-only va como -c antes de `resume`
 const resumed=await turn('codex','read-only','thread-1');
 assert.ok(!resumed.args.includes('--sandbox'));assert.ok(resumed.args.includes('sandbox_mode="read-only"'));assert.ok(resumed.args.indexOf('sandbox_mode="read-only"')<resumed.args.indexOf('resume'));
 const resumedAuto=await turn('codex','auto','thread-2');assert.ok(resumedAuto.args.includes('--approve-for-me')&&!resumedAuto.args.some(a=>a.startsWith('sandbox_mode')));
 // El modo en medio del turno también se valida
 hold=true;const live=(await route(service,'POST','/chats',{project:'personal',provider:'claude'})).value;
 await route(service,'POST','/chats/'+live.id+'/messages',{text:'hola'});await new Promise(r=>setTimeout(r,100));
 assert.equal((await route(service,'POST','/chats/'+live.id+'/mode',{mode:'bypassPermissions'})).value.mode,'default');
 assert.equal((await route(service,'POST','/chats/'+live.id+'/mode',{mode:'plan'})).value.mode,'plan');
});

test('conectores del chat (WS-0091): GaleCore fijo, lista por motor y interruptor por conector en connectors.json',async t=>{
 const {local,service}=setup(t);
 const {recordClaudeInit}=require('./lab-brokers');
 recordClaudeInit(local,{mcp_servers:[{name:'claude.ai IoL',status:'connected'},{name:'claude.ai Gmail',status:'needs-auth'}],tools:['mcp__claude_ai_IoL__get_portfolio']});
 let r=await route(service,'GET','/connectors');
 assert.deepEqual(r.value.galecore,{enabled:true});
 assert.deepEqual(r.value.claude.map(c=>[c.id,c.name,c.status,c.enabled]),[['claude.ai IoL','IoL','connected',false],['claude.ai Gmail','Gmail','needs-auth',false]]);
 assert.equal(r.value.codex.length,2);   // sin Codex instalado: IOL e IBKR
 r=await route(service,'POST','/connectors',{engine:'claude',id:'claude.ai IoL',enabled:true});assert.equal(r.value.enabled,true);
 assert.deepEqual(JSON.parse(fs.readFileSync(path.join(local,'connectors.json'),'utf8')),{claude:{'claude.ai IoL':true}});
 assert.equal((await route(service,'GET','/connectors')).value.claude[0].enabled,true);
 await route(service,'POST','/connectors',{engine:'codex',id:'asdk_app_6a207f00eed0819181227b2ea257ff0b',enabled:true});
 assert.ok(require('./lab-brokers').codexConnectors(local));   // lo que lee el turno de Codex
 for(const bad of [{engine:'claude',id:'claude.ai IoL',enabled:'true'},{engine:'otro',id:'x',enabled:true},{engine:'claude',enabled:true},{engine:'claude',id:'claude.ai IoL'}])await assert.rejects(route(service,'POST','/connectors',bad),/Indicá el motor/);
 await assert.rejects(route(service,'POST','/connectors',{engine:'claude',id:'claude.ai Inventado',enabled:true}),e=>e.status===404);
 // BF-0022: permiso por herramienta
 r=await route(service,'POST','/connectors/tools',{engine:'claude',id:'claude.ai IoL',tool:'get_portfolio',value:'ask'});assert.equal(r.value.value,'ask');
 assert.equal(JSON.parse(fs.readFileSync(path.join(local,'connectors.json'),'utf8')).tools.claude['claude.ai IoL'].get_portfolio,'ask');
 assert.equal((await route(service,'GET','/connectors')).value.claude[0].tools.find(x=>x.name==='get_portfolio').value,'ask');
 await assert.rejects(route(service,'POST','/connectors/tools',{engine:'claude',id:'claude.ai IoL',tool:'validate_order',value:'allow'}),/siempre en Nunca/);
 await assert.rejects(route(service,'POST','/connectors/tools',{engine:'claude',id:'claude.ai IoL',tool:'get_portfolio',value:'quizás'}),/Elegí/);
 await assert.rejects(route(service,'POST','/connectors/tools',{engine:'claude',id:'claude.ai IoL'}),/Indicá/);
});

test('permisos de Claude Code (WS-0083): reglas del producto fijas, las del usuario se validan y llegan al --settings del turno',async t=>{
 const {kb,local,service}=setup(t);
 fs.mkdirSync(path.join(kb,'.claude'));
 fs.writeFileSync(path.join(kb,'.claude','settings.json'),JSON.stringify({permissions:{defaultMode:'acceptEdits',allow:['Read'],deny:['Bash(git push:*)']},autoMemoryEnabled:false}));
 let r=await route(service,'GET','/permissions/claude');
 assert.deepEqual(r.value,{product:{allow:['Read'],ask:[],deny:['Bash(git push:*)']},user:{allow:[],ask:[],deny:[]}});
 r=await route(service,'POST','/permissions/claude',{allow:['Bash(git status:*)',' WebFetch(domain:cnn.com) ','Bash(git status:*)'],ask:['Write']});
 assert.deepEqual(r.value.user,{allow:['Bash(git status:*)','WebFetch(domain:cnn.com)'],ask:['Write'],deny:[]});
 assert.deepEqual(JSON.parse(fs.readFileSync(path.join(local,'claude-permissions.json'),'utf8')).ask,['Write']);
 for(const bad of [{allow:['']},{allow:[3]},{allow:'Bash'},{deny:['hola mundo']},{ask:['Bash()']},{allow:['bypassPermissions']}])
  await assert.rejects(route(service,'POST','/permissions/claude',bad),/inválida|lista/);
 const merged=require('./lab-permissions').mergedSettings(kb,local);
 assert.deepEqual(merged.permissions.allow,['Read','Bash(git status:*)','WebFetch(domain:cnn.com)']);
 assert.equal(merged.permissions.defaultMode,'acceptEdits');assert.deepEqual(merged.permissions.deny,['Bash(git push:*)']);assert.equal(merged.autoMemoryEnabled,false);
 assert.equal(JSON.stringify(merged).includes('bypassPermissions'),false);
});

test('WS-0106: /providers/auth re-resuelve binarios y login de Codex desde el Lab',async t=>{const {EventEmitter}=require('events');const {base,kb,local}=setup(t);const binaries={codex:null,claude:null};let spawned=0;const proc=new EventEmitter();proc.stdout=new EventEmitter();proc.stderr=new EventEmitter();proc.kill=()=>proc.emit('close',1);
 const service=createWorkspaces({root:base,kb,local,binaries,environment:()=>({}),legacyProjects:()=>[],legacySessions:()=>[],refreshBinaries:()=>{binaries.codex='codex';},execute:(bin,args,o,cb)=>cb(null,'Logged in using ChatGPT',''),spawnProcess:()=>{spawned++;return proc;}});
 const noLogin=await route(createWorkspaces({root:base,kb,local,binaries:{},environment:()=>({}),legacyProjects:()=>[],legacySessions:()=>[]}),'POST','/providers/codex/login');assert.equal(noLogin.status,409);
 const st=await route(service,'GET','/providers/auth');assert.deepEqual(st.value.providers.find(p=>p.id==='codex'),{id:'codex',status:'authenticated'});assert.deepEqual(st.value.providers.find(p=>p.id==='claude'),{id:'claude',status:'not-installed'});
 const p=route(service,'POST','/providers/codex/login');await new Promise(r=>setTimeout(r,20));proc.stdout.emit('data','https://auth.openai.com/codex/device\nAB12-CD34EF\n');const r=await p;assert.deepEqual(r.value,{url:'https://auth.openai.com/codex/device',code:'AB12-CD34EF'});assert.equal(spawned,1);
 assert.equal((await route(service,'GET','/providers/auth')).value.codexLoginPending,true);
 await route(service,'POST','/providers/codex/login/cancel');assert.equal((await route(service,'GET','/providers/auth')).value.codexLoginPending,false);

 const cp=new EventEmitter();cp.stdout=new EventEmitter();cp.stderr=new EventEmitter();const wrote=[];cp.stdin={write:d=>wrote.push(d)};cp.kill=()=>cp.emit('close',1);
 const cs=createWorkspaces({root:base,kb,local,binaries:{claude:'claude'},environment:()=>({}),legacyProjects:()=>[],legacySessions:()=>[],execute:(b,a,o,cb)=>cb(null,'{"loggedIn":true}',''),spawnProcess:()=>cp});
 assert.equal((await route(cs,'POST','/providers/claude/login/code',{code:'abcDEF123#xyz'})).status,409);
 const cl=route(cs,'POST','/providers/claude/login');await new Promise(r=>setTimeout(r,20));cp.stdout.emit('data','visit: https://claude.com/cai/oauth/authorize?x=1\nPaste code here if prompted > ');assert.deepEqual((await cl).value,{url:'https://claude.com/cai/oauth/authorize?x=1'});
 assert.equal((await route(cs,'GET','/providers/auth')).value.claudeLoginPending,true);
 assert.equal((await route(cs,'POST','/providers/claude/login/code',{code:'x'})).status,400);
 assert.equal((await route(cs,'POST','/providers/claude/login/code',{code:'abcDEF123#xyz'})).status,200);assert.deepEqual(wrote,['abcDEF123#xyz\n']);
 await route(cs,'POST','/providers/claude/login/cancel');assert.equal((await route(cs,'GET','/providers/auth')).value.claudeLoginPending,false);
 const ws=await route(service,'GET','/workspaces');assert.equal(ws.value.providers.find(p=>p.id==='codex').installed,true);});

test('WS-0106: abrir el Lab lanza la curaduría una vez por hora, sólo en el servidor y nunca al arrancar',async t=>{
 const {base,kb,local}=setup(t);let clock=1e12;const calls=[];
 const make=curation=>createWorkspaces({root:base,kb,local,binaries:{},environment:()=>({}),legacyProjects:()=>[],legacySessions:()=>[],autoSync:true,curation,curationDelayMs:0,now:()=>clock,execute:(bin,args,o,cb)=>{calls.push(args.slice(-3));cb(null,'{"status":"SERVED"}');}});
 const served=()=>calls.filter(a=>a.join(' ')==='task serve --on-use').length;
 const service=make(true);
 assert.equal(served(),0);                                   // el arranque no es uso
 await route(service,'GET','/workspaces');assert.equal(served(),1);
 clock+=30*60*1000;await route(service,'GET','/workspaces');assert.equal(served(),1);   // antes de 1 h: no relanza
 clock+=31*60*1000;await route(service,'GET','/workspaces');assert.equal(served(),2);
 const pc=make(false);await route(pc,'GET','/workspaces');assert.equal(served(),2);      // en la PC no corre
});

test('BF-0020: en el VPS el chat nunca se rechaza aunque una tarea ocupe el lugar; su marca frena la curaduría',async t=>{
 const {base,kb,local}=setup(t);const {EventEmitter}=require('events');const slots=path.join(base,'slots');fs.mkdirSync(slots);
 const old=process.env.GALECORE_TASKS_SLOTS_DIR;process.env.GALECORE_TASKS_SLOTS_DIR=slots;t.after(()=>{if(old===undefined)delete process.env.GALECORE_TASKS_SLOTS_DIR;else process.env.GALECORE_TASKS_SLOTS_DIR=old;});
 fs.writeFileSync(path.join(slots,'place-0.lock'),'');                     // una tarea de fondo ocupa el único lugar
 fs.mkdirSync(path.join(base,'galecore-ai'));fs.writeFileSync(path.join(base,'galecore-ai','PRODUCT.md'),'núcleo de test');
 let spawned=0;const spawnProcess=()=>{spawned++;const proc=new EventEmitter();proc.stdout=new EventEmitter();proc.stderr=new EventEmitter();proc.stdin={write(){},end(){}};proc.kill=()=>{};setImmediate(()=>proc.emit('close',0));return proc;};
 const calls=[];const service=createWorkspaces({root:path.dirname(kb),kb,local,binaries:{claude:'claude'},environment:()=>({}),legacyProjects:()=>[],legacySessions:()=>[],spawnProcess,autoSync:true,curation:true,curationDelayMs:0,execute:(bin,args,o,cb)=>{calls.push(args.slice(-3).join(' '));cb(null,'{"status":"SERVED","runs":[]}');}});
 const chat=(await route(service,'POST','/chats',{project:'personal',provider:'claude'})).value;
 const sent=(await route(service,'POST','/chats/'+chat.id+'/messages',{text:'hola'})).value;
 assert.notEqual(sent.state,'failed');assert.ok(!sent.error);
 await new Promise(r=>setTimeout(r,200));assert.equal(spawned,1);
 const marks=fs.readdirSync(slots).filter(n=>/^chat-.+\.lock$/.test(n));assert.equal(marks.length,1);
 assert.ok(fs.existsSync(path.join(slots,'place-0.lock')));               // no tocó el lugar de la tarea
 await route(service,'GET','/workspaces');assert.equal(calls.filter(c=>c==='task serve --on-use').length,0);   // chat reciente: espera
 const past=(Date.now()-6*60000)/1000;fs.utimesSync(path.join(slots,marks[0]),past,past);
 const quiet=createWorkspaces({root:path.dirname(kb),kb,local,binaries:{},environment:()=>({}),legacyProjects:()=>[],legacySessions:()=>[],autoSync:true,curation:true,curationDelayMs:0,execute:(bin,args,o,cb)=>{calls.push(args.slice(-3).join(' '));cb(null,'{"status":"SERVED","runs":[]}');}});
 await route(quiet,'GET','/workspaces');assert.equal(calls.filter(c=>c==='task serve --on-use').length,1);     // 5 min sin chat: corre
});

test('BF-0022: engineFailure traduce el error del motor a castellano con qué hacer',()=>{
 assert.match(engineFailure('codex','2026-11-25T10:00:00Z ERROR codex_apps: app interactive_brokers_ibkr is not authorized'),/^IBKR no está autorizado en tu cuenta de ChatGPT: reconectalo en Configuración › Conectores o apagalo\.$/);
 assert.match(engineFailure('claude','MCP server mcp__claude_ai_Gmail__send_message needs authorization'),/^Gmail no está autorizado en tu cuenta de Claude/);
 assert.match(engineFailure('codex','connector unauthorized'),/^Un conector no está autorizado/);
 assert.equal(engineFailure('codex','Not logged in. Please run codex login'),'Tu sesión de Codex venció: reconectala en Configuración › Proveedores de IA.');
 assert.equal(engineFailure('claude','API Error: 401 invalid token'),'Tu sesión de Claude venció: reconectala en Configuración › Proveedores de IA.');
 assert.match(engineFailure('claude','You have hit your usage limit'),/límite de uso de Claude/);
 const generico='El motor se cortó por un error inesperado. Reintentá; si se repite, revisá Configuración › Conectores.';
 const mudo=console.error;const logs=[];console.error=(...a)=>logs.push(a.join(' '));
 try{
  // nunca el texto crudo: ni URL con query, ni token, ni el JSON de un API Error
  for(const crudo of ['ERROR sandbox exploded','x'.repeat(400),'fetch https://api.x.com/v1?key=SECRET123 failed','Authorization: Bearer abc.def.ghi-123 rejected','sk-proj-ABCDEFGHIJKLMNOP1234 invalid','API Error: 500 {"type":"error","error":{"type":"api_error","message":"Internal server error"},"request_id":"req_011"}']){
   const out=engineFailure('codex',crudo);
   assert.equal(out,generico,crudo.slice(0,30));
  }
  // números sueltos no son códigos HTTP
  for(const n of ['panicked at src/lib.rs:401:13','line 429 of 500','pid 401 exited','error at 429']) assert.equal(engineFailure('claude',n),generico,n);
  // con contexto sí
  assert.match(engineFailure('claude','API Error: 429 rate limited'),/límite de uso/);
  assert.match(engineFailure('codex','request failed with status 401'),/sesión de Codex venció/);
  assert.match(engineFailure('codex','HTTP 403 from app connector gmail'),/no está autorizado/);
  assert.match(engineFailure('codex',''),/error inesperado/);
  // el log de consola va redactado
  assert.ok(logs.some(l=>/\[token\]/.test(l)));
  assert.ok(!logs.some(l=>/SECRET123|abc\.def|sk-proj/.test(l)));
 }finally{console.error=mudo;}
});
test('GET /skills/platform lee las skills del catálogo en vivo y la mención de plataforma apunta al SKILL.md del repo (BF-0024)',async t=>{
 const {EventEmitter}=require('events');const {base,kb,local}=setup(t);
 const cfg=path.join(base,'galecore-ai','config');fs.mkdirSync(path.join(cfg,'skills','demo','scripts'),{recursive:true});fs.mkdirSync(path.join(cfg,'skills','fuera'),{recursive:true});
 fs.writeFileSync(path.join(base,'galecore-ai','PRODUCT.md'),'núcleo');
 fs.writeFileSync(path.join(cfg,'catalog.yaml'),'entries:\n  - id: x\n    skill: skills/demo/SKILL.md\n  - id: market_story\n    skill: space:market-story\n');
 fs.writeFileSync(path.join(cfg,'skills','demo','SKILL.md'),'---\nname: demo\nversion: 2.1.0\ndisplay_name: Demo skill\ndescription: >\n  Una skill\n  de prueba.\n---\ncuerpo');
 fs.writeFileSync(path.join(cfg,'skills','demo','history.yaml'),'h');fs.writeFileSync(path.join(cfg,'skills','demo','scripts','calc.py'),'print(1)');
 fs.writeFileSync(path.join(cfg,'skills','fuera','SKILL.md'),'---\nname: fuera\n---');
 const sent=[];const spawnProcess=()=>{const proc=new EventEmitter();proc.stdout=new EventEmitter();proc.stderr=new EventEmitter();proc.stdin={write(v){sent.push(String(v));},end(v){if(v)sent.push(String(v));}};proc.kill=()=>{};setImmediate(()=>proc.emit('close',0));return proc;};
 const service=createWorkspaces({root:base,kb,local,binaries:{claude:'claude'},environment:()=>({CODEX_HOME:path.join(local,'codex')}),instructions:()=>'',legacyProjects:()=>[],legacySessions:()=>[],spawnProcess});
 const r=(await route(service,'GET','/skills/platform')).value;
 assert.equal(r.skills.length,1);                                   // sólo las del catálogo con carpeta en el repo: `space:<clave>` vive en el espacio de su autor (BF-0024)
 const s=r.skills[0];assert.equal(s.key,'demo');assert.equal(s.title,'Demo skill');assert.equal(s.version,'2.1.0');assert.equal(s.description,'Una skill de prueba.');
 assert.deepEqual(Object.keys(s.files).sort(),['SKILL.md','scripts/calc.py']);   // sin history.yaml
 const chat=(await route(service,'POST','/chats',{project:'personal',provider:'claude'})).value;
 await route(service,'POST','/chats/'+chat.id+'/messages',{text:'/demo',mentions:[{kind:'skill',key:'demo',title:'Demo skill',source:'platform'},{kind:'skill',key:'inexistente',title:'Nada',source:'platform'}]});await new Promise(r=>setTimeout(r,100));
 const prompt=sent.join('\n');
 assert.ok(prompt.includes(JSON.stringify('aplicá la skill «Demo skill» (leela en '+path.join(cfg,'skills','demo','SKILL.md')+' y seguila)').slice(1,-1)));   // el stdin va como JSON
 assert.ok(!prompt.includes('Nada')&&!prompt.includes('space show skill/demo'));
 const ctx=(await route(service,'GET','/chats/'+chat.id)).value.messages[0].context;   // «Qué recibió el modelo» (WS-0129): la línea de la skill, tal cual
 assert.match(ctx.preface,/aplicá la skill «Demo skill»/);assert.ok(!/(?:^|\s)\/demo(?:\s|$)/.test(ctx.preface));
});
function boardService(execute){const base=fs.mkdtempSync(path.join(os.tmpdir(),'gc-lab-test-'));const kb=path.join(base,'knowledge'),local=path.join(base,'local');fs.mkdirSync(kb);fs.mkdirSync(local);return {base,service:createWorkspaces({root:base,kb,local,binaries:{codex:null,claude:null},environment:()=>({}),instructions:()=>'',legacyProjects:()=>[],legacySessions:()=>[],execute})};}
test('WS-0107: boards/library y boards/apply llaman al harness sin modelo y devuelven su JSON tal cual',async t=>{
 const seen=[];const {base,service}=boardService((bin,args,opts,cb)=>{seen.push(args.slice(3));cb(null,JSON.stringify(args[4]==='library'?{ok:true,groups:[],templates:[]}:{ok:true,board:'x',version:2,applied:1}));});
 t.after(()=>{assert.ok(path.resolve(base).startsWith(path.resolve(os.tmpdir())+path.sep+'gc-lab-test-'));fs.rmSync(base,{recursive:true,force:true});});
 const lib=await route(service,'GET','/workspaces/personal/boards/library');
 assert.equal(lib.status,200);assert.deepEqual(lib.value,{ok:true,groups:[],templates:[]});assert.deepEqual(seen[0],['board','library']);
 const ops=[{op:'move',id:'a',to:1}];
 const r=await route(service,'POST','/workspaces/personal/boards/mi-tablero/apply',{ops});
 assert.equal(r.status,200);assert.equal(r.value.version,2);assert.deepEqual(seen[1],['board','apply','mi-tablero','--project','personal','--ops',JSON.stringify(ops)]);
 await route(service,'POST','/workspaces/personal/boards/macro-global/apply',{ops,title:' Macro global '});   // plantilla: crea con título
 assert.deepEqual(seen[2],['board','apply','macro-global','--project','personal','--ops',JSON.stringify(ops),'--title','Macro global']);
});
test('WS-0107: boards/apply valida ops y nombre (400), error del harness (400) y salida ilegible (502)',async t=>{
 let out='{"ok":false,"error":"board_not_found"}';const {base,service}=boardService((bin,args,opts,cb)=>cb(null,out));
 t.after(()=>{assert.ok(path.resolve(base).startsWith(path.resolve(os.tmpdir())+path.sep+'gc-lab-test-'));fs.rmSync(base,{recursive:true,force:true});});
 const status=async(url,body)=>{try{return (await route(service,'POST',url,body)).status;}catch(e){return e.status;}};
 assert.equal(await status('/workspaces/personal/boards/x/apply',{ops:[]}),400);
 assert.equal(await status('/workspaces/personal/boards/x/apply',{}),400);
 assert.equal(await status('/workspaces/personal/boards/a%20b/apply',{ops:[{op:'x'}]}),400);
 assert.equal(await status('/workspaces/personal/boards/x/apply',{ops:[{op:'x'}]}),400);   // JSON con ok:false del harness
 out='{"ok":false,"applied":[{"i":0}],"failed":[{"i":1}]}';
 assert.equal(await status('/workspaces/personal/boards/x/apply',{ops:[{op:'x'}]}),200);   // fallas parciales: tal cual
 out='Traceback...';
 assert.equal(await status('/workspaces/personal/boards/x/apply',{ops:[{op:'x'}]}),502);
});
test('referencias del chat: llegan al motor como bloque estructurado, se guardan en el mensaje y no cambian el texto (08/12)',async t=>{
 const {EventEmitter}=require('events');const {base,kb,local}=setup(t);fs.mkdirSync(path.join(base,'galecore-ai'),{recursive:true});fs.writeFileSync(path.join(base,'galecore-ai','PRODUCT.md'),'núcleo');
 const sent=[];const spawnProcess=()=>{const proc=new EventEmitter();proc.stdout=new EventEmitter();proc.stderr=new EventEmitter();proc.stdin={write(v){sent.push(String(v));},end(v){if(v)sent.push(String(v));}};proc.kill=()=>{};setImmediate(()=>proc.emit('close',0));return proc;};
 const service=createWorkspaces({root:base,kb,local,binaries:{claude:'claude',codex:'codex'},environment:()=>({CODEX_HOME:path.join(local,'codex')}),instructions:()=>'',legacyProjects:()=>[],legacySessions:()=>[],spawnProcess});
 const refs=[{id:'posicion:ibkr:SPY',kind:'posición',label:'SPY · IBKR',summary:'9,3 acciones · USD 6.718',tools:['galecore get account.exposure --param underlying=SPY'],at:'08/12 09:40'},{label:'sin id'},{id:'x'.repeat(500),label:'L',summary:'s'.repeat(5000)}];
 for(const provider of ['claude','codex']){
  sent.length=0;const chat=(await route(service,'POST','/chats',{project:'personal',provider})).value;
  await route(service,'POST','/chats/'+chat.id+'/messages',{text:'¿Cómo viene?',refs});await new Promise(r=>setTimeout(r,100));
  const prompt=sent.join('\n');
  assert.match(prompt,/Referencias que eligió el trader/);
  assert.match(prompt,/- SPY · IBKR \(posición\): 9,3 acciones · USD 6\.718 · visto 08\/12 09:40 · para ampliar: galecore get account\.exposure/);
  assert.match(prompt,/no limitan la pregunta/);
  const m=(await route(service,'GET','/chats/'+chat.id)).value.messages[0];
  assert.equal(m.text,'¿Cómo viene?');                                    // lo escrito no cambia
  assert.equal(m.refs.length,2);assert.equal(m.refs[0].label,'SPY · IBKR');assert.ok(m.refs[1].summary.length<=900);   // sin id no entra; lo largo se recorta
  assert.match(m.refsText,/SPY · IBKR/);                                     // el trader puede ver qué recibió el modelo
 }
 sent.length=0;const plain=(await route(service,'POST','/chats',{project:'personal',provider:'codex'})).value;
 await route(service,'POST','/chats/'+plain.id+'/messages',{text:'hola'});await new Promise(r=>setTimeout(r,100));
 assert.ok(!sent.join('\n').includes('Referencias que eligió'));assert.equal((await route(service,'GET','/chats/'+plain.id)).value.messages[0].refs,undefined);
});
