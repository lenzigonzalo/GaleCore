import React, { useEffect, useRef } from 'react';
import { CandlestickSeries, ColorType, createChart, CrosshairMode, HistogramSeries, IChartApi, ISeriesApi, LineSeries, LineStyle, UTCTimestamp } from 'lightweight-charts';
import { cssToken } from '../../utils/cssToken';
import { expiryOverlay } from './ExpiryOverlay';
import { metricName } from './MarketEvidence';
import type { Expiry, Level, Metric, TradeState } from '../../api/trade';
import { day, num } from './format';

export const LEVEL_KINDS: { value: string; label: string; token: string }[] = [
  { value: 'extremo', label: 'Máximos y mínimos', token: '--text-3' }, { value: 'media', label: 'Medias', token: '--series-1' },
  { value: 'volumen', label: 'Volumen', token: '--series-3' }, { value: 'opciones', label: 'Opciones', token: '--series-2' }, { value: 'descontado', label: 'Descontado', token: '--info' },
];
const AVERAGES: [string, string][] = [['20', '--series-3'], ['50', '--series-1'], ['200', '--series-2']];
const DAY = 86_400;

/**
 * Precio diario de SPY con volumen, medias y niveles, y debajo la medida elegida en el tablero, con el mismo eje de tiempo. El eje usa
 * ruedas, no fechas: así la práctica a ciegas y el mercado de hoy comparten gráfico.
 */
