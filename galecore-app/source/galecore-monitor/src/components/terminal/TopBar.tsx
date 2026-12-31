import React, { useRef, useState } from 'react';
import { ChevronDown, Maximize2, Menu, Minimize2 } from 'lucide-react';
import { ContextMenu, MenuItem } from '../common/ContextMenu';
import { Status } from '../common/Status';
import type { TradeState } from '../../api/trade';
import { num, pct, tone, usd } from '../trade/format';
import type { Book } from './useBook';

/** Un botón que abre un menú debajo suyo. */
export function Drop({ label, items, className, children, menu = label }: { label: string; menu?: string; items: MenuItem[]; className?: string; children: React.ReactNode }) {
  const btn = useRef<HTMLButtonElement>(null), [anchor, setAnchor] = useState<DOMRect | null>(null);
  return <><button ref={btn} type="button" className={className} aria-label={label} aria-haspopup="menu" aria-expanded={!!anchor} onClick={() => setAnchor(anchor ? null : btn.current!.getBoundingClientRect())}>{children}</button>
    <ContextMenu anchor={anchor} items={items} label={menu} trigger={btn} onClose={() => { setAnchor(null); btn.current?.focus(); }}/></>;
}

const RANGES = [[21, '1M'], [63, '3M'], [126, '6M'], [252, '1A']] as const;
export function TopBar({ state, book, price, change, bars, onBars, full, onFull, menu, account, setup }: {
  state: TradeState | null; book: Book; price: number | null; change: number | null; bars: number; onBars: (n: number) => void; full: boolean; onFull: () => void; menu: MenuItem[]; account: MenuItem[]; /** Los set ups guardados. */ setup?: React.ReactNode;
}) {
  const m = (id: string) => state?.metrics.find(x => x.id === id), free = book.info?.capital.freeUsd, ready = book.broker?.ready, mine = book.paper?.access?.mine !== false;
  const figures: [string, number | null | undefined, string][] = [['VIX', m('vol.vix')?.value, m('vol.vix')?.definition ?? ''], ['IV', state?.volatility?.iv30?.value, 'Volatilidad implícita de SPY a 30 días'], ['RV', m('vol.rv21')?.value, m('vol.rv21')?.definition ?? '']];
  const link = book.analysisOnly ? 'Solo análisis' : !book.paper ? (book.syncError ? 'Sin conexión' : 'Conectando') : !mine ? 'Cuenta de otra persona' : book.syncError ? 'Sin actualizar' : book.paper.book.broker === 'simulado' ? book.name : `${book.name}${ready ? '' : ' sin conexión'}`;
  return <header className="tm-top">
    <Drop label="Menú de GaleCore" className="tm-menu" items={menu}><Menu size={18}/></Drop>
    <h1>SPY</h1>{state && <><strong className="tm-price">{num(price)}</strong><b className={tone(change).trim()}>{pct(change)}</b><span className="tm-when"><Status tone={book.quote.tone}>{book.quote.text}</Status></span></>}
    <i className="tm-sep"/>{figures.map(([name, v, about]) => <span key={name} className="tm-q" title={about}>{name} <b>{num(v, 1)}</b></span>)}<i className="tm-sep"/>
    {setup}
    <div role="group" aria-label="Período" className="tm-range">{RANGES.map(([n, t]) => <button key={n} type="button" aria-pressed={bars === n} onClick={() => onBars(n)}>{t}</button>)}</div>
    <span className="tm-gap"/>
    <Drop label={`Cuenta: ${link}`} menu="Cuenta" className="tm-account" items={account}>{book.analysisOnly ? link : <Status tone={!book.paper || book.syncError || !mine ? 'warning' : ready ? 'ok' : 'error'}>{link}</Status>}{mine && free != null && <b>{usd(free)} libres</b>}<ChevronDown size={14}/></Drop>
    <button type="button" className="tm-icon" aria-label={full ? 'Salir de pantalla completa' : 'Pantalla completa'} title={full ? 'Salir de pantalla completa' : 'Pantalla completa'} onClick={onFull}>{full ? <Minimize2 size={16}/> : <Maximize2 size={16}/>}</button>
  </header>;
}
