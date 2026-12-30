jest.mock('../api/client', () => ({ __esModule: true, default: { get: jest.fn().mockResolvedValue({ data: { items: [] } }) } }));
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Lab } from './Lab';
import { seedChat } from '../components/lab/labSeed.testutil';
jest.mock('../api/space', () => ({ fetchSpace: () => Promise.resolve({ items: [], shared: [] }), saveSpaceItem: () => Promise.resolve() }));
import { labRequest } from '../api/lab';
import { useChatRefs } from '../components/lab/chatRefs';
jest.mock('../api/lab',()=>({labRequest:jest.fn(),fetchPlatformSkills:()=>Promise.resolve([])}));
jest.mock('./LabShadow',()=>({LabShadow:({strategy,mode}:{strategy?:string|null;mode?:string})=> <div data-strategy={strategy} data-mode={mode}>Seguimiento del proyecto</div>}));
beforeEach(() => { global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver; });
const projects=[{id:'personal',label:'Personal',relative:'workspaces/personal'},{id:'spy',label:'Estrategia SPY',relative:'strategies/spy',strategies: ['spy_spec']}];
// Clic en el nombre sólo despliega; el proyecto se abre en la barra desde su menú (owner 04/12).
const openInBar=(name:string)=>{fireEvent.click(screen.getByRole('button',{name:'Opciones de '+name}));fireEvent.click(screen.getByRole('button',{name:'Abrir en la barra'}));};
const newChat=async()=>fireEvent.click(await screen.findByText('Nuevo chat',{selector:'.wt-act'}));
beforeEach(()=>{sessionStorage.clear();localStorage.clear();jest.clearAllMocks();Element.prototype.scrollIntoView=jest.fn();(labRequest as jest.Mock).mockImplementation(async(path:string,body?:any)=>{if(path==='/workspaces')return {projects,chats:[],providers:[{id:'codex',label:'Codex',installed:true}]};if(path.endsWith('/overview'))return {project:'x',agents:[],boards:[],files:[],chats:[],strategies:path.includes('/spy/')?[{id:'spy_spec',name:'spy_spec',stage:'idea',mode:null,updated:'2026-10-30T10:00:00Z'}]:[]};if(path.endsWith('/files'))return {tree:[{name:'memory',path:'memory',kind:'folder',children:[{name:'nota.md',path:'memory/nota.md',kind:'file'}]}]};if(path.includes('/files?'))return {text:'Memoria del proyecto seleccionado'};if(path==='/chats')return {id:'chat-1',project:body.project,provider:body.provider,title:'Nueva',state:'idle',messages:[]};if(path.endsWith('/messages'))return {id:'chat-1',project:'spy',provider:'codex',state:'running',messages:[{id:'m',role:'user',text:body.text}]};return {id:'chat-1',project:'spy',provider:'codex',state:'idle',messages:[]};});});
test('Archivos es una vista del proyecto seleccionado, al lado del chat; sin vistas duplicadas de Estrategias',async()=>{render(<Lab onMonitor={()=>{}}/>);await screen.findByRole('button',{name:'Personal'});expect(screen.queryByRole('navigation',{name:'Archivos del proyecto'})).not.toBeInTheDocument();openInBar('Estrategia SPY');fireEvent.click(within(await screen.findByRole('group',{name:'Proyecto Estrategia SPY'})).getByRole('button',{name:'Agregar a Estrategia SPY'}));fireEvent.click(await screen.findByRole('option',{name:/Archivos del proyecto/}));fireEvent.click(await screen.findByRole('button',{name:'memory'}));fireEvent.click(await screen.findByRole('button',{name:'nota.md'}));expect(await screen.findByText('Memoria del proyecto seleccionado')).toBeInTheDocument();fireEvent.click(screen.getByRole('button',{name:'Editar'}));expect(screen.getByDisplayValue('Memoria del proyecto seleccionado')).toBeInTheDocument();expect(labRequest).toHaveBeenCalledWith('/workspaces/spy/files?path=memory%2Fnota.md');expect(screen.queryByRole('button',{name:'Shell'})).not.toBeInTheDocument();fireEvent.click(screen.getByRole('button',{name:'Agregar a Estrategia SPY'}));fireEvent.click(await screen.findByRole('option',{name:/Chat nuevo/}));expect(await screen.findByRole('textbox',{name:'Mensaje al proyecto'})).toBeInTheDocument();expect(screen.queryByRole('button',{name:'Shadow'})).not.toBeInTheDocument();});
test('borradores separados por proyecto y envío usa el chat real con el proyecto exacto',async()=>{render(<Lab onMonitor={()=>{}}/>);await screen.findByRole('button',{name:'Personal'});await newChat();fireEvent.change(await screen.findByRole('textbox',{name:'Mensaje al proyecto'}),{target:{value:'Pedido personal'}});openInBar('Estrategia SPY');await newChat();expect(await screen.findByRole('textbox',{name:'Mensaje al proyecto'})).toHaveValue('');fireEvent.change(screen.getByRole('textbox',{name:'Mensaje al proyecto'}),{target:{value:'Trabajemos una estrategia en SPY'}});openInBar('Personal');expect(screen.getByRole('textbox',{name:'Mensaje al proyecto'})).toHaveValue('Pedido personal');openInBar('Estrategia SPY');fireEvent.click(screen.getByRole('button',{name:'Enviar mensaje'}));await waitFor(()=>expect(labRequest).toHaveBeenCalledWith('/chats',{project:'spy',provider:'codex'}));expect(labRequest).toHaveBeenCalledWith('/chats/chat-1/messages',{text:'Trabajemos una estrategia en SPY',mode:'workspace-write',attachments:[]});});
test('falla de conexión visible, sin historial ni respuestas inventadas',async()=>{seedChat('personal','c1');(labRequest as jest.Mock).mockRejectedValue(new Error('offline'));render(<Lab onMonitor={()=>{}}/>);expect((await screen.findAllByRole('alert'))[0]).toHaveTextContent('No se pudo conectar');expect(screen.getAllByRole('button',{name:'Reintentar conexión'}).length).toBeGreaterThan(0);expect(screen.getByRole('button',{name:/^Portada de /})).toBeInTheDocument();expect(screen.getByRole('button',{name:'Enviar mensaje'})).toBeDisabled();});

