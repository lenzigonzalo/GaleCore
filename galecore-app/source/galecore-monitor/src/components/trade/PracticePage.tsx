import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Paper, Practice, practiceApi, practiceSource, PracticeSummary, tradeError, TradeState } from '../../api/trade';
import { Button } from '../common/Button';
import { Desk, Fig, ReviewForm } from './Desk';
import { PracticeBar, practiceFocus, PracticeLog } from './PracticePanel';
import { day, num, pct, tone, usd } from './format';

const KEY = 'galecore:trade:practice';
const read = () => { try { return sessionStorage.getItem(KEY); } catch { return null; } };
const keep = (id: string) => { try { sessionStorage.setItem(KEY, id); } catch { /* sin guardado */ } };

/** Las medidas de volatilidad de la cabecera, con su percentil anual cuando existe. */
function Vols({ state }: { state: TradeState }) {
  const m = (id: string) => state.metrics.find(x => x.id === id), iv30 = state.volatility?.iv30?.value;
  const rows: [string, number | null | undefined, number | null | undefined, boolean][] = [['VIX', m('vol.vix')?.value, m('vol.vix')?.percentile, false], ['IV 30d', iv30, null, false], ['RV 21r', m('vol.rv21')?.value, m('vol.rv21')?.percentile, false], ['VIX − RV', m('vol.prima')?.value, m('vol.prima')?.percentile, true], ['VIX/VIX3M', m('vol.larga')?.value, m('vol.larga')?.percentile, false]];
  return <div className="dk-vols">{rows.filter(r => r[1] != null).map(([label, value, p, sign]) => <Fig key={label} label={label} value={num(value, 2, sign)} cls={p != null && (p <= 10 || p >= 90) ? 'tail' : ''} sub={p == null ? undefined : `p${num(p, 0)}`}/>)}</div>;
}

