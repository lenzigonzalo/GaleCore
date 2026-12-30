import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { day, num } from '../../trade/format';
import { addDays, nearestExit } from '../dates';
import { besideDrawing, dragged, drawing, drawingAt, Grab, grabPicked, Point } from './drawings';
import { Box, FONT, inside, Ink, readColors } from './ink';
import { background, candles, cone, coneLabels, eventLane, eventLines, levels, marks, spotTag, timeAxis } from './market';
import type { ChartModel, ChartView, Drawing, Tool } from './model';
import { panes } from './panes';
import { makeScale, Scale } from './scale';
import { strikeColumns } from './strikes';
import { exitLine, ghosts, Heat, heatMap, hoverResult, legs, LegTag, makeHeat, rules } from './trade';

type Drag = { kind: 'leg'; i: number; grab: number } | { kind: 'exit'; grab: number } | { kind: 'pan'; x: number; offset: number; moved: boolean } | { kind: 'zoom'; y: number; zoom: number } | { kind: 'draw'; d: Drawing; from: Point } | { kind: 'edit'; grab: Grab; from: Point; now: Drawing };
/** Lo que se puede agarrar, tal como quedó dibujado. */
interface Hits { tags: LegTag[]; exit: Box | null; ghosts: { id: string; box: Box }[]; events: { box: Box; text: string }[] }

export interface ChartActions {
  onView: (v: ChartView) => void; onLeg: (i: number, price: number) => void; onExit: (days: number) => void; onSettled: () => void; onCancel: () => void;
  onGhost: (id: string) => void; onPrice: (at: Point, price: number) => void; onCandle: (date: string) => void; onDrawings: (d: Drawing[]) => void; /** Elegir un dibujo, o ninguno. */ onPick: (id: string | null) => void; onToolDone: () => void;
}
const MIN_BARS = 15, MAX_BARS = 400, HINT = 'SPY. Flechas para mover el cursor, Enter para comprar o vender en ese precio, Alt y flechas para correr la salida.';