export function TradeChart({ state, levels, expiry, metric, kinds, range, livePrice }: { state: TradeState; levels: Pick<Level, 'name' | 'price' | 'kind'>[]; expiry?: Expiry; metric: Metric | null; kinds: string[]; range: number; livePrice: number | null }) {
  const host = useRef<HTMLDivElement>(null), read = useRef<HTMLDivElement>(null);
  const api = useRef<{ chart: IChartApi; candles: ISeriesApi<'Candlestick'> } | null>(null);
  const key = JSON.stringify([state.prices, levels, state.events, expiry, metric?.series]);

  useEffect(() => {
    if (!host.current) return;
    const el = host.current, css = (name: string) => cssToken(el, name), prices = state.prices;
    const last = prices.length - 1;
    const future = expiry && last >= 0 ? expiry.dte : 0;
    const events = state.events.filter(e => e.kind !== 'feriado' && e.days >= 0 && e.days <= future);
    const dateAt = (i: number) => prices[i]?.t ?? (expiry && i > last && i <= last + future
      ? new Date(Date.parse(expiry.label) - (last + future - i) * DAY * 1000).toISOString() : undefined);
    const chart = createChart(host.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: css('--canvas') }, textColor: css('--text-2'), fontFamily: 'Inter, sans-serif', fontSize: parseFloat(css('--font-label')) || 14, attributionLogo: false, panes: { separatorColor: css('--separator') } },
      grid: { vertLines: { visible: false }, horzLines: { color: css('--surface') } },
      crosshair: { mode: CrosshairMode.Normal },
      localization: { priceFormatter: (v: number) => num(v), timeFormatter: (t: number) => day(dateAt(Number(t) / DAY), true) },
      timeScale: { lockVisibleTimeRangeOnResize: true, borderColor: css('--separator'), rightOffset: 22, tickMarkFormatter: (t: number) => day(dateAt(Number(t) / DAY)) },
      rightPriceScale: { borderColor: css('--separator') },
    });
    const T = (i: number) => i * DAY as UTCTimestamp;
    const volume = chart.addSeries(HistogramSeries, { priceScaleId: 'volume', priceLineVisible: false, lastValueVisible: false, color: css('--separator'), priceFormat: { type: 'volume' } });
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
    volume.setData(prices.map((p, i) => ({ time: T(i), value: p.v })));
    if (kinds.includes('media')) AVERAGES.forEach(([n, color]) => {
      const line = chart.addSeries(LineSeries, { color: css(color), lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
      line.setData((state.averages[n] ?? []).flatMap((v, i) => v == null ? [] : [{ time: T(i), value: v }]));
    });
    const candles = chart.addSeries(CandlestickSeries, { upColor: css('--positive'), downColor: css('--negative'), borderVisible: false, wickUpColor: css('--positive'), wickDownColor: css('--negative'), priceLineVisible: true });
    candles.priceScale().applyOptions({ scaleMargins: { top: 0.06, bottom: 0.18 } });
    candles.setData(prices.map((p, i) => ({ time: T(i), open: p.o, high: p.h, low: p.l, close: p.c })));
    if (future && expiry) {
      // Los espacios futuros son días calendario. No se interpolan precios ni volatilidades.
      const bounds = kinds.includes('descontado') ? levels.filter(l => l.kind === 'descontado').map(l => l.price) : [];
      const calendar = chart.addSeries(LineSeries, { lineVisible: false, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
      calendar.setData(Array.from({ length: future }, (_, i) => ({ time: T(last+i+1) })));
      candles.attachPrimitive(expiryOverlay(chart, candles, last, expiry, events, bounds, css));
      for (const price of bounds) {
        const scale = chart.addSeries(LineSeries, { lineVisible: false, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
        scale.setData([{ time:T(last+future), value:price }]);
      }
    }
    const spot = state.spot;
    // Las medias ya se ven como líneas; los niveles muy lejanos aplastarían el gráfico.
    // Se nombran los más cercanos al precio, sin encimarse; los demás quedan como línea y todos están en Eventos, Niveles.
    const span = Math.max(...prices.slice(-range).map(p => p.h)) - Math.min(...prices.slice(-range).map(p => p.l)), named: number[] = [spot];
    const wide = host.current.clientWidth > 640;
    levels.filter(l => kinds.includes(l.kind) && l.kind !== 'media' && (!future || l.kind !== 'descontado') && Math.abs(l.price / spot - 1) < 0.1).sort((a, b) => Math.abs(a.price - spot) - Math.abs(b.price - spot)).forEach(l => {
      const label = wide && named.length <= 5 && named.every(p => Math.abs(p - l.price) > span * 0.075);
      if (label) named.push(l.price);
      candles.createPriceLine({ price: l.price, color: css(LEVEL_KINDS.find(k => k.value === l.kind)!.token), lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: label, title: label ? l.name : '' });
    });
    let sub: ISeriesApi<'Line'> | null = null;
    if (metric) {
      sub = chart.addSeries(LineSeries, { color: css('--series-1'), lineWidth: 2, priceLineVisible: false }, 1);
      const offset = prices.length - metric.series.length;
      sub.setData(metric.series.flatMap((v, i) => v == null ? [] : [{ time: T(i + offset), value: v }]));
      const panes = chart.panes(); panes[0]?.setStretchFactor(3); panes[1]?.setStretchFactor(1);
    }
    chart.timeScale().setVisibleLogicalRange({ from: prices.length - range, to: prices.length + (future || (wide ? 21 : 5)) });
    const show = (i: number) => {
      if (!read.current) return;
      if (expiry && i > last) {
        const names = events.filter(e => e.days === i-last).map(e => e.name);
        read.current.textContent = [day(dateAt(i),true), ...names, i === last+future ? 'Vencimiento SPY' : ''].filter(Boolean).join(' · ');
        return;
      }
      const p = prices[i]; if (!p) return;
      const change = i > 0 ? (p.c / prices[i - 1].c - 1) * 100 : null;
      const m = metric?.series[i - (prices.length - metric.series.length)];
      read.current.textContent = `${day(p.t, true)}   A ${num(p.o)}  M ${num(p.h)}  m ${num(p.l)}  C ${num(p.c)}  ${num(change, 2, true)} %` + (metric ? `   ${metricName(metric)} ${num(m)} ${metric.unit}` : '');
    };
    show(prices.length - 1);
    chart.subscribeCrosshairMove(e => show(e.time == null ? prices.length - 1 : Number(e.time) / DAY));
    api.current = { chart, candles };
    return () => { api.current = null; chart.remove(); };
    // `key` resume las velas: un refresco sin cambios no rearma el gráfico ni pierde el encuadre.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, metric?.id, kinds.join(), range]);

  useEffect(() => {
    const last = state.prices[state.prices.length - 1];
    if (!api.current || livePrice == null || !state.partial || !last) return;
    api.current.candles.update({ time: (state.prices.length - 1) * DAY as UTCTimestamp, open: last.o, high: Math.max(last.h, livePrice), low: Math.min(last.l, livePrice), close: livePrice });
  }, [livePrice, state, key, metric?.id, kinds, range]);

  return <div className="tr-chart"><div className="tr-chart-top"><div ref={read} className="tr-chart-read"/>{kinds.includes('media') && <div className="tr-legend">{AVERAGES.map(([n, c]) => <span key={n}><i style={{ background: `var(${c})` }}/>Media {n}</span>)}</div>}</div><div ref={host} className="tr-chart-host"/></div>;
}
