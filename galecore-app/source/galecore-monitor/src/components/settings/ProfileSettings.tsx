import React, { useEffect, useState } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import { deleteSpaceItem, keyFromTitle, saveSpaceItem, SpaceItem } from '../../api/space';
import { ChoiceChips } from '../common/ChoiceChips';

/**
 * Perfil (WS-0058): Nombre, Intereses y Memoria (ítems de título y un renglón que escribe el usuario), más qué opera
 * (WS-0128): instrumentos y mercados que marca con un clic, guardados en `profile/perfil` de GaleCore. Ordenan la
 * búsqueda y el chat sin cortar nada; topes, objetivos y forma de entrega no son del perfil.
 * Usuario, email, idioma y contraseña están en Cuenta.
 */

export const NAME_KEY = 'como-te-llamo';
export const INTERESTS_KEY = 'intereses';
export const nameFrom = (item?: SpaceItem) => item?.content.match(/«(.+?)»/)?.[1] ?? '';
export const PROFILE_KEY = 'perfil';

// Los ids son los que lee GaleCore (`TraderUniverse`) y el harness (`space.universe_line`).
const INSTRUMENTS = [
  { value: 'acciones', label: 'Acciones', hint: 'Acciones de empresas que cotizan en bolsa (EE. UU. o Argentina).' },
  { value: 'etf', label: 'ETF', hint: 'Fondos que cotizan como una acción y siguen un índice, un sector o un activo (SPY, QQQ, GLD).' },
  { value: 'opciones', label: 'Opciones', hint: 'Contratos que dan el derecho a comprar (call) o vender (put) 100 acciones a un precio hasta una fecha.' },
  { value: 'futuros', label: 'Futuros', hint: 'Contratos para comprar o vender un activo en una fecha futura a un precio pactado hoy (/ES, dólar futuro).' },
  { value: 'cedear', label: 'CEDEAR', hint: 'Certificados en BYMA que representan acciones o ETF del exterior, en pesos o dólares.' },
  { value: 'bonos-ar', label: 'Bonos argentinos', hint: 'Deuda del Tesoro o de provincias argentinas: soberanos en dólares, en pesos, CER y letras.' },
  { value: 'on', label: 'ON', hint: 'Obligaciones negociables: deuda de empresas argentinas, casi siempre en dólares.' },
  { value: 'treasuries', label: 'Treasuries', hint: 'Bonos y letras del Tesoro de EE. UU.: la tasa libre de riesgo en dólares.' },
  { value: 'fci', label: 'FCI', hint: 'Fondos comunes de inversión argentinos: money market, renta fija, renta variable.' },
  { value: 'cauciones', label: 'Cauciones', hint: 'Préstamos de corto plazo garantizados en BYMA: colocar pesos o dólares a tasa por días.' },
  { value: 'cripto', label: 'Cripto', hint: 'Criptomonedas como bitcoin o ether, y monedas estables.' },
  { value: 'monedas', label: 'Monedas', hint: 'Compra y venta de divisas: dólar MEP, cable, forex.' },
];
const MARKETS = [
  { value: 'nyse', label: 'NYSE', hint: 'Bolsa de Nueva York (incluye NYSE Arca, donde cotizan SPY y muchos ETF).' },
  { value: 'nasdaq', label: 'Nasdaq', hint: 'Bolsa de EE. UU. con la mayoría de las tecnológicas (AAPL, NVDA, QQQ).' },
  { value: 'cboe', label: 'Cboe', hint: 'Mercado de opciones más grande de EE. UU.: SPX, VIX y opciones sobre acciones y ETF.' },
  { value: 'cme', label: 'CME', hint: 'Mercado de futuros de Chicago: índices (/ES), tasas, petróleo, oro, bitcoin.' },
  { value: 'byma', label: 'BYMA', hint: 'Bolsas y Mercados Argentinos: acciones, CEDEAR, bonos, ON, opciones y cauciones.' },
  { value: 'mae', label: 'MAE', hint: 'Mercado Abierto Electrónico: bonos, ON y moneda entre bancos y agentes.' },
  { value: 'a3', label: 'A3 Mercados', hint: 'Ex Matba Rofex: futuros y opciones argentinos (dólar futuro, índices, granos).' },
  { value: 'cripto', label: 'Cripto', hint: 'Exchanges de criptomonedas.' },
];
type Field = 'instruments' | 'markets';

