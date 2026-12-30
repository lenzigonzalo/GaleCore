import React, { useEffect, useMemo, useRef } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '../../common/Button';
import type { Expiry, OptionRow } from '../../../api/trade';
import { clock, compact, day, num } from '../../trade/format';
import { IdeaLeg, strikeText } from '../ideas';
import type { Chains } from '../useChains';

/** La cadena: tocar un bid vende, tocar un ask compra. Lo tocado queda en el gráfico. */
export function ChainWindow({ term, picked, onPick, chains, legs, locked, spot, onLeg }: { term: Expiry[]; picked: Expiry; onPick: (label: string) => void; chains: Chains; legs: IdeaLeg[]; locked: boolean; spot: number; onLeg: (l: IdeaLeg) => void }) {
  const chain = chains.chains[picked.label], error = chains.errors[picked.label], dates = useRef<HTMLDivElement>(null), middle = useRef<HTMLTableRowElement>(null), at = term.findIndex(t => t.label === picked.label);
  const need = chains.need; useEffect(() => { need([picked], true); }, [need, picked]);
  const rows = useMemo(() => {
    const by = new Map<number, { C?: OptionRow; P?: OptionRow }>(); chain?.rows.forEach(r => by.set(r.strike, { ...by.get(r.strike), [r.type]: r }));
    return Array.from(by.entries()).sort((a, b) => a[0] - b[0]).map(([strike, sides]) => ({ strike, ...sides }));
  }, [chain]), most = Math.max(1, ...rows.flatMap(r => [r.C?.openInterest ?? 0, r.P?.openInterest ?? 0])), above = rows.findIndex(r => r.strike > spot), ready = rows.length > 0;
  useEffect(() => { middle.current?.scrollIntoView?.({ block: 'center' }); }, [picked.label, ready]);
  useEffect(() => { dates.current?.querySelector('[aria-pressed=true]')?.scrollIntoView?.({ inline: 'center', block: 'nearest' }); }, [picked.label]);
  const cell = (r: OptionRow | undefined, side: 'BUY' | 'SELL') => {
    const v = side === 'SELL' ? r?.bid : r?.ask, mine = r && legs.some(l => l.expiration === picked.label && l.type === r.type && l.strike === r.strike && l.side === side), full = legs.length >= 4 && !legs.some(l => l.expiration === picked.label && l.type === r?.type && l.strike === r?.strike);
    return <td>{r && v != null && v > 0 ? <button type="button" className={side === 'SELL' ? 'bid' : 'ask'} disabled={locked || full} aria-pressed={!!mine} aria-label={`${side === 'SELL' ? 'Vender' : 'Comprar'} ${r.type === 'C' ? 'call' : 'put'} ${strikeText(r.strike)} a ${num(v)}`} onClick={() => onLeg({ side, type: r.type, strike: r.strike, expiration: picked.label })}>{num(v)}</button> : '—'}</td>;
  };
  const interest = (r: OptionRow | undefined, color: string) => <td className="oi">{compact(r?.openInterest)}{!!r?.openInterest && <i style={{ width: `${Math.max(3, r.openInterest / most * 90)}%`, background: `var(${color})` }}/>}</td>;
  return <div className="tm-chain"><div className="tm-dates"><button type="button" aria-label="Vencimiento anterior" disabled={at <= 0} onClick={() => onPick(term[at - 1].label)}><ChevronLeft size={18}/></button>
    <div ref={dates}>{term.map(t => <button key={t.label} type="button" aria-pressed={t.label === picked.label} onClick={() => onPick(t.label)}>{day(t.label)}<small>{t.dte} d{t.straddlePct != null && ` · ±${num(t.straddlePct, 1)} %`}</small></button>)}</div>
    <button type="button" aria-label="Vencimiento siguiente" disabled={at < 0 || at >= term.length - 1} onClick={() => onPick(term[at + 1].label)}><ChevronRight size={18}/></button></div>
    {error && <p className="dk-warn" role="alert">{error} <Button compact onClick={() => chains.refresh(picked)}>Reintentar</Button></p>}
    {!ready ? !error && <div className="skeleton dk-wait" role="status" aria-label="Leyendo la cadena"/> : <table><thead><tr><th>OI</th><th>IV</th><th>Δ</th><th>Bid</th><th>Ask</th><th className="k">Strike</th><th>Bid</th><th>Ask</th><th>Δ</th><th>IV</th><th>OI</th></tr></thead>
      <tbody>{rows.map((r, i) => <tr key={r.strike} ref={i === above ? middle : undefined} className={i === above ? 'atm' : undefined}>
        {interest(r.C, '--series-1')}<td>{r.C?.iv == null ? '—' : num(r.C.iv * 100, 1)}</td><td>{num(r.C?.delta)}</td>{cell(r.C, 'SELL')}{cell(r.C, 'BUY')}<th scope="row" className="k">{strikeText(r.strike)}</th>{cell(r.P, 'SELL')}{cell(r.P, 'BUY')}<td>{num(r.P?.delta)}</td><td>{r.P?.iv == null ? '—' : num(r.P.iv * 100, 1)}</td>{interest(r.P, '--series-2')}</tr>)}</tbody></table>}
    {chain?.loading && <p className="dk-line" role="status">Cargando lo que falta.</p>}
    {chain && <p className="tm-foot"><span className="call">Calls</span> a la izquierda, <span className="put">puts</span> a la derecha. Bid vende, ask compra. Precios de las {clock(chain.asOf)} ARG.</p>}</div>;
}