test('proyecto recibido desde Estrategias comparte la lateral y abre su seguimiento desde el panel Proyecto',async()=>{
 const host=document.createElement('div');host.id='workspace-projects';document.body.appendChild(host);
 localStorage.setItem('galecore:lab:mapa','1');
 const follow=jest.fn();const {unmount}=render(<Lab embedded projectRequest={{id:'spy',sequence:1}} onFollowStrategy={follow} onMonitor={()=>{}}/>);
 await screen.findByRole('button',{name:/Resultados de/});localStorage.removeItem('galecore:lab:mapa');
 expect(host.querySelector('.lab-chat-sidebar')).toBeInTheDocument();
 expect(document.querySelectorAll('.lab-chat-sidebar')).toHaveLength(1);
 expect(screen.queryByRole('button',{name:'Configuración'})).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:/Resultados de/}));expect(follow).toHaveBeenCalledWith('spy_spec');
 unmount();host.remove();
});

test('mientras responde muestra los pasos ya hechos y el actual (owner 18/10)',async()=>{
 seedChat('spy','chat-1');
 (labRequest as jest.Mock).mockImplementation(async(path:string)=>{if(path==='/workspaces')return {projects,chats:[{id:'chat-1',project:'spy',provider:'codex',title:'Vieja',state:'running'}],providers:[{id:'codex',label:'Codex',installed:true}]};if(path.endsWith('/mapa'))return {mapa:null};return {id:'chat-1',project:'spy',provider:'codex',state:'running',activity:'Trayendo la cadena de SPY',steps:[{label:'Primero miro tu perfil.',kind:'note',at:''},{label:'Leyendo tu perfil',detail:'galecore-ai profile show',at:''},{label:'Trayendo la cadena de SPY',detail:'galecore-ai galecore get market.option_chains --symbol SPY',at:''}],messages:[{id:'m',role:'user',text:'hola'}]};});
 render(<Lab onMonitor={()=>{}}/>);
 expect(await screen.findByText('Leyendo tu perfil')).toBeInTheDocument();
 expect(screen.getByText('Primero miro tu perfil.')).toBeInTheDocument();                       // la narración, como Claude Code
 expect(screen.getByText('galecore-ai profile show')).toBeInTheDocument();                      // con qué
 expect(screen.getByText('Trayendo la cadena de SPY…')).toBeInTheDocument();                    // el actual, sin repetirse
 expect(screen.queryByText('Trayendo la cadena de SPY')).not.toBeInTheDocument();
});