/** El JSON de `profile/perfil` como objeto; null si lo guardado no es un objeto JSON (no se pisa). */
function profileOf(item?: SpaceItem): Record<string, unknown> | null {
  if (!item) return {};
  try {
    const data = JSON.parse(item.content);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch { return null; }
}
const listOf = (data: Record<string, unknown> | null, field: Field) =>
  Array.isArray(data?.[field]) ? (data![field] as unknown[]).filter((x): x is string => typeof x === 'string') : [];

function Universe({ item, onChanged }: { item?: SpaceItem; onChanged: () => void }) {
  const saved = profileOf(item);
  const [picked, setPicked] = useState({ instruments: listOf(saved, 'instruments'), markets: listOf(saved, 'markets') });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const content = item?.content;
  // Lo guardado manda salvo mientras hay un guardado en curso: una recarga vieja no pisa lo que se acaba de marcar.
  useEffect(() => {
    if (pending) return;
    const data = profileOf(item);
    setPicked({ instruments: listOf(data, 'instruments'), markets: listOf(data, 'markets') });
  }, [content]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = async (field: Field, value: string) => {
    if (saved === null) { setError('Tu perfil guardado no tiene el formato esperado: no se cambió.'); return; }
    const before = picked;
    const list = picked[field].includes(value) ? picked[field].filter((v) => v !== value) : [...picked[field], value];
    const next = { ...picked, [field]: list };
    setPicked(next); setPending(true); setError(null);
    try {
      await saveSpaceItem('profile', PROFILE_KEY, { title: item?.title ?? 'Perfil', format: 'json', visibility: item?.visibility ?? 'private',
        content: JSON.stringify({ ...saved, instruments: next.instruments, markets: next.markets }) });
      onChanged();
    } catch {
      setPicked(before);
      setError(`No se guardó el cambio en ${field === 'instruments' ? 'instrumentos' : 'mercados'}.`);
    } finally { setPending(false); }
  };

  return (
    <section className="prefs-group">
      <h2>Qué operás</h2>
      <div className="prefs-block">
        <span>Instrumentos</span>
        <ChoiceChips label="Instrumentos" options={INSTRUMENTS} selected={picked.instruments} disabled={pending}
          onToggle={(v) => void toggle('instruments', v)} />
      </div>
      <div className="prefs-block">
        <span>Mercados</span>
        <ChoiceChips label="Mercados" options={MARKETS} selected={picked.markets} disabled={pending}
          onToggle={(v) => void toggle('markets', v)} />
        {error && <div className="settings-error" role="alert">{error}</div>}
      </div>
    </section>
  );
}

function MemoryEditor({ item, taken, onDone }: { item?: SpaceItem; taken: Set<string>; onDone: (saved: boolean) => void }) {
  const [title, setTitle] = useState(item?.title ?? '');
  const [content, setContent] = useState(item?.content ?? '');
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    let key = item?.key ?? keyFromTitle(title.trim());
    if (!item && taken.has(key)) key = `${key.slice(0, 50)}-${Date.now().toString(36)}`;
    try {
      await saveSpaceItem('memory', key, { title: title.trim(), content: content.trim(), format: 'markdown', visibility: item?.visibility ?? 'private' });
      onDone(true);
    } catch { setError('No se pudo guardar'); }
  };
  return (
    <div className="prefs-block">
      <label htmlFor="memory-title">Título</label>
      <input id="memory-title" className="prefs-input" autoFocus maxLength={60} value={title} onChange={(e) => setTitle(e.target.value)}
        placeholder="Ej.: Riesgo por posición" />
      <label htmlFor="memory-content">Un renglón</label>
      <input id="memory-content" className="prefs-input" maxLength={200} value={content} onChange={(e) => setContent(e.target.value)}
        placeholder="Ej.: nunca más del 20 % del riesgo del portfolio" />
      {error && <div className="settings-error" role="alert">{error}</div>}
      <div className="prefs-actions">
        <button className="settings-action" onClick={() => onDone(false)}>Cancelar</button>
        <button className="settings-action is-primary" disabled={!title.trim() || !content.trim()} onClick={() => void save()}>Guardar</button>
      </div>
    </div>
  );
}

export function ProfileSettings({ items, onChanged }: { items: SpaceItem[]; onChanged: () => void }) {
  const own = items.filter((i) => i.isOwn);
  const savedName = nameFrom(own.find((i) => i.kind === 'convention' && i.key === NAME_KEY));
  const savedInterests = own.find((i) => i.kind === 'convention' && i.key === INTERESTS_KEY)?.content ?? '';
  const memories = own.filter((i) => i.kind === 'memory');
  const [name, setName] = useState(savedName);
  const [interests, setInterests] = useState(savedInterests);
  const [state, setState] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  useEffect(() => { setName(savedName); }, [savedName]);
  useEffect(() => { setInterests(savedInterests); }, [savedInterests]);

  const saveConvention = async (key: string, title: string, content: string) => {
    try {
      if (!content) await deleteSpaceItem('convention', key);
      else await saveSpaceItem('convention', key, { title, content, format: 'markdown', visibility: 'private' });
      setState('Guardado'); onChanged();
    } catch { setState(`No se pudo guardar ${title.toLowerCase()}`); }
  };
  const saveName = () => { if (name.trim() !== savedName) void saveConvention(NAME_KEY, 'Cómo te llamo', name.trim() ? `Llamame «${name.trim()}».` : ''); };
  const saveInterests = () => { if (interests.trim() !== savedInterests) void saveConvention(INTERESTS_KEY, 'Intereses', interests.trim()); };
  const done = (saved: boolean) => { setEditing(null); if (saved) onChanged(); };
  const remove = async (i: SpaceItem) => {
    setConfirming(null);
    try { await deleteSpaceItem('memory', i.key); onChanged(); } catch { setState('No se pudo borrar'); }
  };

  return (
    <div className="prefs">
      {state && <span role="status" className="prefs-state">{state}</span>}
      <section className="prefs-group">
        <h2>Nombre</h2>
        <div className="prefs-row">
          <label htmlFor="profile-name">¿Cómo querés que te llame?</label>
          <input id="profile-name" className="prefs-input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} onBlur={saveName} />
        </div>
      </section>

      <Universe item={own.find((i) => i.kind === 'profile' && i.key === PROFILE_KEY)} onChanged={onChanged} />

      <section className="prefs-group">
        <h2>Intereses</h2>
        <div className="prefs-block">
          <label htmlFor="profile-interests">Qué te interesa</label>
          <textarea id="profile-interests" className="prefs-textarea" rows={2} maxLength={300} value={interests} onChange={(e) => setInterests(e.target.value)}
            onBlur={saveInterests} placeholder="Ej.: opciones sobre SPY, volatilidad, resultados de empresas grandes" />
        </div>
      </section>

      <section className="prefs-group">
        <div className="prefs-heading"><h2>Memoria</h2><button className="settings-action" onClick={() => setEditing('__new__')}>+ Agregar</button></div>
        {editing === '__new__' && <MemoryEditor taken={new Set(memories.map((i) => i.key))} onDone={done} />}
        {memories.length === 0 && editing !== '__new__' && <p className="prefs-empty">Todavía no hay nada en la memoria. Cada ítem es un título y un renglón.</p>}
        <ul className="mem-list">
          {memories.map((i) => {
            if (editing === i.key) return <li key={i.key}><MemoryEditor item={i} taken={new Set()} onDone={done} /></li>;
            return (
              <li key={i.key} className="mem-item">
                <div className="mem-body"><strong>{i.title}</strong><div>{i.content}</div></div>
                <div className="mem-actions">
                  {confirming === i.key ? <>
                    <button className="settings-action" onClick={() => setConfirming(null)}>No</button>
                    <button className="settings-action is-danger" onClick={() => void remove(i)}>Borrar</button>
                  </> : <>
                    <button className="mem-icon" aria-label={`Editar ${i.title}`} onClick={() => setEditing(i.key)}><Pencil size={16} /></button>
                    <button className="mem-icon" aria-label={`Borrar ${i.title}`} onClick={() => setConfirming(i.key)}><Trash2 size={16} /></button>
                  </>}
                </div>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
