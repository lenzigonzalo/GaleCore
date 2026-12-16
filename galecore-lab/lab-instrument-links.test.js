// WS-0144 H1: vínculos de un instrumento desde el Lab (GET /instruments/<S>/links). El Lab de B tiene su proyecto y,
// si A se lo comparte, la copia recibida; GaleCore (el catálogo `project shared`) dice si A todavía la comparte.
const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('fs');const path=require('path');const os=require('os');
const {createWorkspaces}=require('./lab-workspaces');

const overviews={
  rotacion:{project:'rotacion',label:'Rotación de cartera',alerts:[],files:[],boards:[],
    strategies:[{id:'rotacion_growth',name:'Rotación Growth',stage:'rules',mode:null,symbol:' spy '},{id:'qqq_base',name:'QQQ base',stage:'idea',mode:null,symbol:'QQQ'}],
    agents:[{id:'vigila_rotacion',name:'Revisa la rotación',serves:null,schedule:'diario',runs_on:'pc',status:'active',runs:[{at:'2026-12-16T14:00:00Z',health:'ok',summary:''}]}]},
  cobertura:{project:'cobertura',label:'Cobertura',alerts:[],files:[],boards:[],agents:[],
    strategies:[{id:'proteccion',name:'Protección',stage:'rules',mode:'shadow',symbol:'SPY'},{id:'copia',name:'copia',stage:null,symbol:null,shared_without_design:true}]},
  semis:{project:'semis',label:'Semiconductores',alerts:[],files:[],boards:[],agents:[{id:'nvda_spy',name:'Mira SPY y NVDA',runs:[]}],
    strategies:[{id:'nvda',name:'NVDA momentum',stage:'idea',mode:null,symbol:'NVDA'}]},
};

function setup(t,{catalog=()=>({user:'beto',projects:[]}),failOverview=new Set(),delayMs=0,catalogTimeoutMs}={}){
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'gc-lab-test-'));
  t.after(()=>{assert.ok(path.resolve(base).startsWith(path.resolve(os.tmpdir())+path.sep+'gc-lab-test-'));fs.rmSync(base,{recursive:true,force:true});});
  const kb=path.join(base,'knowledge'),local=path.join(base,'local');fs.mkdirSync(kb);fs.mkdirSync(local);
  const calls=[];let running=0,maxRunning=0;
  const execute=(bin,args,opts,cb)=>{
    const cmd=args.slice(3);calls.push(cmd.join(' '));
    if(cmd[0]==='project'&&cmd[1]==='overview'){
      if(failOverview.has(cmd[2]))return cb(Object.assign(new Error('exit 1'),{code:1}),'no json');
      const o=overviews[cmd[2]]||{project:cmd[2],label:cmd[2],agents:[],alerts:[],strategies:[],files:[],boards:[]};
      if(!delayMs)return cb(null,JSON.stringify(o));
      running++;maxRunning=Math.max(maxRunning,running);
      return setTimeout(()=>{running--;cb(null,JSON.stringify(o));},delayMs);
    }
    if(cmd[0]==='project'&&cmd[1]==='shared'){const out=catalog();if(out==='never')return;return out instanceof Error?cb(out,JSON.stringify({error:out.message})):cb(null,JSON.stringify(out));}
    cb(new Error('inesperado '+cmd.join(' ')),'{}');
  };
  const service=createWorkspaces({root:base,kb,local,binaries:{codex:null,claude:null},environment:()=>({}),instructions:()=>'',legacyProjects:()=>[],legacySessions:()=>[],execute,...(catalogTimeoutMs?{catalogTimeoutMs}:{})});
  const project=(id,label,sync)=>{const dir=path.join(kb,'workspaces',id);fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'workspace.json'),JSON.stringify({id,label,strategies:[]}));
    if(sync)fs.writeFileSync(path.join(dir,'.sync.json'),JSON.stringify({sharedProjectId:'sp-'+id,projectName:label,subscribed:true,files:{},context:{user:'beto',api:'http://localhost:7001'},...sync}));};
  const get=async url=>{let answer;await service.route({method:'GET'},{},new URL(url,'http://localhost'),(res,status,value)=>{answer={status,value};},async()=>({}));return answer;};
  return {kb,calls,project,get,maxRunning:()=>maxRunning};
}