test('BF-0022: el pedido de una herramienta de conector muestra «Gmail › Send message» y ofrece Permitir una vez · Permitir siempre · Rechazar',async()=>{
 seedChat('spy','chat-1');
 (labRequest as jest.Mock).mockImplementation(async(path:string,body?:any)=>{if(path==='/workspaces')return {projects,chats:[{id:'chat-1',project:'spy',provider:'claude',title:'Vieja',state:'running'}],providers:[{id:'claude',label:'Claude',installed:true}]};if(path.endsWith('/mapa'))return {mapa:null};if(path.endsWith('/permission'))return {decision:body.decision};return {id:'chat-1',project:'spy',provider:'claude',state:'running',activity:'Esperando tu permiso',permission:{id:'p1',tool:'mcp__claude_ai_Gmail__send_message',label:'Gmail › Send message',always:true,connector:'Gmail',toolLabel:'Send message'},messages:[{id:'m',role:'user',text:'mandá un mail'}]};});
 render(<Lab onMonitor={()=>{}}/>);
 const box=await screen.findByRole('alertdialog',{name:'Pedido de permiso'});
 expect(box).toHaveTextContent('Gmail › Send message');
 expect(screen.getAllByRole('button').map(b=>b.textContent).filter(t=>/Permitir|Rechazar/.test(t||''))).toEqual(['Permitir una vez','Permitir siempre','Rechazar']);
 fireEvent.click(screen.getByRole('button',{name:'Permitir siempre'}));
 await waitFor(()=>expect(labRequest).toHaveBeenCalledWith('/chats/chat-1/permission',{id:'p1',decision:'always'}));
});
test('nuevo proyecto pide sólo el nombre; la estrategia llega después, por intención (owner 19/10)',async()=>{
 const base=(labRequest as jest.Mock).getMockImplementation()!;
 (labRequest as jest.Mock).mockImplementation(async(path:string,body?:any)=>path==='/workspaces'&&body?{id:'idea_qqq',label:'Idea QQQ',relative:'workspaces/idea_qqq',strategies: []}:base(path,body));
 render(<Lab onMonitor={()=>{}}/>);await screen.findByRole('button',{name:'Personal'});
 fireEvent.click(screen.getByRole('button',{name:'Crear proyecto'}));
 const dialog=await screen.findByRole('dialog');
 expect(dialog.querySelector('select')).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Crear nuevo'}));
 fireEvent.change(screen.getByRole('textbox',{name:'Nombre'}),{target:{value:'Idea QQQ'}});
 fireEvent.submit(dialog.querySelector('form')!);
 await waitFor(()=>expect(labRequest).toHaveBeenCalledWith('/workspaces',{label:'Idea QQQ'}));
});
test('cada proyecto abre en su Portada, sin tipos (WS-0071, WS-0107)',async()=>{
 render(<Lab onMonitor={()=>{}}/>);await screen.findByRole('button',{name:'Personal'});
 expect(await screen.findByRole('button',{name:'Portada de Personal',pressed:true})).toBeInTheDocument();   // la Portada es la casita del grupo, no una pestaña
 expect(await screen.findByRole('heading',{name:'Personal'})).toBeInTheDocument();
 openInBar('Estrategia SPY');
 expect(await screen.findByRole('heading',{name:'Estrategia SPY'})).toBeInTheDocument();
});
test('el panel Proyecto es la portada: lista estrategias y archivos del overview, y cada clic abre lo suyo (WS-0107)',async()=>{
 const base=(labRequest as jest.Mock).getMockImplementation()!;
 const argentina={id:'argentina',label:'Argentina',relative:'workspaces/argentina',strategies:['bonos_ar','evento_ar']};
 (labRequest as jest.Mock).mockImplementation(async(path:string,body?:any)=>{
  if(path==='/workspaces')return {...(await base(path,body)),projects:[argentina]};
  if(path.endsWith('/overview'))return {project:'argentina',agents:[],boards:[],chats:[],
   strategies:[{id:'evento_ar',name:'evento_ar',stage:'rules',mode:null,updated:'2026-10-30T10:00:00Z'}],
   files:[{path:'memory/contexto.md',name:'contexto.md',modified:'2026-11-01T10:00:00Z'}]};
  return base(path,body);});
 localStorage.setItem('galecore:lab:mapa','1');
 render(<Lab onMonitor={()=>{}}/>);
 fireEvent.click(await screen.findByRole('button',{name:'Argentina'}));
 expect(await screen.findByText('Reglas')).toBeInTheDocument();
 expect(screen.getByRole('button',{name:'Informe contexto'})).toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:/Diseño de Evento/}));
 const view=(await screen.findByText('Seguimiento del proyecto')) as HTMLElement;
 expect(view.dataset.strategy).toBe('evento_ar');expect(view.dataset.mode).toBe('design');   // la clickeada, no la primera
 localStorage.removeItem('galecore:lab:mapa');
});
test('un proyecto sin nada muestra los grupos vacíos de la portada',async()=>{
 const base=(labRequest as jest.Mock).getMockImplementation()!;
 const idea={id:'idea',label:'Idea QQQ',relative:'workspaces/idea',strategies:[]};
 (labRequest as jest.Mock).mockImplementation(async(path:string,body?:any)=>path==='/workspaces'?{...(await base(path,body)),projects:[idea]}:base(path,body));
 localStorage.setItem('galecore:lab:mapa','1');
 render(<Lab onMonitor={()=>{}}/>);
 fireEvent.click(await screen.findByRole('button',{name:'Idea QQQ'}));
 expect((await screen.findAllByText(/Ningun[ao] todavía/)).length).toBeGreaterThanOrEqual(5);
 localStorage.removeItem('galecore:lab:mapa');
});

