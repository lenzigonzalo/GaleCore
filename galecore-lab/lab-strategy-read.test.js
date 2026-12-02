const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs');const path=require('path');const os=require('os');
const {createWorkspaces}=require('./lab-workspaces');
function setup(t,execute){
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'gc-design-'));
  t.after(()=>{assert.ok(path.resolve(base).startsWith(path.resolve(os.tmpdir())+path.sep+'gc-design-'));fs.rmSync(base,{recursive:true,force:true});});
  const kb=path.join(base,'knowledge'),local=path.join(base,'local');fs.mkdirSync(kb);fs.mkdirSync(local);
  const service=createWorkspaces({root:base,kb,local,binaries:{},environment:()=>({}),instructions:()=>'',legacyProjects:()=>[],legacySessions:()=>[],execute});
  const get=async url=>{let value;await service.route({method:'GET'},{},new URL(url,'http://localhost'),(res,status,v)=>{value=v;},async()=>({}));return value;};
  const create=async label=>{let value;await service.route({method:'POST'},{},new URL('/workspaces','http://localhost'),(res,status,v)=>{value=v;},async()=>({label,type:'strategy'}));return value;};
  return {kb,get,create};
}
test('design reuses verified result, coalesces reads and invalidates by file bytes',async t=>{
  let calls=0,complete;
  const {kb,get,create}=setup(t,(bin,args,opts,cb)=>{calls++;assert.equal(bin,'python');assert.equal(args[4],'design');complete=cb;});
  const p=await create('SPY design');
  const file=path.join(kb,'strategies',p.id,'1.0.0.proposal.json');fs.writeFileSync(file,'first');
  const first=get('/workspaces/'+p.id+'/strategy?view=design'),second=get('/workspaces/'+p.id+'/strategy?view=design');
  assert.equal(calls,1);complete(null,JSON.stringify({current:{ref:'first'},integrity_failed:[]}));
  assert.deepEqual(await first,await second);
  assert.equal((await get('/workspaces/'+p.id+'/strategy?view=design')).current.ref,'first');assert.equal(calls,1);
  const stat=fs.statSync(file);fs.writeFileSync(file,'other');fs.utimesSync(file,stat.atime,stat.mtime);
  const changed=get('/workspaces/'+p.id+'/strategy?view=design');assert.equal(calls,2);
  complete(Object.assign(new Error('integrity'),{code:3}),JSON.stringify({current:null,integrity_failed:['tampered']}));
  assert.deepEqual((await changed).integrity_failed,['tampered']);
  const approval=path.join(kb,'strategies',p.id,'1.0.0.approval.json');fs.writeFileSync(approval,'new approval');
  const fresh=get('/workspaces/'+p.id+'/strategy?view=design');assert.equal(calls,3);complete(null,JSON.stringify({current:{ref:'new approval'},integrity_failed:[]}));await fresh;
});
test('read failures retry; editing while reading never caches the previous design',async t=>{
  let complete,calls=0;
  const {kb,get,create}=setup(t,(bin,args,opts,cb)=>{calls++;complete=cb;});const p=await create('IWM design');
  const url='/workspaces/'+p.id+'/strategy?view=design';
  const failed=get(url);complete(new Error('failure'),'bad json');await assert.rejects(failed,/harness/);
  const changed=get(url);const file=path.join(kb,'strategies',p.id,'1.0.0.proposal.json');fs.writeFileSync(file,'saved while reading');
  complete(null,JSON.stringify({current:{ref:'old'},integrity_failed:[]}));await assert.rejects(changed,/cambió/);
  const retry=get(url);assert.equal(calls,3);complete(null,JSON.stringify({current:{ref:'new'},integrity_failed:[]}));assert.equal((await retry).current.ref,'new');
  fs.unlinkSync(file);const deleted=get(url);assert.equal(calls,4);complete(null,JSON.stringify({current:null,integrity_failed:[]}));assert.equal((await deleted).current,null);
});
test('different projects do not share cached results; SHADOW uses original project reader',async t=>{
  const argsSeen=[];const {get,create}=setup(t,(bin,args,opts,cb)=>{argsSeen.push(args);cb(null,JSON.stringify({current:{ref:args[5]},integrity_failed:[]}));});
  const a=await create('SPY design'),b=await create('IWM design');
  assert.notEqual((await get('/workspaces/'+a.id+'/strategy?view=design')).current.ref,(await get('/workspaces/'+b.id+'/strategy?view=design')).current.ref);
  await get('/workspaces/'+a.id+'/strategy');assert.equal(argsSeen[2][4],'show');
});
test('WS-0071 AC-3: /strategy lee la estrategia pedida del proyecto y rechaza una ajena; /informes lista memory y files, lo nuevo primero',async t=>{
  const seen=[];
  const {kb,get}=setup(t,(bin,args,opts,cb)=>{seen.push(args.at(-1));cb(null,JSON.stringify({current:{ref:args.at(-1)},integrity_failed:[]}));});
  const base=path.join(kb,'workspaces','argentina');fs.mkdirSync(path.join(base,'memory'),{recursive:true});fs.mkdirSync(path.join(base,'files'));
  fs.writeFileSync(path.join(base,'workspace.json'),JSON.stringify({id:'argentina',label:'Argentina',strategies:['bonos_ar','evento_ar']}));
  fs.writeFileSync(path.join(base,'memory','vieja.md'),'a');fs.utimesSync(path.join(base,'memory','vieja.md'),new Date(2026,0,1),new Date(2026,0,1));
  fs.writeFileSync(path.join(base,'files','nueva.md'),'b');fs.writeFileSync(path.join(base,'memory','README.md'),'indice');
  assert.equal((await get('/workspaces/argentina/strategy?name=evento_ar')).current.ref,'strategy:evento_ar');
  assert.equal((await get('/workspaces/argentina/strategy')).current.ref,'strategy:bonos_ar');
  await assert.rejects(()=>get('/workspaces/argentina/strategy?name=otra'),/no es de este proyecto/);
  fs.mkdirSync(path.join(kb,'research'));fs.writeFileSync(path.join(kb,'research','2026-11-01-contexto.md'),'---\nproject: argentina\n---\ntexto');
  fs.writeFileSync(path.join(kb,'research','2026-11-01-ajena.md'),'---\nproject: brasil\n---\ntexto');
  assert.deepEqual((await get('/workspaces/argentina/informes')).informes.map(i=>i.path).sort(),['files/nueva.md','investigaciones/2026-11-01-contexto.md','memory/vieja.md']);
  assert.equal((await get('/workspaces/argentina/informes')).informes.at(-1).path,'memory/vieja.md');
});
test('WS-0107: /overview devuelve la portada del harness más las conversaciones del proyecto, sin caché',async t=>{
  let calls=0;const seen=[];
  const {kb,get,create}=setup(t,(bin,args,opts,cb)=>{calls++;seen.push(args.slice(-3));cb(null,JSON.stringify({project:args.at(-1),agents:[{id:'piso',runs:[]}],alerts:[],strategies:[],files:[],boards:[]}));});
  const p=await create('NVDA estudio');
  const first=await get('/workspaces/'+p.id+'/overview');
  assert.deepEqual(seen[0],['project','overview',p.id]);assert.equal(first.agents[0].id,'piso');assert.deepEqual(first.chats,[]);
  await get('/workspaces/'+p.id+'/overview');assert.equal(calls,2);
  await assert.rejects(()=>get('/workspaces/nada/overview'),/desconocido/);
});
test('WS-0107: /overview de un proyecto sin workspace.json en el harness (estrategia) da portada vacía con chats, no 502',async t=>{
  const {get,create}=setup(t,(bin,args,opts,cb)=>cb(Object.assign(new Error('exit 1'),{code:1}),JSON.stringify({status:'REJECTED',error:"no project '"+args.at(-1)+"' (needs workspaces/"+args.at(-1)+"/workspace.json)"})));
  const p=await create('SPY GEX');
  const o=await get('/workspaces/'+p.id+'/overview');
  assert.equal(o.project,p.id);assert.deepEqual(o.agents,[]);assert.deepEqual(o.chats,[]);
});