test('reúne los proyectos cuyas estrategias publican el símbolo, una vez cada uno, con sus estrategias y agentes',async t=>{
  const {project,get,calls}=setup(t);
  project('rotacion','Rotación de cartera');project('cobertura','Cobertura');project('semis','Semiconductores');
  const r=await get('/instruments/spy/links');
  assert.equal(r.status,200);assert.equal(r.value.symbol,'SPY');
  assert.deepEqual(r.value.projects.map(p=>p.id),['cobertura','rotacion']);
  const rot=r.value.projects.find(p=>p.id==='rotacion');
  assert.deepEqual(rot.strategies.map(s=>s.name),['Rotación Growth']);
  assert.deepEqual(rot.agents.map(a=>a.id),['vigila_rotacion']);
  assert.equal(rot.mine,true);assert.equal(rot.shared,false);
  // Todas las estrategias del proyecto, para que el monitor no presente un agente de QQQ como vínculo de SPY.
  assert.deepEqual(rot.strategyIds,['rotacion_growth','qqq_base']);
  // Copia sin diseño no publica; un agente que menciona SPY en otro proyecto no aparece.
  assert.deepEqual(r.value.projects.find(p=>p.id==='cobertura').strategies.map(s=>s.id),['proteccion']);
  assert.equal(r.value.projects.some(p=>p.agents.some(a=>a.id==='nvda_spy')),false);
  assert.deepEqual(r.value.partial,[]);
  // Costo: una portada por proyecto visible (personal incluido), sin catálogo si no hay copias recibidas.
  assert.deepEqual(r.value.reads,{projects:4,overviews:4,catalog:0,concurrency:4});
  assert.equal(calls.filter(c=>c.startsWith('project overview')).length,4);
  assert.equal(calls.some(c=>c==='project shared'),false);
});

test('símbolo sin vínculos: respuesta vacía explícita, no error; símbolo inválido: 400',async t=>{
  const {project,get}=setup(t);project('semis','Semiconductores');
  const r=await get('/instruments/AAPL/links');
  assert.equal(r.status,200);assert.deepEqual(r.value.projects,[]);assert.deepEqual(r.value.partial,[]);
  for(const bad of ['%20','SPY%3BDROP','ABCDEFGHIJKLM','%E0%A4%A'])await assert.rejects(()=>get('/instruments/'+bad+'/links'),e=>e.status===400);
});

test('B ve el proyecto de A sólo mientras A se lo comparte; al revocar, deja de verlo en la próxima lectura',async t=>{
  let shared=false;
  const {project,get,calls}=setup(t,{catalog:()=>({user:'beto',projects:shared
    ?[{id:'sp-rotacion',name:'Rotación de cartera',owner:'ana',local:'rotacion',subscribed:true,member:true}]
    :[{id:'sp-rotacion',name:'Rotación de cartera',owner:'',local:'rotacion',subscribed:false,removed:true,members:[]}]})});
  project('cobertura','Cobertura');
  // La copia que recibió B (owner ana, sesión beto). Sin compartir vigente no aparece aunque la carpeta siga en disco.
  project('rotacion','Rotación de cartera',{owner:'ana'});
  let r=await get('/instruments/SPY/links');
  assert.deepEqual(r.value.projects.map(p=>p.id),['cobertura']);assert.equal(r.value.reads.catalog,1);
  shared=true;
  r=await get('/instruments/SPY/links');
  assert.deepEqual(r.value.projects.map(p=>p.id),['cobertura','rotacion']);
  const rot=r.value.projects.find(p=>p.id==='rotacion');assert.equal(rot.shared,true);assert.equal(rot.mine,false);
  shared=false;
  r=await get('/instruments/SPY/links');
  assert.deepEqual(r.value.projects.map(p=>p.id),['cobertura']);
  // El catálogo se consulta en cada lectura: nada queda guardado entre aperturas.
  assert.equal(calls.filter(c=>c==='project shared').length,3);
});