test('el selector de permisos del chat ofrece los modos del motor y arranca en la preferencia',async()=>{
  localStorage.setItem('galecore:lab:chat-prefs',JSON.stringify({modes:{claude:'plan',codex:'read-only'}}));
  render(<Lab onMonitor={()=>{}}/>);await screen.findByRole('button',{name:'Personal'});await newChat();
  const select=await screen.findByRole('combobox',{name:'Permisos'});
  expect(select).toHaveValue('read-only');
  expect(Array.from(select.querySelectorAll('option')).map(o=>o.textContent)).toEqual(['Sólo lectura','Preguntar','Auto']);
  fireEvent.change(select,{target:{value:'auto'}});expect(select).toHaveValue('auto');
  localStorage.clear();
});

test('oculto (sin active ni embedded) carga una vez y no consulta /workspaces cada 4 s (WS-0106)',async()=>{
 jest.useFakeTimers();
 try{
  const tick=async(ms:number)=>{await act(async()=>{jest.advanceTimersByTime(ms);});};
  const {rerender}=render(<Lab onMonitor={()=>{}}/>);
  await tick(0);
  const calls=()=>(labRequest as jest.Mock).mock.calls.filter(c=>c[0]==='/workspaces').length;
  expect(calls()).toBe(1);
  await tick(12000);
  expect(calls()).toBe(1);
  rerender(<Lab active onMonitor={()=>{}}/>);
  await tick(0);
  expect(calls()).toBe(2);
  await tick(4000);
  expect(calls()).toBe(3);
 }finally{jest.useRealTimers();}
});


