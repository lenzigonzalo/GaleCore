import { createPortal } from 'react-dom';
import React, { useEffect, useRef, useState } from 'react';
import { Plus, X, ArrowUp, Square, Mic, Paperclip, Pencil } from 'lucide-react';
import { labRequest, WorkspaceProject, WorkspaceState, WorkspaceChat, labUpload } from '../../api/lab';
import { LabMessageAttachments, messageContent } from './LabMessageAttachments';
import { LabMarkdown } from './LabMarkdown';
import { LabModelPicker } from './LabModelPicker';
import { LabUsage } from './LabUsage';
import { LabSuggestions } from './LabSuggestions';
import { Mention, filterMentions, findTrigger, mentionsIn, Trigger } from './labMentions';
import { LabMessageActions } from './LabMessageActions';
import { saveNote } from './labNotes';
import { LabTasks } from './LabTasks';
import { readChatPrefs, useChatModes } from './labChatPrefs';
import { ChatRef, offeredFor, recentFor, refKind, useAttachedRefs, useChatRefs } from './chatRefs';
import { RefChip, RefIcon } from '../common/RefChip';
import { ChatOrigin, Target, targetOf } from '../../api/hilo';
import { useDismiss } from '../common/floating';
import { observeChat } from './labChatWatch';
import { Engine, normalizeMode, PERMISSION_MODES } from './chatPermissions';
import { useTextSize } from '../settings/TextSizeSettings';
import './LabChat.css';
import { LabReceived } from './LabReceived';
import { setVisibleInterval } from '../../utils/visibleInterval';

export type Drafts = Record<string, string>;
export type Queues = Record<string, { text: string; files: string[] }[]>;

/** Un chat del proyecto (WS-0107): lo que antes era la pantalla entera del Lab, ahora una pestaña. Cada pestaña de chat es una
 *  instancia; el borrador y la cola viven en la pantalla para que sobrevivan al cambiar de proyecto. */