test('sin compartir, el índice de B no incluye proyectos de A: lo de A no está en el Lab de B',async t=>{
  const {project,get}=setup(t);project('cobertura','Cobertura');
  const r=await get('/instruments/SPY/links');
  assert.deepEqual(r.value.projects.map(p=>p.id),['cobertura']);assert.equal(r.value.projects.some(p=>p.id==='rotacion'),false);
});

test('si GaleCore no confirma los compartidos, las copias recibidas no se muestran y la cobertura queda parcial',async t=>{
  const {project,get}=setup(t,{catalog:()=>new Error('GaleCore did not answer')});
  project('cobertura','Cobertura');project('rotacion','Rotación de cartera',{owner:'ana'});
  const r=await get('/instruments/SPY/links');
  assert.deepEqual(r.value.projects.map(p=>p.id),['cobertura']);
  assert.deepEqual(r.value.partial.map(x=>x.source),['shared']);
});

test('una portada que no se puede leer se informa como cobertura parcial con su proyecto, sin tapar las demás',async t=>{
  const {project,get}=setup(t,{failOverview:new Set(['cobertura'])});
  project('rotacion','Rotación de cartera');project('cobertura','Cobertura');
  const r=await get('/instruments/SPY/links');
  assert.deepEqual(r.value.projects.map(p=>p.id),['rotacion']);
  assert.deepEqual(r.value.partial.map(x=>[x.source,x.project]),[['harness','cobertura']]);
});

test('el dueño ve su proyecto compartido como propio sin consultar dos veces',async t=>{
  const {project,get}=setup(t,{catalog:()=>({user:'ana',projects:[]})});
  project('rotacion','Rotación de cartera',{owner:'beto'});   // compartido por esta misma sesión (beto)
  const r=await get('/instruments/SPY/links');
  assert.deepEqual(r.value.projects.map(p=>[p.id,p.mine,p.shared]),[['rotacion',true,true]]);
  assert.equal(r.value.reads.catalog,0);
});

test('ajuste: una copia recibida que no publica el símbolo no dispara el catálogo ni aparece',async t=>{
  const {project,get,calls}=setup(t,{catalog:()=>{throw new Error('no se debía consultar');}});
  project('cobertura','Cobertura');project('semis','Semiconductores',{owner:'ana'});   // recibida, publica NVDA
  const r=await get('/instruments/SPY/links');
  assert.deepEqual(r.value.projects.map(p=>p.id),['cobertura']);assert.equal(r.value.reads.catalog,0);
  assert.equal(calls.includes('project shared'),false);assert.deepEqual(r.value.partial,[]);
});

test('ajuste: si el catálogo tarda más que el tope, la copia recibida no se muestra y la cobertura queda parcial',async t=>{
  const {project,get}=setup(t,{catalog:()=>'never',catalogTimeoutMs:50});
  project('cobertura','Cobertura');project('rotacion','Rotación de cartera',{owner:'ana'});
  const r=await get('/instruments/SPY/links');
  assert.deepEqual(r.value.projects.map(p=>p.id),['cobertura']);
  assert.deepEqual(r.value.partial.map(x=>x.source),['shared']);
});

test('ajuste: con 10 proyectos lee una portada por proyecto y nunca más de 4 a la vez',async t=>{
  const s=setup(t,{delayMs:20});
  for(let i=0;i<10;i++)s.project('p'+i,'Proyecto '+i);
  const r=await s.get('/instruments/SPY/links');
  assert.equal(r.value.reads.overviews,11);   // 10 + personal
  assert.equal(s.calls.filter(c=>c.startsWith('project overview')).length,11);
  assert.ok(s.maxRunning()<=4&&s.maxRunning()>1,'concurrencia '+s.maxRunning());
});