test('contexto del chat: el «+» suma lo que muestran las vistas, viaja estructurado (no como texto), se quita, y otra vista no lo cambia solo',async()=>{
 useChatRefs.getState().reset();
 const ref={id:'posicion:ibkr:SPY',kind:'posición',label:'SPY · IBKR',summary:'cantidad 10 · valor USD 8.000,00',tools:['galecore get account.exposure --param underlying=SPY']};
 useChatRefs.getState().offer('inicio',[ref]);
 render(<Lab onMonitor={()=>{}}/>);await screen.findByRole('button',{name:'Personal'});openInBar('Estrategia SPY');await newChat();
 fireEvent.click(await screen.findByRole('button',{name:/Contexto/}));
 fireEvent.click(screen.getByRole('menuitem',{name:/SPY · IBKR/}));
 const box=screen.getByLabelText('Contexto de la conversación');expect(within(box).getByText('SPY · IBKR')).toBeInTheDocument();
 act(()=>{useChatRefs.getState().offer('inicio',[{...ref,id:'posicion:iol:SPY',label:'SPY · IOL'}]);});   // cambia lo que se ve en otra vista
 expect(within(box).queryByText('SPY · IOL')).not.toBeInTheDocument();expect(within(box).getByText('SPY · IBKR')).toBeInTheDocument();
 fireEvent.change(screen.getByRole('textbox',{name:'Mensaje al proyecto'}),{target:{value:'¿La reduzco?'}});
 fireEvent.click(screen.getByRole('button',{name:'Enviar mensaje'}));
 await waitFor(()=>expect(labRequest).toHaveBeenCalledWith('/chats/chat-1/messages',{text:'¿La reduzco?',refs:[ref],mode:'workspace-write',attachments:[]}));
 expect(useChatRefs.getState().attached['spy/chat-1'].map(r=>r.id)).toEqual(['posicion:ibkr:SPY']);   // sigue con la conversación
});

test('WS-0144: desde Vínculos de Mercado abre la estrategia o la ficha del agente dentro del proyecto',async()=>{
 (labRequest as jest.Mock).mockImplementation(async(path:string)=>{if(path==='/workspaces')return {projects,chats:[],providers:[{id:'codex',label:'Codex',installed:true}]};
  if(path.endsWith('/overview'))return {project:'spy',agents:[{id:'vigia',name:'Revisa SPY',schedule:'diario',runs_on:'pc',status:'active',runs:[]}],boards:[],files:[],chats:[],strategies:[{id:'spy_spec',name:'spy_spec',stage:'idea',mode:null,updated:null}]};
  return {};});
 const {rerender}=render(<Lab embedded projectRequest={{id:'spy',sequence:1,open:{type:'strat',id:'spy_spec'}}} onMonitor={()=>{}}/>);
 expect(await screen.findByText('Seguimiento del proyecto')).toHaveAttribute('data-strategy','spy_spec');
 rerender(<Lab embedded projectRequest={{id:'spy',sequence:2,open:{type:'agent',id:'vigia'}}} onMonitor={()=>{}}/>);
 expect(await screen.findByRole('button',{name:'Volver a Estrategia SPY'})).toBeInTheDocument();
});

test('WS-0144 R2: «Abrir proyecto» desde Vínculos abre la portada aunque la última pestaña del proyecto sea un gráfico',async()=>{
 const {rerender}=render(<Lab embedded projectRequest={{id:'spy',sequence:1,open:{type:'strat',id:'spy_spec'}}} onMonitor={()=>{}}/>);
 expect(await screen.findByText('Seguimiento del proyecto')).toBeInTheDocument();
 rerender(<Lab embedded projectRequest={{id:'spy',sequence:2,open:{type:'home',id:''}}} onMonitor={()=>{}}/>);
 await waitFor(()=>expect(screen.queryByText('Seguimiento del proyecto')).not.toBeInTheDocument());
 expect(await screen.findByRole('heading',{name:'Estrategia SPY'})).toBeVisible();
});

test('WS-0157: pedir «Cobré pesos» sin el proyecto Argentina se dice en lugar de no hacer nada',async()=>{
 render(<Lab onMonitor={()=>{}} projectRequest={{id:'argentina',sequence:1,open:{type:'home',id:''}}}/>);
 expect(await screen.findByText('No tenés el proyecto Argentina en el Chat: crealo para usar «Cobré pesos».')).toBeInTheDocument();
});