/** Práctica con ruedas viejas: es otra mesa, no toca el libro de Paper. Lo que queda por atender en Paper se sigue viendo arriba. */
export function PracticePage({ paper, paperError, onBack }: { paper: Paper | null; paperError: string; onBack: () => void }) {
  const [practice, setPractice] = useState<Practice | null>(null), [past, setPast] = useState<TradeState | null>(null), [summary, setSummary] = useState<PracticeSummary | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState('');
  const alive = useRef(true), entry = useRef(0);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  // La sesión ya cambió en el servidor: si después falla la lectura del mercado no queda a la vista la rueda anterior.
  const enter = useCallback(async (p: Practice, n = ++entry.current) => {
    if (!alive.current || n !== entry.current) return;
    try { const s = await practiceApi.state(p.id); if (!alive.current || n !== entry.current) return; setPractice(p); setPast(s); keep(p.id); }
    catch (e) { if (alive.current && n === entry.current) { setPractice(p); setPast(null); keep(p.id); } throw e; }
  }, []);
  useEffect(() => {
    if (practice) return;
    practiceApi.summary().then(s => { if (alive.current) setSummary(s); }, e => { if (alive.current) setError(tradeError(e)); });
    const id = read();
    if (id) { const n = ++entry.current; practiceApi.get(id).then(p => enter(p, n)).catch(() => undefined); }
  }, [practice, enter]);
  const act = async (name: string, f: () => Promise<Practice>) => { if (busy) return false; setBusy(name); setError(''); const n = ++entry.current; try { await enter(await f(), n); return true; } catch (e) { if (alive.current) setError(tradeError(e)); return false; } finally { if (alive.current) setBusy(''); } };

  const id = practice?.id, source = useMemo(() => id ? practiceSource(id) : null, [id]), steps = practice?.steps ?? [], { ticket, open } = paper?.book ?? { ticket: null, open: null };
  const prev = past?.prices[past.prices.length - 2]?.c, change = past && prev ? (past.spot / prev - 1) * 100 : null;
  const focus = practice?.position && paper && past ? practiceFocus(practice.position, practice.revealed, paper.limits, past.spot, busy, n => act('close', () => practiceApi.close(practice.id, n))) : null;
  const start = () => act('new', practiceApi.start), reopen = (key: string) => act('open-saved', () => practiceApi.get(key));
  return <div className="tr-page">
    <header className="dk-head"><Button compact icon={<ArrowLeft size={16}/>} onClick={onBack}>Volver al mercado</Button><h1 className="dk-spot"><b>Práctica</b>{past && <><strong>{num(past.spot)}</strong><i><span className={tone(change).trim()}>{pct(change)}</span><small>cierre</small></i></>}</h1>
      {past && <Vols state={past}/>}<span className="dk-head-end">{ticket ? <Button compact variant="primary" onClick={onBack}>Orden por confirmar</Button> : open && <Button compact onClick={onBack}>Posición {usd(open.position.unrealizedPnl, 0, true)}</Button>}</span></header>
    {error && <div className="dk-problem" role="alert"><span>{error}</span><Button compact variant="ghost" onClick={() => setError('')}>Cerrar</Button></div>}
    <div className="tr-body"><div className="dk-place">{!practice ? <PracticeStart summary={summary} busy={busy} onNew={start} onOpen={reopen}/>
      : !past ? !busy && <p className="dk-warn" role="alert">No se pudo leer esta rueda. <Button compact onClick={() => reopen(practice.id)}>Reintentar</Button></p>
        : !paper || !source ? <p className={paperError ? 'dk-warn' : 'dk-empty'} role="status">{paperError || 'Leyendo los límites.'}</p>
          : <Desk key={practice.id} state={past} source={source} price={past.spot} limits={paper.limits} focus={focus}
            review={(view, body, back) => <ReviewForm view={view} spot={past.spot} busy={!!busy} pending={busy === 'open'} blocked={practice.revealed ? 'Esta práctica ya terminó.' : ''} action="Abrir en práctica" back={back} onSubmit={note => act('open', () => practiceApi.open(practice.id, { ...body, note }))}/>}
            plan={{ day: practice.day, sessions: practice.sessions ?? [], heldDays: practice.position?.exitDays ?? null, busy, passed: steps.length > 0 && steps[steps.length - 1].action === 'no opera', onPass: practice.revealed ? undefined : (n, dte, exitDays) => act('pass', () => practiceApi.pass(practice.id, n, dte, exitDays)) }}
            top={<PracticeBar practice={practice} busy={busy} onAdvance={d => act('advance' + d, () => practiceApi.advance(practice.id, d))} onReveal={() => act('reveal', () => practiceApi.reveal(practice.id))} onNew={start}/>}
            bottom={<PracticeLog practice={practice} busy={busy} onNew={start} onList={() => { entry.current++; keep(''); setPractice(null); setPast(null); }}/>}/>}</div></div></div>;
}

function PracticeStart({ summary, busy, onNew, onOpen }: { summary: PracticeSummary | null; busy: string; onNew: () => void; onOpen: (id: string) => void }) {
  return <div className="tr-start"><h2>Práctica</h2>
    {summary && !summary.available ? <p className="tr-note warn">{summary.reason}</p> : <Button variant="primary" pending={busy === 'new'} disabled={!summary || !!busy} onClick={onNew}>Sortear una rueda</Button>}
    {summary && summary.recent.length > 0 && <table className="ui-table compact"><thead><tr><th>Anteriores</th><th className="num">Ruedas</th><th className="num">Resultado</th><th/></tr></thead><tbody>{summary.recent.map((r, i) => <tr key={r.id}><td>{r.revealed ? day(r.startDate, true) : `Sin revelar ${i + 1}`}</td><td className="num">{r.day}</td><td className={'num' + tone(r.result)}>{r.result == null ? 'No operó' : usd(r.result, 0, true)}</td><td><Button compact variant="ghost" disabled={!!busy} onClick={() => onOpen(r.id)}>Abrir</Button></td></tr>)}</tbody></table>}</div>;
}