export function LabChatPane({ project, projectId, state, chatId, draftId, live, focused, blocked, pieces, drafts, setDrafts, queues, setQueues, onChatId, onOpenFile, onOpenRef, refresh }: {
  onOpenRef?: (target: Target, origin: ChatOrigin) => void | Promise<void>;
  project?: WorkspaceProject; projectId: string; state: WorkspaceState | null; chatId: string | null; draftId: string;
  live: boolean; focused: boolean; blocked: boolean; pieces: Mention[];
  drafts: Drafts; setDrafts: React.Dispatch<React.SetStateAction<Drafts>>; queues: Queues; setQueues: React.Dispatch<React.SetStateAction<Queues>>;
  onChatId: (id: string | null) => void; onOpenFile: (path: string) => void; refresh: () => Promise<void> | void;
}) {
  const chatSize = useTextSize('chat');
  const chatFontSize = chatSize ? `${chatSize}px` : undefined;
  const root = useRef<HTMLElement>(null);
  const [chat, setChat] = useState<WorkspaceChat | null>(null);
  const chatLoading = !!chatId && !chat;
  const chatEmpty = !chatLoading && !chat?.messages.length;
  // Proveedor, modelo y esfuerzo con que abre un chat nuevo: lo que eligió la persona en Configuración → Chat.
  const [provider, setProvider] = useState<'codex' | 'claude'>(() => readChatPrefs().provider || 'codex');
  const [chatSettings, setChatSettings] = useState(() => { const p = readChatPrefs(); return { model: p.model, effort: p.effort }; });
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const activeChoice = chat || state?.chats.find(c => c.id === chatId);
  const draftKey = draftId;
  // Referencias de esta conversación (chatRefs.ts): sólo cambian por acción del trader; el «+» ofrece lo que muestran las vistas.
  const refs = useAttachedRefs(draftKey);
  const offered = useChatRefs(s => s.offered);
  const addable = offeredFor(offered, refs);
  const earlier = recentFor(useChatRefs(s => s.recent), addable, refs);
  const [refMenu, setRefMenu] = useState(false);
  const refAdd = useRef<HTMLSpanElement>(null), refAddBtn = useRef<HTMLButtonElement>(null);
  const closeRefMenu = () => { setRefMenu(false); refAddBtn.current?.focus(); };
  useDismiss(refMenu, closeRefMenu, refAdd);
  useEffect(() => { if (refMenu) refAdd.current?.querySelector<HTMLButtonElement>('[role=menuitem]')?.focus(); }, [refMenu]);
  const [seen, setSeen] = useState<string | null>(null);
  const draft = drafts[draftKey] || '';
  const messages = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const followBottom = useRef(true);
  // Motor por defecto de esta PC (GALECORE_LAB_PROVIDER en el Lab): se aplica una sola vez, al cargar; después manda lo que elija la persona.
  const defaultApplied = useRef(false);
  useEffect(() => {
    if (!state || defaultApplied.current) return;
    defaultApplied.current = true;
    if (!readChatPrefs().provider && state.defaultProvider && state.defaultProvider !== provider && state.providers.find(x => x.id === state.defaultProvider)?.installed) setProvider(state.defaultProvider);
  }, [state, provider]);
  useEffect(() => {
    const o = state?.chatOptions?.[provider];
    if (!o || (!chatSettings.model && !chatSettings.effort)) return;
    const model = !chatSettings.model || o.models.includes(chatSettings.model) ? chatSettings.model : '';
    const supported = o.modelEfforts?.[model || o.defaultModel || ''] || o.efforts;
    const effort = model === chatSettings.model && supported.includes(chatSettings.effort) ? chatSettings.effort : '';
    if (model !== chatSettings.model || effort !== chatSettings.effort) setChatSettings({ model, effort });
  }, [state, provider, chatSettings]);
  useEffect(() => { const ok = state?.providers.find(x => x.installed); if (ok && !state?.providers.find(x => x.id === provider)?.installed) { setProvider(ok.id); setChatSettings({model:'',effort:''}); } }, [state, provider]);
  useEffect(() => {
    if(!chatId) { setChat(null); return; }
    let active = true;
    const poll = async () => { try { const c = await labRequest<WorkspaceChat>('/chats/' + chatId); if(active) { setChat(c); setError(old => old === 'No se pudo recuperar esta conversación.' ? '' : old); } } catch (e) { if(!active) return;
      // WS-0088: un chatId que quedó guardado y no existe en este Lab (p. ej. apuntamos al Lab remoto después del local)
      // genera 404 en loop; mejor olvidar el chat que mostrar un error permanente.
      if ((e as { status?: number }).status === 404) { onChatId(null); setChat(null); setError(''); return; }
      setError('No se pudo recuperar esta conversación.'); } };
    poll(); const stop = live ? setVisibleInterval(poll, 1000) : () => {};
    return () => { active = false; stop(); };
  }, [chatId, live]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { followBottom.current = true; setAwayFromBottom(false); }, [chatId]);
  useEffect(() => {
    const element = messages.current;
    if (element && followBottom.current) element.scrollTop = element.scrollHeight;
  }, [chat]);
  useEffect(() => {
    const element = composer.current;
    if (!element) return;
    const fit = () => {
      element.style.height = 'auto';
      element.style.height = Math.min(element.scrollHeight, 168) + 'px';
    };
    fit();
    let width = element.clientWidth;
    // Un cuadro después: ajustar el alto dentro del propio aviso daba «ResizeObserver loop completed» (owner 19/10).
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return;
      width = element.clientWidth; cancelAnimationFrame(frame); frame = requestAnimationFrame(fit);
    });
    observer.observe(element);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [draft]);
  const jumpToLatest = () => {
    followBottom.current = true; setAwayFromBottom(false);
    if (messages.current) messages.current.scrollTop = messages.current.scrollHeight;
  };
  // WS-0067: Esc corta la respuesta en curso (como ■), salvo con un diálogo abierto; con la caja vacía y sin respuesta no hace nada.
  const escape = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => { const on = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) escape.current(e); }; window.addEventListener('keydown', on); return () => window.removeEventListener('keydown', on); }, []);
  // Caja de texto estilo Claude (WS-0036): adjuntos, dictado y modo de permisos por mensaje.
  // Permisos: la preferencia para el motor del chat (Configuración → Proveedores de IA / Chat), salvo que se haya elegido otro acá.
  const permissionPrefs = useChatModes();
  const [modeChoice, setModeChoice] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<{ path: string; name: string; preview?: string }[]>([]);
  const [uploading, setUploading] = useState(false);
  const [listening, setListening] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const recognition = useRef<{ stop: () => void } | null>(null);
  const Speech = typeof window !== 'undefined' ? ((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition) : undefined;
  // WS-0067: editar el último mensaje, cola por chat (sólo en memoria), dictado con el espacio y cita de lo seleccionado.
  const [replacing, setReplacing] = useState(false);
  const [paused, setPaused] = useState<Record<string, string>>({});
  const [interim, setInterim] = useState('');
  const [quote, setQuote] = useState<{ text: string; x: number; y: number } | null>(null);
  const goOn = useRef(false);
  // Reanudar al liberarse el límite: reenvía solo a esa hora mientras esta pestaña esté abierta.
  const [resume, setResume] = useState<{ chatId: string; at: number } | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  // «/» skills y «@» agentes del espacio (propios y compartidos): menú filtrable bajo la caja.
  const [menu, setMenu] = useState<(Trigger & { index: number }) | null>(null);
  const menuItems = menu ? filterMentions(pieces, menu) : [];
  useEffect(() => { setModeChoice(null); setAttachments([]); setReplacing(false); setInterim(''); setResume(null); }, [chatId, projectId]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- sólo al cambiar de conversación; seguir chat.mode pisaría el cambio local mientras responde
  useEffect(() => { if (chat?.mode) setModeChoice(chat.mode); }, [chat?.id]);   // cada conversación recuerda su modo
  // Owner 24/10: permisos en el chat como en el CLI; el modo se puede cambiar mientras responde.
  const engine: Engine = (activeChoice?.provider || provider) === 'claude' ? 'claude' : 'codex';
  const mode = normalizeMode(engine, modeChoice, permissionPrefs[engine]);   // 'manual' de chats viejos = predeterminado seguro del motor
  const changeMode = (next: string) => { setModeChoice(next); if (chat?.state === 'running') labRequest('/chats/' + chat.id + '/mode', { mode: next }).catch(() => setError('No se pudo cambiar el modo.')); };
  const [answering, setAnswering] = useState(false);
  const answerPermission = async (decision: 'allow' | 'always' | 'deny') => { if (!chat?.permission) return; setAnswering(true);
    try { await labRequest('/chats/' + chat.id + '/permission', { id: chat.permission.id, decision }); setChat(c => c ? { ...c, permission: null, activity: 'Trabajando' } : c); }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo responder el permiso.'); } finally { setAnswering(false); } };
  const attach = async (files: FileList | File[] | null) => {
    if (!files?.length) return; setUploading(true); setError('');
    try { for (const file of Array.from(files)) { const up = await labUpload(projectId, file); setAttachments(list => [...list, { path: up.path, name: up.name, ...(file.type.startsWith('image/') ? { preview: URL.createObjectURL(file) } : {}) }]); } }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo adjuntar el archivo.'); }
    finally { setUploading(false); if (fileInput.current) fileInput.current.value = ''; }
  };
  const draftKeyRef = useRef(draftKey); draftKeyRef.current = draftKey;
  const heldSpace = useRef(false);
  const startDictation = () => {
    if (!Speech || recognition.current) return;
    const rec = new Speech(); rec.lang = 'es-AR'; rec.continuous = true; rec.interimResults = true;
    // Lo firme se suma a la caja; lo que se va diciendo se ve en gris hasta confirmarse.
    rec.onresult = (event: any) => {
      const all = Array.from(event.results as ArrayLike<any>) as any[];
      const said = all.slice(event.resultIndex).filter(r => r.isFinal).map(r => r[0].transcript).join(' ').trim();
      setInterim(all.filter(r => !r.isFinal).map(r => r[0].transcript).join(' ').trim());
      if (said) setDrafts(v => ({ ...v, [draftKeyRef.current]: ((v[draftKeyRef.current] || '') + ' ' + said).trim() })); };
    const end = () => { setListening(false); setInterim(''); recognition.current = null; };
    rec.onend = end; rec.onerror = end;
    recognition.current = rec; rec.start(); setListening(true);
  };
  const toggleDictation = () => { if (listening) recognition.current?.stop(); else startDictation(); };
  const send = (e: React.FormEvent) => { e.preventDefault(); void submit(draft, true); };
  // Lo que escribió el trader o lo que eligió en una tarjeta de opciones (WS-0039): el mismo envío.
  // Devuelve si se envió: la tarjeta de opciones vuelve a habilitarse si no salió.
  const submit = async (text: string, fromDraft: boolean, files?: string[], retry = false): Promise<boolean> => {
    const mentions = mentionsIn(text, pieces);
    if((!text.trim() && !(fromDraft ? attachments.length : files?.length)) || uploading || busy || (chatId && !chat) || chat?.state === 'running' || !project) return false; setBusy(true); setError('');
    setPaused(v => { if (!chat || !v[chat.id]) return v; const { [chat.id]: _gone, ...rest } = v; return rest; });
    try {
      const target = chat || await labRequest<WorkspaceChat>('/chats',{project:projectId,provider,...(state?.chatOptions?.[provider] ? chatSettings : {})});
      // Las referencias viajan aparte del texto: el Lab se las da al motor y las guarda en el mensaje (se ve qué recibió).
      const next = await labRequest<WorkspaceChat>('/chats/' + target.id + '/messages',{text,...(refs.length?{refs}:{}),mode,attachments:fromDraft?attachments.map(a => a.path):files||[],...(fromDraft&&replacing?{replace:true}:retry?{replace:true,retry:true}:{}),...(mentions.length?{mentions}:{})}); if(fromDraft) { dropAttachments(); setReplacing(false); }
      if (!chat) useChatRefs.getState().rekey(draftKey, projectId + '/' + target.id);   // recién aceptado el mensaje: si falla, los chips quedan en el borrador
      followBottom.current = true; setAwayFromBottom(false); setChat(next); onChatId(target.id); if(fromDraft) setDrafts(v=>({...v,[draftKey]:''})); await refresh();
      return true;
    } catch(e) { setError(e instanceof Error ? e.message : 'No se pudo enviar el mensaje.'); return false; }
    finally { setBusy(false); }
  };
  const stop = async () => { if(!chat) return; try { await labRequest('/chats/' + chat.id + '/stop',{}); } catch { setError('No se pudo detener la respuesta.'); } };
  // ── WS-0067 ─────────────────────────────────────────────────────────────────────────────────────────────────
  const queue = chat ? queues[chat.id] || [] : [];
  const lastUserId = chat ? [...chat.messages].reverse().find(m => m.role === 'user')?.id : undefined;
  const dropAttachments = () => { attachments.forEach(a => a.preview && URL.revokeObjectURL(a.preview)); setAttachments([]); };
  const removeAttachment = (path: string) => setAttachments(list => { const gone = list.find(a => a.path === path); if (gone?.preview) URL.revokeObjectURL(gone.preview); return list.filter(x => x.path !== path); });
  // Mientras responde, Enter encola; al terminar el turno sale el primero (la cola es por chat y no se guarda).
  const enqueue = () => {
    if (!chat || uploading || (!draft.trim() && !attachments.length)) return;
    const item = { text: draft.trim(), files: attachments.map(a => a.path) };
    setQueues(v => ({ ...v, [chat.id]: [...(v[chat.id] || []), item] }));
    setDrafts(v => ({ ...v, [draftKey]: '' })); dropAttachments();
  };
  const removeQueued = (index: number) => { if (chat) setQueues(v => ({ ...v, [chat.id]: (v[chat.id] || []).filter((_, i) => i !== index) })); };
  // Ctrl+X: el último encolado vuelve a la caja para editarlo.
  const editQueued = (index: number) => {
    const item = queue[index]; if (!chat || !item) return;
    removeQueued(index);
    setDrafts(v => ({ ...v, [draftKey]: item.text + (draft ? '\n' + draft : '') }));
    if (item.files.length) setAttachments(list => [...list, ...item.files.map(path => ({ path, name: path.replace(/^adjuntos\/\d+-/, '') }))]);
    focusEnd();
  };
  const unqueueLast = () => editQueued(queue.length - 1);
  // «Mandar ya» de uno de la cola: pasa al frente, corta la respuesta y sale.
  const sendQueuedNow = (index: number) => {
    if (!chat || !queue[index]) return;
    goOn.current = true;
    setQueues(v => { const list = [...(v[chat.id] || [])]; const [item] = list.splice(index, 1); return { ...v, [chat.id]: [item, ...list] }; });
    if (chat.state === 'running') void stop();
  };
  // Ctrl+S: manda ya. Corta la respuesta en curso y lo escrito sale primero de la cola.
  const sendNow = () => {
    if (uploading || (!draft.trim() && !attachments.length)) return;
    if (chat?.state !== 'running') { void submit(draft, true); return; }
    goOn.current = true;
    setQueues(v => ({ ...v, [chat.id]: [{ text: draft.trim(), files: attachments.map(a => a.path) }, ...(v[chat.id] || [])] }));
    setDrafts(v => ({ ...v, [draftKey]: '' })); dropAttachments(); void stop();
  };
  // Sin dependencias a propósito: corre en cada render y se corta sola (la cola se achica antes de enviar).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!chat || chat.state === 'running' || busy || paused[chat.id]) return;
    // Un turno con error o cortado a mano frena la cola hasta que la persona diga «Seguir» (o mande con Ctrl+S).
    if (chat.state !== 'idle' && !goOn.current) return;
    const next = queues[chat.id]?.[0]; if (!next) return;
    goOn.current = false;
    setQueues(v => ({ ...v, [chat.id]: (v[chat.id] || []).slice(1) }));
    void submit(next.text, false, next.files).then(ok => { if (!ok) { setQueues(v => ({ ...v, [chat.id]: [next, ...(v[chat.id] || [])] })); setPaused(v => ({ ...v, [chat.id]: 'no se pudo enviar' })); } });
  });
  const queueBlock = !chat || !queue.length ? '' : paused[chat.id] || (chat.state === 'failed' ? 'el turno terminó con error' : chat.state === 'cancelled' && !goOn.current ? 'cortaste la respuesta' : '');
  const resumeQueue = () => { goOn.current = true; setPaused(v => { if (!chat) return v; const { [chat.id]: _gone, ...rest } = v; return rest; }); };
  // Esc corta (como ■); con la edición abierta, la cancela. Nada si hay un diálogo o un campo propio (renombrar, menús).
  escape.current = (e: KeyboardEvent) => {
    if (!focused || blocked) return;
    if ((e.target as HTMLElement | null)?.closest?.('.lab-rename, [role="dialog"], [role="listbox"], [role="combobox"]')) return;
    if (chat?.state === 'running') void stop();
    else if (replacing) { dropAttachments(); setReplacing(false); setDrafts(v => ({ ...v, [draftKey]: '' })); }
  };
  const focusEnd = () => window.setTimeout(() => { const box = composer.current; if (box) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); } }, 0);
  const editLast = (message: WorkspaceChat['messages'][number]) => { const { text, attachments: files } = messageContent(message); dropAttachments(); setAttachments(files.map(path => ({ path, name: path.replace(/^adjuntos\/\d+-/, '') }))); setReplacing(true); setDrafts(v => ({ ...v, [draftKey]: text })); focusEnd(); };
  useEffect(() => { if (chat) observeChat('c:', chat.id, chat.title, chat.state, chat.permission?.id); }, [chat]);
  // El uso del chat enfocado va al encabezado de la pantalla.
  // Dictado con el espacio apretado: con la caja vacía o fuera de un campo; con texto escrito, el espacio es un espacio.
  const dictate = useRef(startDictation); dictate.current = startDictation;
  useEffect(() => {
    const textField = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON|A|SUMMARY)$/.test(el.tagName));
    const down = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || !Speech || !focused || blocked) return;
      if (textField(e.target) && !(e.target === composer.current && !composer.current?.value.trim())) return;
      if (document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      if (e.repeat && !heldSpace.current && !recognition.current) { heldSpace.current = true; dictate.current(); }
    };
    const up = (e: KeyboardEvent) => { if (e.code === 'Space' && heldSpace.current) { heldSpace.current = false; recognition.current?.stop(); } };
    window.addEventListener('keydown', down); window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, [Speech, focused, blocked]);
  // «Preguntar sobre esto»: al seleccionar texto de una respuesta aparece un botón que pone la cita en la caja.
  useEffect(() => {
    const check = () => {
      const sel = window.getSelection(), text = sel?.toString().trim() || '';
      const inAnswer = (n: Node | null) => { const el = n instanceof Element ? n : n?.parentElement; return !!el && !!root.current?.contains(el) && !!el.closest('.lab-message.assistant'); };
      if (!sel || sel.isCollapsed || !text || !(inAnswer(sel.anchorNode) || inAnswer(sel.focusNode))) { setQuote(null); return; }
      const box = sel.getRangeAt(0).getBoundingClientRect(), vp = { width: window.innerWidth, height: window.innerHeight };
      // Debajo de la barra superior y dentro de la ventana; si no hay lugar arriba, va debajo de la selección.
      const above = box.top - 44;
      setQuote({ text, x: Math.min(Math.max(8, box.left), vp.width - 200), y: above > 72 ? above : Math.min(box.bottom + 8, vp.height - 48) });
    };
    const later = () => window.setTimeout(check, 0);
    document.addEventListener('mouseup', later); document.addEventListener('keyup', later);
    return () => { document.removeEventListener('mouseup', later); document.removeEventListener('keyup', later); };
  }, []);
  const pick = (piece: Mention) => {
    if (!menu) return;
    const caret = composer.current?.selectionStart ?? draft.length, tag = (menu.char) + piece.key + ' ';
    const next = draft.slice(0, menu.start) + tag + draft.slice(caret);
    setDrafts(v => ({ ...v, [draftKey]: next })); setMenu(null);
    window.setTimeout(() => { const box = composer.current; if (box) { box.focus(); const at = menu.start + tag.length; box.setSelectionRange(at, at); } }, 0);
  };
  const keepAsNote = async (id: string, text: string) => {
    try { const path = await saveNote(projectId, text); setNotes(v => ({ ...v, [id]: path })); }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo guardar la nota.'); }
  };
  // Reintentar: el mismo mensaje otra vez (el Lab saca el pedido que falló y su resto, sin avisarle nada raro al motor).
  const retryLast = () => { const last = chat && [...chat.messages].reverse().find(m => m.role === 'user'); if (last) { const content = messageContent(last); void submit(content.text, false, content.attachments, true); } };
  const retryRef = useRef(retryLast); retryRef.current = retryLast;
  useEffect(() => {
    if (!resume) return;
    const timer = window.setTimeout(() => { setResume(null); retryRef.current(); }, Math.max(0, resume.at - Date.now()));
    return () => window.clearTimeout(timer);
  }, [resume]);
  const limitAt = chat && typeof chat.limitResetsAt === 'number' ? chat.limitResetsAt * 1000 : 0;
  const clock = (at: number) => new Date(at).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
  const askAboutQuote = () => {
    if (!quote) return;
    const cited = quote.text.split(/\r?\n/).map(l => '> ' + l).join('\n') + '\n\n';
    setDrafts(v => ({ ...v, [draftKey]: cited + (v[draftKey] || '') })); setQuote(null); window.getSelection()?.removeAllRanges(); focusEnd();
  };
  // La etiqueta lleva a su pantalla; desde ahí se vuelve a esta conversación.
  const openRef = (r: { id: string }) => { const target = onOpenRef && targetOf(r.id); return target ? () => { Promise.resolve(onOpenRef!(target, { project: projectId, chat: chatId, title: chat?.title ?? null })).catch(e => setError(e instanceof Error ? e.message : 'No se pudo abrir la referencia.')); } : undefined; };
  const refItem = (r: ChatRef) => <li key={r.id} role="none"><button type="button" role="menuitem" onClick={() => { useChatRefs.getState().attach(draftKey, r); closeRefMenu(); }}><RefIcon kind={refKind(r.kind)}/><b>{r.label}</b>{r.summary && <span>{r.summary}</span>}</button></li>;
  // El «+» se cierra con Escape o clic afuera, se recorre con flechas y el foco vuelve al botón (guía §6.5).
  const refMenuMove = (e: React.KeyboardEvent<HTMLUListElement>) => {
    const all = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button'));
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const to = e.key === 'ArrowDown' ? (at + 1) % all.length : e.key === 'ArrowUp' ? (at - 1 + all.length) % all.length : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : -1;
    if (to >= 0) { e.preventDefault(); all[to]?.focus(); }
  };
  const composerForm = <form className="lab-chat-composer" onSubmit={send}>{queue.length > 0 && <div className="lab-queue" role="status" aria-label="Mensajes en cola"><strong>En cola: salen solos cuando termine la respuesta</strong>{queue.map((q, i) => <div key={i}><span>{q.text}</span><span className="lab-queue-actions"><button type="button" title="Cargarlo en la caja para cambiarlo (Ctrl + X con el último)" aria-label={'Editar en cola: ' + q.text.slice(0, 40)} onClick={() => editQueued(i)}>Editar</button><button type="button" title="Corta la respuesta y lo manda ya (Ctrl + S)" aria-label={'Mandar ya: ' + q.text.slice(0, 40)} onClick={() => sendQueuedNow(i)}>Mandar ya</button><button type="button" aria-label={'Quitar de la cola: ' + q.text.slice(0, 40)} onClick={() => removeQueued(i)}>Quitar</button></span></div>)}{queueBlock && <p>La cola está frenada: {queueBlock}. <button type="button" onClick={resumeQueue}>Seguir</button></p>}</div>}{replacing && <div className="lab-editing" role="status"><Pencil size={13}/>Editando tu último mensaje: reemplaza al anterior y a su respuesta<button type="button" onClick={() => { dropAttachments(); setReplacing(false); setDrafts(v => ({ ...v, [draftKey]: '' })); }}>Cancelar</button></div>}{attachments.length > 0 && <div className="lab-attachments">{attachments.map(a => <span key={a.path}>{a.preview ? <img src={a.preview} alt=""/> : <Paperclip size={13}/>}{a.name}<button type="button" aria-label={'Quitar ' + a.name} onClick={() => removeAttachment(a.path)}><X size={13}/></button></span>)}</div>}{menu&&<ul className="lab-mention-menu" id="lab-mention-menu" role="listbox" aria-label={menu.char==='/'?'Skills':'Agentes'}>{menuItems.length?menuItems.map((m,i)=><li key={m.kind+m.key+(m.source||'')} id={'lab-mention-'+i} role="option" aria-selected={i===menu.index} onMouseDown={e=>{e.preventDefault();pick(m);}} onMouseEnter={()=>setMenu({...menu,index:i})}><b>{menu.char}{m.key}</b><span>{m.title}{m.source==='platform'?' · De la plataforma':''}</span></li>):<li role="presentation" className="empty">{menu.char==='/'?'No hay skills que coincidan':'No hay agentes que coincidan'}</li>}</ul>}{(refs.length > 0 || addable.length > 0 || earlier.length > 0) && <div className="lab-refs" aria-label="Contexto de la conversación">{refs.map(r => <RefChip key={r.id} kind={refKind(r.kind)} label={r.label} hint={r.summary} onOpen={openRef(r)} onRemove={() => useChatRefs.getState().detach(draftKey, r.id)}/>)}
        {(addable.length > 0 || earlier.length > 0) && <span className="lab-ref-add" ref={refAdd}><button ref={refAddBtn} type="button" aria-haspopup="menu" aria-expanded={refMenu} title="Sumar al contexto algo que estás viendo" onClick={() => setRefMenu(v => !v)}><Plus size={13}/>{refs.length ? '' : 'Contexto'}</button>
          {refMenu && <ul role="menu" aria-label="Sumar al contexto" className="lab-ref-menu" onKeyDown={refMenuMove}>{addable.length > 0 && <li role="presentation" className="lab-ref-menu-head">En pantalla</li>}{addable.map(refItem)}
            {earlier.length > 0 && <li role="presentation" className="lab-ref-menu-head">Visto antes</li>}{earlier.map(refItem)}</ul>}</span>}</div>}<textarea ref={composer} aria-controls={menu?'lab-mention-menu':undefined} aria-activedescendant={menu&&menuItems.length?'lab-mention-'+menu.index:undefined} rows={1} maxLength={12000} disabled={busy} aria-label="Mensaje al proyecto" title="Enter para enviar (encola si está respondiendo) · Shift + Enter para otra línea · Ctrl + S manda ya · Ctrl + X recupera el último encolado" value={draft} onChange={e=>{setDrafts(v=>({...v,[draftKey]:e.target.value}));const t=findTrigger(e.target.value,e.target.selectionStart);setMenu(t?{...t,index:0}:null);}} onPaste={e => { const files = Array.from(e.clipboardData.files); if (files.length) { e.preventDefault(); void attach(files); } }} onKeyDown={e=>{
  if(menu&&menuItems.length&&['ArrowDown','ArrowUp','Enter','Tab'].includes(e.key)&&!e.nativeEvent.isComposing){e.preventDefault();if(e.key==='ArrowDown')setMenu({...menu,index:(menu.index+1)%menuItems.length});else if(e.key==='ArrowUp')setMenu({...menu,index:(menu.index+menuItems.length-1)%menuItems.length});else pick(menuItems[Math.min(menu.index,menuItems.length-1)]);return;}
  if(menu&&e.key==='Escape'){e.preventDefault();setMenu(null);return;}
  if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();if((draft.trim()||attachments.length)&&!uploading&&!busy){if(chat?.state==='running')enqueue();else e.currentTarget.form?.requestSubmit();}}
  else if((e.ctrlKey||e.metaKey)&&!e.altKey&&e.key.toLowerCase()==='s'){e.preventDefault();if(!busy)sendNow();}
  else if((e.ctrlKey||e.metaKey)&&!e.altKey&&e.key.toLowerCase()==='x'&&queue.length&&e.currentTarget.selectionStart===e.currentTarget.selectionEnd){e.preventDefault();unqueueLast();}}}/>{listening&&<p className="lab-interim" aria-live="polite">{interim||'Escuchando…'}</p>}<div className="lab-composer-bar"><div className="lab-composer-side"><button type="button" className="lab-tool" aria-label="Adjuntar archivo" title="Adjuntar archivo" disabled={busy || uploading || !project} onClick={() => fileInput.current?.click()}><Plus size={18}/></button><input ref={fileInput} type="file" multiple hidden onChange={e => void attach(e.target.files)}/>{Speech && <button type="button" className={'lab-tool' + (listening ? ' active' : '')} aria-label={listening ? 'Detener dictado' : 'Dictar'} title={listening ? 'Detener dictado' : 'Dictar'} onClick={toggleDictation}><Mic size={17}/></button>}{uploading && <span className="lab-uploading" role="status">Adjuntando…</span>}</div><div className="lab-composer-side">{chat?.state==='running'&&(draft.trim()||attachments.length>0)&&<><button type="button" className="lab-queue-add" aria-label="Encolar mensaje" title="Sale solo cuando termine la respuesta (Enter)" disabled={busy} onClick={()=>enqueue()}>Encolar</button><button type="button" className="lab-send-now" aria-label="Mandar ya el mensaje escrito" title="Corta la respuesta y lo manda ya (Ctrl + S)" disabled={busy} onClick={()=>sendNow()}>Mandar ya</button></>}<LabUsage usage={chat?.usage}/><LabModelPicker provider={activeChoice?.provider || provider} model={chatId ? activeChoice?.model || '' : chatSettings.model} effort={chatId ? activeChoice?.effort || '' : chatSettings.effort} providers={state?.providers || []} options={state?.chatOptions} locked={!!chatId || busy} onChange={value=>{setProvider(value.provider);setChatSettings({model:value.model,effort:value.effort});}}/><select className={'lab-mode ' + mode} aria-label="Permisos" title={PERMISSION_MODES[engine].find(m => m.id === mode)?.hint} value={mode} onChange={e => changeMode(e.target.value)}>{PERMISSION_MODES[engine].map(m => <option key={m.id} value={m.id}>{m.label}</option>)}</select>{chat?.state==='running'?<button type="button" className="lab-send" aria-label="Detener respuesta" onClick={stop}><Square size={15}/></button>:<button type="submit" className="lab-send" aria-label="Enviar mensaje" disabled={(!draft.trim()&&!attachments.length)||uploading||busy||!state||!!(chatId&&!chat)}><ArrowUp size={19}/></button>}</div></div></form>;
  return <section ref={root} className={'lab-chat-main lab-chat-pane' + (chatEmpty ? ' empty' : '')} style={{ '--lab-chat-font-size': chatFontSize } as React.CSSProperties}>
    <div className="lab-chat-body"><div className="lab-chat-column" onDragOver={e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }} onDrop={e => { if (e.dataTransfer.files.length) { e.preventDefault(); void attach(Array.from(e.dataTransfer.files)); } }}>
      <div className="lab-messages" ref={messages} onScroll={e => {
        const element = e.currentTarget;
        const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
        followBottom.current = nearBottom; setAwayFromBottom(!nearBottom);
      }}>
        {chatLoading && !error && <div className="lab-chat-notice" role="status">Cargando conversación…</div>}
        {chatEmpty && <div className="lab-chat-welcome"><h1>{project?.id==='personal' ? 'Tu espacio personal' : '¿Qué querés investigar?'}</h1></div>}
        {chat?.messages.map(m=><article className={'lab-message '+m.role} key={m.id}><span>{m.role==='user'?'Vos':chat.provider==='codex'?'Codex':'Claude'}</span>{m.role==='assistant' ? <LabMarkdown text={m.text} active={m.id===chat.messages[chat.messages.length-1]?.id && chat.state!=='running' && !busy} onAnswer={text=>submit(text,false)} files={project ? { folder: project.relative, open: p => onOpenFile(p) } : undefined}/> : <><LabMessageAttachments message={m} project={chat.project}/>{m.refs?.length || m.context ? <div className="lab-msg-refs">{(m.refs || []).map(r => <RefChip key={r.id} kind={refKind(r.kind)} label={r.label} hint={r.summary} onOpen={openRef(r)}/>)}
          <button type="button" className="lab-msg-refs-see" aria-expanded={seen === m.id} onClick={() => setSeen(seen === m.id ? null : m.id)}>{seen === m.id ? 'Ocultar' : 'Qué recibió el modelo'}</button>
          {seen === m.id && <LabReceived message={m}/>}</div> : null}</>}{m.role==='assistant' && !(chat.state==='running' && m.id===chat.messages[chat.messages.length-1]?.id) && <LabMessageActions message={m} note={notes[m.id]} onSave={() => keepAsNote(m.id, m.text)} onOpen={onOpenFile}/>}{m.role==='user' && m.id===lastUserId && chat.state!=='running' && !busy && <button type="button" className="lab-message-edit" onClick={() => editLast(m)}><Pencil size={13}/>Editar</button>}</article>)}
        {chat?.state==='running' && <div className="lab-chat-activity" role="status">
          {(() => { const steps = chat.steps || [], last = steps.length - 1;   // como Claude Code: qué hizo, con qué, y qué hace ahora
            return <>{steps.map((st, i) => st.kind === 'note'
              ? <span key={i} className="lab-step-note">{st.label}</span>
              : <span key={i} className={i === last ? 'lab-step-now' : 'lab-step-done'}>{i === last ? <i/> : <b>●</b>}<span>{st.label}{i === last ? '…' : ''}</span>{st.detail && <code>{st.detail}</code>}</span>)}
              {(last < 0 || steps[last].kind === 'note') && <span className="lab-step-now"><i/><span>{chat.activity && chat.activity !== 'Trabajando' ? chat.activity : 'Pensando'}…</span></span>}</>; })()}
        </div>}
        {chat?.state==='running' && <LabTasks tasks={chat.tasks}/>}
        {chat?.state==='running' && chat.permission && <div className="lab-permission" role="alertdialog" aria-label="Pedido de permiso"><p>Necesita tu permiso: <strong>{chat.permission.label === 'Trabajando' ? chat.permission.tool : chat.permission.label}</strong></p>{chat.permission.detail && <code>{chat.permission.detail}</code>}<div><button type="button" className="primary" disabled={answering} onClick={() => void answerPermission('allow')}>{chat.permission.connector ? 'Permitir una vez' : 'Permitir'}</button>{chat.permission.always && <button type="button" disabled={answering} onClick={() => void answerPermission('always')}>{chat.permission.connector ? 'Permitir siempre' : 'Permitir y no volver a preguntar'}</button>}<button type="button" disabled={answering} onClick={() => void answerPermission('deny')}>{chat.permission.connector ? 'Rechazar' : 'No permitir'}</button></div></div>}
        {chat?.state!=='running' && chat?.notice && !chat?.error && <div className="lab-chat-notice" role="status">{chat.notice}</div>}
        {(error || chat?.error) && <div className="lab-chat-error" role="alert">{error || chat?.error}{error && <button onClick={refresh}>Reintentar conexión</button>}{!error && chat?.state==='failed' && <span className="lab-chat-error-actions"><button type="button" onClick={retryLast}>Reintentar</button>{limitAt > Date.now() && (resume?.chatId === chat.id ? <><span>Se reenvía solo a las {clock(resume.at)}, mientras esta pestaña esté abierta.</span><button type="button" onClick={() => setResume(null)}>Cancelar</button></> : <button type="button" onClick={() => setResume({ chatId: chat.id, at: limitAt })}>Reanudar a las {clock(limitAt)}</button>)}</span>}</div>}
      </div>
      {awayFromBottom && <button type="button" className="lab-jump-latest" onClick={jumpToLatest}>Ir al último mensaje</button>}
      {composerForm}
      {chatEmpty && !busy && <LabSuggestions disabled={chat?.state==='running'} onPick={question => void submit(question, false)}/>}
    </div></div>
    {quote && createPortal(<button type="button" className="lab-quote-button" style={{ left: quote.x, top: quote.y }} onMouseDown={e => e.preventDefault()} onClick={askAboutQuote}>Preguntar sobre esto</button>, document.body)}
  </section>;
}
