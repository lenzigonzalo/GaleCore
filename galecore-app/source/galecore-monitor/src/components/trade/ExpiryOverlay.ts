import type { IChartApi, ISeriesApi, ISeriesPrimitive, UTCTimestamp } from 'lightweight-charts';
import type { Expiry, TradeEvent } from '../../api/trade';
import { day, num, pct } from './format';

export function expiryOverlay(chart: IChartApi, candles: ISeriesApi<'Candlestick'>, last: number,
  expiry: Expiry, events: TradeEvent[], bounds: number[], css: (name: string) => string): ISeriesPrimitive {
  const surface = css('--surface'), accent = css('--interaction'), eventColor = css('--series-3'), ink = css('--text-1');
  const font = css('--font-label') + ' ' + css('--font-sans');
  const ordered = [...events].sort((a,b) => Number(b.kind === 'fed') - Number(a.kind === 'fed')
    || Number(b.kind === 'macro') - Number(a.kind === 'macro') || a.days - b.days);
  return { paneViews: () => [{
    renderer: () => ({
      draw(target) {
        target.useMediaCoordinateSpace(({context: ctx, mediaSize: {width, height}}) => {
          const at = (d: number) => chart.timeScale().timeToCoordinate(((last + d) * 86400) as UTCTimestamp);
          const start = at(0), end = at(expiry.dte);
          if (start == null || end == null || end < 0 || start > width) return;
          ctx.save();
          ctx.font = font;
          ctx.fillStyle = accent;
          ctx.globalAlpha = 0.055;
          ctx.fillRect(start, 0, end-start, height);
          ctx.globalAlpha = 1;
          ctx.strokeStyle = accent;
          ctx.beginPath(); ctx.moveTo(end, 0); ctx.lineTo(end, height); ctx.stroke();
          ctx.textAlign = 'right';
          const move = expiry.straddlePct == null ? '' : '±' + pct(expiry.straddlePct, 2, false);
          ctx.fillText((end-start > 124 && move ? move + ' · ' : '') + day(expiry.label), end-4, 16);
          for (const price of bounds) {
            const y = candles.priceToCoordinate(price);
            if (y == null) continue;
            ctx.setLineDash([5, 3]);
            ctx.beginPath(); ctx.moveTo(start,y); ctx.lineTo(end,y); ctx.stroke();
            if (end-start > 58) {
              const text = num(price);
              const baseline = price === Math.min(...bounds) ? y+17 : y-5;
              ctx.textAlign = 'left';
              ctx.fillStyle = surface;
              ctx.fillRect(start+2, baseline-14, ctx.measureText(text).width+6, 17);
              ctx.fillStyle = accent;
              ctx.fillText(text, start+5, baseline);
            }
          }
          ctx.strokeStyle = eventColor;
          ctx.setLineDash([2, 4]);
          ctx.textAlign = 'center';
          const occupied: [number,number][][] = [[], []];
          for (const e of ordered) {
            const x = at(e.days);
            if (x == null || x < 0 || x > width) continue;
            ctx.globalAlpha = .45;
            ctx.beginPath(); ctx.moveTo(x, 22); ctx.lineTo(x,height-39); ctx.stroke();
            ctx.globalAlpha = 1;
            ctx.fillStyle = eventColor;
            ctx.fillRect(x-2,height-42,4,4);
            const label = e.kind === 'fed' ? 'Fed' : e.name.match(/\(([^)]+)\)/)?.[1] ?? e.name.replace('Balance de ', '');
            const half = ctx.measureText(label).width/2;
            const center = Math.min(width-half-3, x);
            const row = occupied.findIndex(lane => lane.every(([l,r]) => center+half < l || center-half > r));
            if (row >= 0 && center-half >= start) {
              ctx.fillStyle = surface;
              ctx.fillRect(center-half-2,height-19-row*18,half*2+4,17);
              ctx.fillStyle = ['fed','macro'].includes(e.kind) ? eventColor : ink;
              ctx.fillText(label,center,height-5-row*18);
              occupied[row].push([center-half-5,center+half+5]);
            }
          }
          ctx.restore();
        });
      },
    }),
  }] };
}
