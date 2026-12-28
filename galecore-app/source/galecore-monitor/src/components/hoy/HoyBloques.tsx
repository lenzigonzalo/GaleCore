import React, { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { Agenda, fetchAgenda } from '../../api/agenda';
import { Continuity, deskApi, DeskInfo } from '../../api/desk';
import { fetchMyNews, safeUrl, UserNewsItem } from '../../api/news';
import { fmtAmount } from '../../utils/formatters';
import { Status, StatusTone } from '../common/Status';
import { agoText } from '../shadow/ficha';

/** Los bloques de Inicio que resumen otras secciones (WS-0157): cada uno lee su fuente y no guarda nada propio. */

const NY = 'America/New_York', AHEAD = 21, EVENTS = 5;
const TONE: Record<Continuity['state'], StatusTone> = { conciliar: 'error', expuesto: 'warning', borrador: 'info', cambio: 'warning', esperando: 'info', cerrada: 'ok', libre: 'off' };
const short = (day: string) => new Date(day + 'T12:00:00Z').toLocaleDateString('es-AR', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });

/** En qué quedó Trade: la posición, la espera o lo que hay que revisar. Si esta API no tiene Trade, no aparece. */
export function HoyTrade({ onOpen }: { onOpen: () => void }) {
  const [info, setInfo] = useState<DeskInfo | 'error' | 'none' | null>(null);
  useEffect(() => { let alive = true; deskApi.get().then(i => { if (alive) setInfo(i); }, e => { if (alive) setInfo(e?.response?.status === 404 || e?.response?.data?.code === 'trade_store_unconfigured' ? 'none' : 'error'); }); return () => { alive = false; }; }, []);
  if (info === 'none') return null;
  const k = info && info !== 'error' ? info.continuity : null, positions = info && info !== 'error' ? info.capital.positions : [];
  return <section className="rs-card hoy-block" aria-label="Trade"><button className="hoy-link" onClick={onOpen}>
    <h2 className="hoy-go">Trade · SPY<ChevronRight size={15}/></h2>
    {info === 'error' ? <p>No se pudo leer Trade</p> : !k ? <p>Leyendo…</p> : <>
      <p>{k.title ? <Status tone={TONE[k.state]}>{k.title}</Status> : 'Sin posición ni ideas en curso'}</p>
      {k.changes.length > 0 || k.detail ? <p className="hoy-sub">{[...k.changes, k.detail].filter(Boolean).join(' ')}</p> : null}
      {(k.state === 'esperando' || k.state === 'cambio') && k.last && (k.last.reviewOn || k.last.reviewIf) && <p className="hoy-sub">Se revisa {[k.last.reviewOn && `el ${short(k.last.reviewOn.slice(0, 10))}`, k.last.reviewIf && `si ${k.last.reviewIf}`].filter(Boolean).join(' o ')}</p>}
      {positions.map(p => <p className="hoy-sub" key={p.positionId}>Posición {p.strikes}: {p.pnlUsd == null ? 'sin valuar' : fmtAmount(p.pnlUsd, 'USD', { signed: true })} en Paper</p>)}</>}
  </button></section>;
}

/** Lo que se publica en las próximas tres semanas, de la misma agenda que el calendario y los gráficos. */
export function HoyAgenda() {
  const [agenda, setAgenda] = useState<Agenda | null>(null);
  useEffect(() => {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: NY }), to = new Date(Date.parse(today) + AHEAD * 86_400_000).toISOString().slice(0, 10), stop = new AbortController();
    fetchAgenda(today, to, today, stop.signal).then(a => { if (!stop.signal.aborted) setAgenda(a); }, () => { if (!stop.signal.aborted) setAgenda({ events: [], errors: ['No se pudo leer la agenda.'] }); });
    return () => stop.abort();
  }, []);
  return <section className="rs-card hoy-block" aria-label="Próximos eventos"><h2>Próximos eventos</h2>
    {!agenda ? <p>Leyendo…</p> : <>
      {agenda.events.length > 0 ? <ul className="hoy-rows">{agenda.events.slice(0, EVENTS).map(e => <li key={e.id}><span>{e.name}</span><span>{short(e.date)}{e.time ? ` · ${e.time} NY` : ''}</span></li>)}</ul> : agenda.errors.length === 0 && <p>Sin inflación, empleo ni Fed en tres semanas</p>}
      {agenda.errors.map(e => <p className="hoy-sub" key={e}><Status tone="warning">{e}</Status></p>)}</>}
  </section>;
}

/** Noticias elegidas para esta persona, cada una con el motivo por el que aparece. */
export function HoyNoticias() {
  const [news, setNews] = useState<{ items: UserNewsItem[]; missing: string[] } | 'error' | null>(null);
  useEffect(() => { let alive = true; fetchMyNews(5).then(n => { if (alive) setNews(n); }, () => { if (alive) setNews('error'); }); return () => { alive = false; }; }, []);
  return <section className="rs-card hoy-block" aria-label="Noticias"><h2>Noticias de lo que seguís</h2>
    {news === 'error' ? <p>No se pudieron leer</p> : !news ? <p>Leyendo…</p> : <>
      {news.items.length === 0 ? <p>{news.missing.length ? 'Nada en las fuentes que respondieron' : 'Sin noticias'}</p>
        : <ul className="hoy-news">{news.items.map(n => { const url = safeUrl(n.url); return <li key={n.id}>{url ? <a href={url} target="_blank" rel="noopener noreferrer">{n.title}</a> : <b>{n.title}</b>}<span>{[n.reason, n.publisher, agoText(n.publishedAt)].filter(Boolean).join(' · ')}</span></li>; })}</ul>}
      {news.missing.length > 0 && <p className="hoy-sub"><Status tone="warning">Sin respuesta de {news.missing.join(', ')}</Status></p>}</>}
  </section>;
}
