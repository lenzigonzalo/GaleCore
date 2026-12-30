import { cssToken } from '../../../utils/cssToken';

const TOKENS = { canvas: '--canvas', surface: '--surface', elevated: '--elevated', line: '--separator', t1: '--text-1', t2: '--text-2', t3: '--text-3', act: '--interaction', ink: '--interaction-ink', pos: '--positive', neg: '--negative', warn: '--warning', info: '--info', call: '--series-1', put: '--series-2', s3: '--series-3' } as const;
export type Colors = Record<keyof typeof TOKENS, string>;
export const readColors = (el: Element): Colors => Object.fromEntries(Object.entries(TOKENS).map(([k, token]) => [k, cssToken(el, token, '#888888')])) as Colors;
/** Un color `#rrggbb` con transparencia. */
export function alpha(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return /^#[0-9a-f]{6}$/i.test(hex) ? `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})` : hex;
}

const SANS = '"DM Sans","Segoe UI",sans-serif', DIGITS = 'Inter,"DM Sans","Segoe UI",sans-serif';
export const FONT = { label: `600 12px ${SANS}`, axis: `500 12px ${DIGITS}`, pill: `700 12px ${DIGITS}`, price: `700 13px ${DIGITS}`, mark: (size: number) => `800 ${size}px ${SANS}` };
export interface Box { x: number; y: number; w: number; h: number }
export const inside = (b: Box | null | undefined, x: number, y: number) => !!b && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;

/** Los trazos que se repiten en todo el gráfico. */
export class Ink {
  constructor(readonly g: CanvasRenderingContext2D, readonly c: Colors) {}
  line(x1: number, y1: number, x2: number, y2: number, color: string, width = 1, dash: number[] = []) {
    const { g } = this;
    g.beginPath(); g.setLineDash(dash); g.moveTo(x1, y1); g.lineTo(x2, y2); g.strokeStyle = color; g.lineWidth = width; g.stroke(); g.setLineDash([]);
  }
  path(points: [number, number][], color: string, width = 1.6) {
    const { g } = this;
    if (points.length < 2) return;
    g.beginPath(); points.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.strokeStyle = color; g.lineWidth = width; g.lineJoin = 'round'; g.stroke();
  }
  text(text: string, x: number, y: number, color: string, align: CanvasTextAlign = 'left', font = FONT.label) {
    const { g } = this;
    g.font = font; g.fillStyle = color; g.textAlign = align; g.textBaseline = 'middle'; g.fillText(text, x, y);
  }
  width(text: string, font = FONT.pill) { this.g.font = font; return this.g.measureText(text).width; }
  /** Un rótulo con fondo, centrado en `y`. Devuelve dónde quedó, para poder agarrarlo. */
  pill(text: string, x: number, y: number, fill: string, color: string, align: 'left' | 'center' | 'right' = 'left', border?: string): Box {
    const { g } = this, w = this.width(text) + 14, left = align === 'right' ? x - w : align === 'center' ? x - w / 2 : x;
    this.round(left, y - 10, w, 20, 5); g.fillStyle = fill; g.fill();
    if (border) { g.strokeStyle = border; g.lineWidth = 1.3; g.stroke(); }
    this.text(text, left + w / 2, y + .5, color, 'center', FONT.pill);
    return { x: left, y: y - 10, w, h: 20 };
  }
  round(x: number, y: number, w: number, h: number, r: number) { this.g.beginPath(); this.g.roundRect(x, y, w, h, r); }
  /** Dibuja sin salirse de un rectángulo. */
  clip(x: number, y: number, w: number, h: number, draw: () => void) { const { g } = this; g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip(); draw(); g.restore(); }
}
