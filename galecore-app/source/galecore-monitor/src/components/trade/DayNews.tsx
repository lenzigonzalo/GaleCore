import React, { useEffect, useState } from 'react';
import { Button } from '../common/Button';
import { HelpTip } from '../common/HelpTip';
import { fetchDayNews, NEWS_DAYS, NewsItem, safeUrl } from '../../api/news';
import { tradeError } from '../../api/trade';

const FIRST = 3;
const time = (iso: string) => new Date(iso).toLocaleTimeString('es-AR', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false });

/** Lo que se publicó sobre SPY el día de esa rueda (WS-0157): titular, medio y hora, con enlace. No dice qué movió el precio. */
export function DayNews({ date }: { date: string }) {
  const [read, setRead] = useState<{ date: string; items?: NewsItem[]; missing?: string[]; error?: string }>({ date }), [all, setAll] = useState(false), [attempt, setAttempt] = useState(0);
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }), old = Date.parse(today) - Date.parse(date) > NEWS_DAYS * 86_400_000;
  useEffect(() => {
    setRead({ date }); setAll(false); if (old) return;
    const stop = new AbortController();
    fetchDayNews('SPY', date, stop.signal).then(r => { if (!stop.signal.aborted) setRead({ date, ...r }); }, e => { if (!stop.signal.aborted) setRead({ date, error: tradeError(e) }); });
    return () => stop.abort();
  }, [date, old, attempt]);
  const r = read.date === date ? read : { date }, items = r.items ?? [];
  return <div className="dk-news"><h4>Publicado ese día<HelpTip term="Noticias de la rueda"><p>Coincidir en la fecha no prueba que hayan movido el precio. Van primero los titulares que nombran al mercado, la Fed o un dato macro. Hora de Nueva York.</p></HelpTip></h4>
    {old ? <p>Sólo hay noticias de los últimos 30 días.</p> : r.error ? <p role="alert">{r.error} <Button compact variant="ghost" onClick={() => setAttempt(n => n + 1)}>Reintentar</Button></p> : !r.items ? <p role="status">Leyendo.</p>
      : <>{items.length === 0 && <p>{r.missing?.length ? 'Nada en las fuentes que respondieron.' : 'Sin noticias de SPY.'}</p>}
        <ul>{(all ? items : items.slice(0, FIRST)).map(n => { const url = safeUrl(n.url); return <li key={n.id}>{url ? <a href={url} target="_blank" rel="noopener noreferrer">{n.title}</a> : n.title}<span>{n.publisher} · {time(n.publishedAt)}</span></li>; })}</ul>
        {items.length > FIRST && !all && <Button compact variant="ghost" onClick={() => setAll(true)}>Ver las {items.length}</Button>}
        {!!r.missing?.length && <p>Sin respuesta de {r.missing.join(', ')}.</p>}</>}</div>;
}