/** El gráfico: pasado, hoy y futuro en un solo lugar. Canvas propio: el futuro va en días corridos y el pasado en ruedas, y las patas se arrastran. */
export function TerminalChart({ model, view, tool, sessions, ...act }: ChartActions & { model: ChartModel; view: ChartView; tool: Tool; sessions: number[] }) {
  const canvas = useRef<HTMLCanvasElement>(null), [size, setSize] = useState({ w: 0, h: 0 }), [cursor, setCursor] = useState<Point | null>(null), [drag, setDrag] = useState<Drag | null>(null), [readout, setReadout] = useState<React.ReactNode>(null), [beside, setBeside] = useState<Point | null>(null);
  const scale = useRef<Scale | null>(null), hits = useRef<Hits>({ tags: [], exit: null, ghosts: [], events: [] }), heat = useRef<Heat | null>(null);

  useLayoutEffect(() => {
    const box = canvas.current!.parentElement!, read = () => setSize({ w: box.clientWidth, h: box.clientHeight });
    read(); if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(read); watch.observe(box); return () => watch.disconnect();
  }, []);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const el = canvas.current, g = el?.getContext('2d'); if (!el || !g || size.w < 200 || size.h < 160) return;
      const ratio = window.devicePixelRatio || 1; el.width = Math.round(size.w * ratio); el.height = Math.round(size.h * ratio); g.setTransform(ratio, 0, 0, ratio, 0, 0);
      const s = makeScale(size.w, size.h, model, view), ink = new Ink(g, readColors(el)); scale.current = s;
      const over = cursor && !drag ? legAt(s, hits.current, model, cursor) : null;
      hits.current = paint(ink, s, model, drag, cursor, drag?.kind === 'leg' ? drag.i : over, heat);
      setReadout(read(s, model, cursor));
      const own = drag ? null : model.drawings.find(d => d.id === model.picked), at = own ? besideDrawing(s, own) : null; setBeside(b => b?.x === at?.x && b?.y === at?.y ? b : at);
    });
    return () => cancelAnimationFrame(frame);
  }, [model, view, size, cursor, drag]);

  // La rueda del mouse achica o agranda la ventana de tiempo. Se escucha a mano para poder frenar el desplazamiento de la página.
  const wheel = useRef<(e: WheelEvent) => void>(() => undefined);
  wheel.current = e => { e.preventDefault(); act.onView({ ...view, bars: Math.max(MIN_BARS, Math.min(MAX_BARS, model.bars.length - 2, Math.round(view.bars * (e.deltaY > 0 ? 1.12 : .89)))) }); };
  useEffect(() => { const el = canvas.current!, on = (e: WheelEvent) => wheel.current(e); el.addEventListener('wheel', on, { passive: false }); return () => el.removeEventListener('wheel', on); }, []);

  const point = (e: React.PointerEvent | React.MouseEvent): Point => { const r = canvas.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const s = scale.current, p = point(e); if (!s || e.button) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    if (p.x > s.right) { if (p.x < s.right + 18 && p.y < s.bottom && cursor) act.onPrice({ x: e.clientX, y: e.clientY }, s.price(p.y)); else setDrag({ kind: 'zoom', y: p.y, zoom: view.zoom }); return; }
    if (tool === 'borrar') { const hit = drawingAt(s, model.drawings, p); if (hit) { act.onDrawings(model.drawings.filter(d => d !== hit.d)); act.onPick(null); } return; }
    if (tool !== 'mano') {
      const d: Drawing = { id: Date.now().toString(36), kind: tool, a: s.spot(p.x, p.y) };
      if (tool === 'nivel') { act.onDrawings([...model.drawings, d]); act.onPick(d.id); act.onToolDone(); } else { act.onPick(null); setDrag({ kind: 'draw', d, from: p }); }
      return;
    }
    const edit = (grab: Grab) => { act.onPick(grab.d.id); setDrag({ kind: 'edit', grab, from: p, now: grab.d }); }, inPlot = p.x < s.plot && p.y < s.bottom, own = inPlot ? grabPicked(s, model.drawings, model.picked, p) : null;
    if (own && own.part !== 'todo') { edit(own); return; }
    const leg = legAt(s, hits.current, model, p);
    if (leg != null) { setDrag({ kind: 'leg', i: leg, grab: p.y - s.y(model.legs[leg].strike) }); return; }
    if (model.exit?.movable && onExit(s, hits.current, model, p)) { setDrag({ kind: 'exit', grab: p.x - s.x(model.exit.days) }); return; }
    const ghost = hits.current.ghosts.find(z => inside(z.box, p.x, p.y)); if (ghost) { act.onGhost(ghost.id); return; }
    const other = own ?? (inPlot ? drawingAt(s, model.drawings, p) : null); if (other) { edit(other); return; }
    setDrag({ kind: 'pan', x: p.x, offset: view.offset, moved: false });
  };
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const s = scale.current, p = point(e); setCursor(p); if (!s || !drag) return;
    if (drag.kind === 'leg') act.onLeg(drag.i, s.price(p.y - drag.grab));
    if (drag.kind === 'exit' && model.exit) act.onExit(nearestExit(s.t(p.x - drag.grab), model.exit.max, sessions, model.today));
    if (drag.kind === 'draw') setDrag({ ...drag, d: { ...drag.d, b: s.spot(p.x, p.y), ...(drag.d.kind === 'canal' ? { width: (s.hi - s.lo) * .08 } : {}) } });
    if (drag.kind === 'edit') setDrag({ ...drag, now: dragged(s, drag.grab, drag.from, p) });
    if (drag.kind === 'zoom') act.onView({ ...view, zoom: Math.max(.35, Math.min(3, drag.zoom * Math.exp((p.y - drag.y) / 220))) });
    if (drag.kind === 'pan') { const moved = drag.moved || Math.abs(p.x - drag.x) > 4; if (moved) { if (!drag.moved) setDrag({ ...drag, moved }); act.onView({ ...view, offset: Math.max(0, Math.min(model.bars.length - view.bars - 5, drag.offset + (p.x - drag.x) / s.barWidth)) }); } }
  };
  const up = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const s = scale.current, d = drag; setDrag(null); if (!s || !d) return;
    if (d.kind === 'leg' || d.kind === 'exit') act.onSettled();
    // Un toque sin arrastrar no deja un dibujo de tamaño cero: la herramienta sigue elegida.
    if (d.kind === 'draw') { const p = point(e); if (!d.d.b || Math.hypot(p.x - d.from.x, p.y - d.from.y) < 6) return; if (d.d.kind !== 'medir') { act.onDrawings([...model.drawings, d.d]); act.onPick(d.d.id); } act.onToolDone(); }
    if (d.kind === 'edit') { const p = point(e); if (Math.hypot(p.x - d.from.x, p.y - d.from.y) > 3) act.onDrawings(model.drawings.map(x => x.id === d.now.id ? d.now : x)); }
    // Con un dibujo elegido, tocar afuera sólo lo suelta.
    if (d.kind === 'pan' && !d.moved && model.picked) { act.onPick(null); return; }
    // Un toque sin arrastrar sobre una vela abre lo que se sabe de ese día.
    if (d.kind === 'pan' && !d.moved) { const p = point(e), i = Math.round(s.last + s.t(p.x)); if (p.x < s.today + s.barWidth / 2 && p.y > s.top && p.y < s.bottom && model.bars[i]) act.onCandle(model.bars[i].t); }
  };
  const cancel = () => { if (drag?.kind === 'leg' || drag?.kind === 'exit') act.onCancel(); if (drag?.kind === 'pan') act.onView({ ...view, offset: drag.offset }); if (drag?.kind === 'zoom') act.onView({ ...view, zoom: drag.zoom }); setDrag(null); };
  const key = (e: React.KeyboardEvent) => {
    const s = scale.current; if (!s) return;
    if (e.key === 'Escape' && drag) { e.preventDefault(); e.stopPropagation(); cancel(); return; }
    const dx = Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft'), dy = Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp'); if (!dx && !dy && e.key !== 'Enter') return;
    e.preventDefault();
    if (e.altKey && dx && model.exit?.movable) { const now = model.exit.days, next = sessions.filter(d => dx > 0 ? d > now : d < now).sort((a, b) => (a - b) * dx)[0] ?? now + dx; act.onExit(nearestExit(next, model.exit.max, sessions, model.today)); act.onSettled(); return; }
    const c = cursor ?? { x: s.today, y: s.y(model.spot) }, next = { x: Math.max(1, Math.min(s.right - 1, s.x(s.t(c.x) + dx))), y: Math.max(s.top, Math.min(s.bottom - 1, s.y(s.price(c.y) - dy))) }; setCursor(next);
    if (e.key === 'Enter') { const r = canvas.current!.getBoundingClientRect(); act.onPrice({ x: r.left + next.x, y: r.top + next.y }, s.price(next.y)); }
  };
  const under = (sc: Scale, p: Point) => { if (p.x >= sc.plot || p.y >= sc.bottom) return ''; const own = grabPicked(sc, model.drawings, model.picked, p); return own && own.part !== 'todo' ? 'punta' : own || drawingAt(sc, model.drawings, p) ? 'dibujo' : ''; };
  const s = scale.current, style = !s || !cursor ? 'default' : drag?.kind === 'pan' && drag.moved ? 'grabbing' : cursor.x > s.right ? (cursor.x < s.right + 18 ? 'pointer' : 'ns-resize') : tool !== 'mano' ? 'crosshair' : drag?.kind === 'edit' || under(s, cursor) === 'punta' ? 'grab' : legAt(s, hits.current, model, cursor) != null ? 'ns-resize' : model.exit?.movable && onExit(s, hits.current, model, cursor) ? 'ew-resize' : hits.current.ghosts.some(z => inside(z.box, cursor.x, cursor.y)) ? 'pointer' : under(s, cursor) ? 'move' : 'default';
  const event = cursor && hits.current.events.find(z => inside(z.box, cursor.x, cursor.y));
  return <><canvas ref={canvas} className="tm-canvas" tabIndex={0} role="img" aria-label={HINT} style={{ cursor: style }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel} onPointerLeave={() => { if (!drag) setCursor(null); }}
    onKeyDown={key} onBlur={() => setCursor(null)} onDoubleClick={() => act.onView({ ...view, offset: 0, zoom: 1 })} onContextMenu={e => { e.preventDefault(); const p = point(e); if (scale.current && p.y < scale.current.bottom) act.onPrice({ x: e.clientX, y: e.clientY }, scale.current.price(p.y)); }}/>
    {beside && <button type="button" className="tm-icon tm-undraw" style={{ left: beside.x, top: beside.y }} aria-label="Borrar este dibujo" title="Borrar este dibujo (Supr)" onClick={() => { act.onDrawings(model.drawings.filter(d => d.id !== model.picked)); act.onPick(null); }}><Trash2 size={16}/></button>}
    <p className="tm-readout">{event ? event.text : readout}</p></>;
}

