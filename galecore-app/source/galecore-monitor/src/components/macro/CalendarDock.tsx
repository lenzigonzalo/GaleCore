import React, { useEffect, useState } from 'react';
import api from '../../api/client';
import type { MacroEvent } from '../../types/macroTypes';
import { MacroCalendar, eventName } from './MacroCalendar';
import { fetchAgenda } from '../../api/agenda';
import { Button } from '../common/Button';
import { etDateParts } from '../../utils/formatters';
import { isSession } from '../../utils/marketSession';

const todayIso = () => { const [y, m, d] = etDateParts(); return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; };

const TIME_OF_DAY: Record<string, string> = { BMO: 'antes de la apertura', AMC: 'después del cierre' };

/** La agenda económica común (`api/agenda`) y los balances de las empresas de la watchlist (Tastytrade, vía GaleCore). */
export function CalendarDock({ symbols = [], onDay }: { symbols?: string[]; /** Ver esa rueda en el gráfico de Trade. */ onDay?: (day: string) => void }) {
  const [events, setEvents] = useState<MacroEvent[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [waiting, setWaiting] = useState(false);   // los balances llegan después: Tastytrade caído no frena la agenda
  const [selected, setSelected] = useState<MacroEvent | null>(null);
  const symbolsKey = symbols.join(',');
  useEffect(() => {
    const controller = new AbortController(); let alive = true;
    const [year, month, day] = etDateParts();
    const today = new Date(year, month - 1, day); const from = new Date(today); from.setDate(from.getDate() - 30);
    const to = new Date(today); to.setDate(to.getDate() + 45);
    const historySymbols = symbolsKey ? Array.from(new Set(symbolsKey.split(','))) : [];
    const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    setLoading(true); setSelected(null); setEvents([]); setErrors([]); setWaiting(!!symbolsKey);
    const add = (rows: MacroEvent[], failed: string[]) => {
      // El histórico reportado reemplaza la agenda del mismo símbolo y día.
      setEvents(prev => Array.from(new Map([...prev, ...rows].map(row => [row.id, row])).values())); setErrors(prev => [...prev, ...failed]);
    };
    fetchAgenda(iso(from), iso(to), iso(today), controller.signal)
      .then(a => { if (alive) add(a.events.map(e => ({ id: e.id, name: e.name, date: e.date, time: e.time, source: e.source, sourceRef: e.ref, retrievedAt: e.retrievedAt, timestampPrecision: 'day' as const, limitations: [] })), a.errors); })
      .catch(() => { if (alive) add([], ['Agenda: no se pudo actualizar el calendario.']); })
      .finally(() => { if (alive) setLoading(false); });
    if (symbolsKey) Promise.allSettled([
      api.get('/Data/Tastytrade/Market-metrics/VolatilityData', { params: { symbols: symbolsKey }, signal: controller.signal }),
      ...historySymbols.map(symbol => api.get('/Data/Tastytrade/Market-metrics/EarningsHistory', { params: { symbol }, signal: controller.signal })),
    ]).then(results => {
      if (!alive) return;
      const rows: MacroEvent[] = []; const failed: string[] = [];
      results.forEach((result, index) => {
        const source = index === 0 ? 'Tastytrade' : `Tastytrade (${historySymbols[index - 1]})`;
        if (result.status === 'rejected') { failed.push(`${source}: no se pudo actualizar los balances.`); return; }
        const response = result.value.data;
        if (index >= 1) {
          const symbol = historySymbols[index - 1];
          (response.items || []).forEach((item: any) => {
            const date = item.occurredDate;
            if (!date || date < iso(from) || date > iso(today)) return;
            rows.push({ id: `Tastytrade:earnings:${symbol}:${date}`, name: `${symbol} · balance`, date, source,
              sourceRef: '', retrievedAt: new Date().toISOString(), timestampPrecision: 'day', limitations: [],
              earnings: { symbol, timeOfDay: null, estimated: null, consensusEps: null, reported: true, reportedEps: item.eps ?? null } });
          });
          return;
        }
        (response.items || []).forEach((item: any) => {
            const e = item.earnings; const date = e?.expectedReportDate;
            if (!date || date < iso(from) || date > iso(to)) return;
            rows.push({ id: `Tastytrade:earnings:${item.symbol}:${date}`, name: `${item.symbol} · balance`, date, source, sourceRef: '',
              retrievedAt: new Date().toISOString(), timestampPrecision: 'day', limitations: [],
              earnings: { symbol: item.symbol, timeOfDay: e.timeOfDay ?? null, estimated: e.estimated ?? null, consensusEps: e.consensusEps ?? null } });
        });
      });
      // Si falla Tastytrade entero, un solo aviso; no uno por empresa.
      add(rows, failed.length === results.length ? ['Tastytrade: no se pudo actualizar los balances.'] : failed); setWaiting(false);
    });
    return () => { alive = false; controller.abort(); };
  }, [symbolsKey]);
  return <>{loading ? <p style={{ padding: 20 }}>Cargando calendario…</p> : <>
    <p className="calendar-dock-scope">Agenda actual · últimos 30 días y próximos 45</p><MacroCalendar events={events} onSelect={e => setSelected(e)} />
    {waiting && <p role="status" style={{ padding: 12 }}>Leyendo balances…</p>}
    {errors.map(e => <p key={e} role="status" className="macro-attention" style={{ padding: 12 }}>{e}</p>)}
    {selected && <section className="calendar-dock-detail"><h3>{eventName(selected.name)}</h3><p>{selected.date}</p>{selected.earnings
      ? selected.earnings.reported
        ? <p>Balance reportado · horario no informado{selected.earnings.reportedEps != null ? ` · EPS reportado ${selected.earnings.reportedEps}` : ' · EPS no informado'}</p>
        : <p>{selected.earnings.estimated == null ? 'Confirmación de fecha no informada' : selected.earnings.estimated ? 'Fecha estimada' : 'Fecha programada confirmada'}{selected.earnings.timeOfDay ? ` · ${TIME_OF_DAY[selected.earnings.timeOfDay] ?? selected.earnings.timeOfDay}` : ' · horario no informado'}{selected.earnings.consensusEps != null ? ` · EPS esperado ${selected.earnings.consensusEps}` : ''} · resultado no verificado</p>
      : <><p>{selected.time ? `${selected.time} de Nueva York.` : 'Sin horario informado.'} Es la fecha del calendario, no el resultado.</p><a href={selected.sourceRef} target="_blank" rel="noreferrer">Ver publicación original ↗</a></>}<details><summary>Fuente y actualización</summary><p>{selected.source} · consultado {new Date(selected.retrievedAt).toLocaleString('es-AR')}</p></details>
      {onDay && isSession(selected.date) && selected.date <= todayIso() && <Button compact onClick={() => onDay(selected.date)}>Ver esa rueda en SPY</Button>}</section>}
  </>}</>;
}
