import type { Level, PricePoint } from '../../../api/trade';
import type { DayMark } from '../../trade/layers';
import type { ChartEvent, LayerDef, Profile } from '../layers';
import type { Field } from '../outcome';

export interface ChartLeg { side: string; type: 'C' | 'P'; strike: number; days: number }
export type Tool = 'mano' | 'linea' | 'canal' | 'nivel' | 'zona' | 'fibo' | 'medir' | 'borrar';
/** Un punto del gráfico: día (negativo, ruedas hacia atrás; positivo, días corridos) y precio. Se guarda con la fecha para no correrse. */
export interface Spot { date: string; price: number }
export interface Drawing { id: string; kind: Exclude<Tool, 'mano' | 'borrar'>; a: Spot; b?: Spot; /** Sólo el canal: a cuántos dólares va la paralela. */ width?: number }
/** Cómo se mira: cuántas velas, cuánto se corrió hacia atrás y la escala vertical. */
export interface ChartView { bars: number; offset: number; zoom: number }

/** Todo lo que se dibuja. El gráfico no pide datos ni valúa: recibe esto y avisa lo que se arrastró. */
export interface ChartModel {
  bars: PricePoint[]; averages: Record<string, (number | null)[]>; spot: number; today: string;
  on: (layer: string) => boolean; panes: LayerDef[];
  band: (days: number) => number | null; expiries: { label: string; days: number }[]; horizon: number; selected: { label: string; days: number } | null;
  legs: ChartLeg[]; movable: boolean; exit: { days: number; max: number; movable: boolean } | null;
  field: Field | null; target: number | null; stop: number | null;
  ghosts: { id: string; n: number; legs: ChartLeg[] }[]; marks: DayMark[]; events: ChartEvent[]; levels: Level[];
  profile: Profile; drawings: Drawing[]; /** El dibujo elegido. */ picked: string | null; /** La rueda señalada desde el Chat o el calendario. */ pinned: string | null;
}