/** La pata bajo el puntero: primero su rótulo, después su línea. */
function legAt(s: Scale, h: Hits, m: ChartModel, p: Point): number | null {
  if (!m.movable || p.x < s.today || p.x > s.plot || p.y < s.top) return null;
  const tag = h.tags.find(t => inside(t.box, p.x, p.y)); if (tag) return tag.i;
  const line = m.legs.findIndex(l => Math.abs(s.y(l.strike) - p.y) < 6 && p.x <= s.x(l.days)); return line < 0 ? null : line;
}
const onExit = (s: Scale, h: Hits, m: ChartModel, p: Point) => !!m.exit && p.x < s.plot && p.y < s.bottom && (inside(h.exit, p.x, p.y) || Math.abs(s.x(m.exit.days) - p.x) < 7);

function paint(ink: Ink, s: Scale, m: ChartModel, drag: Drag | null, cursor: Point | null, active: number | null, cache: React.MutableRefObject<Heat | null>): Hits {
  const { g, c } = ink; g.clearRect(0, 0, s.w, s.h); background(ink, s, m);
  const field = m.legs.length ? m.field : null, map = field && s.today < s.plot ? cache.current = makeHeat(field, s, field.days, cache.current) : null, mapped = !!map && m.on('mapa');
  let tags: LegTag[] = [], ideas: Hits['ghosts'] = [], exit: Box | null = null;
  ink.clip(0, 0, s.plot, s.bottom, () => {
    if (mapped) heatMap(ink, s, map!);
    if (m.on('cono')) cone(ink, s, m, !mapped);
    levels(ink, s, m); candles(ink, s, m); marks(ink, s, m); eventLines(ink, s, m); exit = exitLine(ink, s, m); ink.line(s.today, 0, s.today, s.bottom, 'rgba(244,245,247,.35)');
    [...m.drawings.map(d => drag?.kind === 'edit' && drag.now.id === d.id ? drag.now : d), ...(drag?.kind === 'draw' ? [drag.d] : [])].forEach(d => drawing(ink, s, d, d.id === m.picked));
    ideas = ghosts(ink, s, m); tags = legs(ink, s, m, active);
  });
  const events = eventLane(ink, s, m); if (m.on('cono')) coneLabels(ink, s, m);
  panes(ink, s, m); spotTag(ink, s, m); timeAxis(ink, s, m);
  const busy = tags.map(t => t.box); if (map) rules(ink, s, m, map, busy);
  strikeColumns(ink, s, m);
  if (cursor && !(drag?.kind === 'pan') && cursor.x < s.plot && cursor.y >= s.top && cursor.y < s.bottom) crosshair(ink, s, m, cursor, busy, !!drag);
  return { tags, exit, ghosts: ideas, events };
  function crosshair(k: Ink, sc: Scale, mo: ChartModel, p: Point, taken: Box[], dragging: boolean) {
    const guide = 'rgba(187,195,206,.35)', t = sc.t(p.x), i = Math.round(sc.last + t);
    k.line(p.x, 0, p.x, sc.floor, guide, 1, [4, 4]); k.line(0, p.y, sc.right, p.y, guide, 1, [4, 4]);
    g.fillStyle = c.elevated; k.round(sc.right + 1, p.y - 11, 60, 22, 4); g.fill(); g.strokeStyle = c.act; g.lineWidth = 1; g.stroke();
    k.text('+', sc.right + 9, p.y, c.act, 'center', FONT.price); k.text(num(sc.price(p.y), 1), sc.right + 37, p.y + .5, c.t1, 'center', FONT.pill);
    const date = t > 0 ? addDays(mo.today, Math.round(t)) : mo.bars[i]?.t; if (date) k.pill(day(date), Math.max(30, p.x), sc.floor + 12, c.elevated, c.t1, 'center');
    if (!dragging) hoverResult(k, sc, mo, p.x, p.y, taken);
  }
}

/** Arriba a la izquierda: la vela señalada o el rango en ese día. */
function read(s: Scale, m: ChartModel, p: Point | null): React.ReactNode {
  const t = p ? s.t(p.x) : 0, reach = p && t > .5 && t <= m.horizon && m.on('cono') ? m.band(Math.round(t)) : null;
  if (reach != null && p!.y < s.bottom) return `${day(addDays(m.today, Math.round(t)))} · Rango ${num(m.spot - reach)} – ${num(m.spot + reach)} · ±${num(reach / m.spot * 100, 1)} %`;
  const i = p && t <= 0 ? Math.max(0, Math.min(s.last, Math.round(s.last + t))) : s.last, b = m.bars[i], before = m.bars[i - 1], change = before ? (b.c / before.c - 1) * 100 : null;
  return <>{day(b.t)} · A {num(b.o)} · Mx {num(b.h)} · Mn {num(b.l)} · C <b className={change == null ? '' : change < 0 ? 'neg' : 'pos'}>{num(b.c)} {num(change, 2, true)} %</b></>;
}
