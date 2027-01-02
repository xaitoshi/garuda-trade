import { useSyncExternalStore } from "react";

/** Indicators offered in the chart menu. `own` ones open a pane under the candles, the others draw over them. */
export const INDICATORS = [
  { id: "VOL", label: "Volume", own: false, params: [] },
  { id: "MA", label: "Moving average (10)", own: false, params: [10] },
  { id: "EMA", label: "EMA (20, 50)", own: false, params: [20, 50] },
  { id: "BOLL", label: "Bollinger Bands", own: false, params: [20, 2] },
  { id: "SAR", label: "Parabolic SAR", own: false, params: [2, 2, 20] },
  { id: "RSI", label: "RSI (14)", own: true, params: [14] },
  { id: "MACD", label: "MACD", own: true, params: [12, 26, 9] },
  { id: "KDJ", label: "Stochastic (KDJ)", own: true, params: [9, 3, 3] },
  { id: "CCI", label: "CCI (20)", own: true, params: [20] },
] as const;
export type IndicatorId = (typeof INDICATORS)[number]["id"];

/** Drawing tools: the chart library's names, and `rectangle`, which is ours. */
export const DRAW_TOOLS = [
  { id: "segment", label: "Trend line" },
  { id: "rayLine", label: "Ray" },
  { id: "horizontalStraightLine", label: "Horizontal line" },
  { id: "verticalStraightLine", label: "Vertical line" },
  { id: "parallelStraightLine", label: "Parallel channel" },
  { id: "fibonacciLine", label: "Fibonacci retracement" },
  { id: "rectangle", label: "Rectangle" },
  { id: "brush", label: "Brush" },
] as const;
export type DrawTool = (typeof DRAW_TOOLS)[number]["id"];

/** How the price is drawn. */
export const CHART_TYPES = [
  { id: "candle_solid", label: "Candles" },
  { id: "candle_up_stroke", label: "Hollow candles" },
  { id: "ohlc", label: "Bars" },
  { id: "area", label: "Line" },
] as const;
export type ChartType = (typeof CHART_TYPES)[number]["id"];
export const chartTypeFromStored = (raw: string | null | undefined): ChartType => CHART_TYPES.find((x) => x.id === raw)?.id ?? "candle_solid";

const KEY = "garuda.chartIndicators";
const TYPE_KEY = "garuda.chartType";
const MAGNET_KEY = "garuda.chartMagnet";
/** Panes under the candles: more would leave no room for the price. */
export const MAX_PANES = 2;
const DEFAULT: IndicatorId[] = ["VOL", "MA"];

export function indicatorsFromStored(raw: string | null | undefined): IndicatorId[] {
  try {
    const v = JSON.parse(raw ?? "null") as unknown;
    if (!Array.isArray(v)) return DEFAULT;
    return INDICATORS.map((x) => x.id).filter((id) => v.includes(id));
  } catch {
    return DEFAULT;
  }
}

/** Turns one on or off. A pane over the limit replaces the oldest pane. */
export function toggled(list: IndicatorId[], id: IndicatorId): IndicatorId[] {
  if (list.includes(id)) return list.filter((x) => x !== id);
  const own = (x: IndicatorId) => INDICATORS.find((i) => i.id === x)!.own;
  const panes = list.filter(own);
  const drop = own(id) && panes.length >= MAX_PANES ? panes[0] : undefined;
  return [...list.filter((x) => x !== drop), id];
}
export const paneCount = (list: IndicatorId[]): number => list.filter((x) => INDICATORS.find((i) => i.id === x)!.own).length;

const store = {
  get(key: string): string | null { try { return globalThis.localStorage?.getItem(key) ?? null; } catch { return null; } },
  set(key: string, v: string): void { try { globalThis.localStorage?.setItem(key, v); } catch { /* private mode */ } },
};
interface State { indicators: IndicatorId[]; drawing: boolean; type: ChartType; magnet: boolean; full: boolean }
let state: State | null = null;
const subs = new Set<() => void>();
const get = (): State => (state ??= { indicators: indicatorsFromStored(store.get(KEY)), drawing: false, type: chartTypeFromStored(store.get(TYPE_KEY)), magnet: store.get(MAGNET_KEY) === "1", full: false });
const put = (next: Partial<State>) => { state = { ...get(), ...next }; for (const f of subs) f(); };
export const toggleIndicator = (id: IndicatorId): void => { const indicators = toggled(get().indicators, id); store.set(KEY, JSON.stringify(indicators)); put({ indicators }); };
/** Phones hide the drawing tools until they are asked for. */
export const setDrawing = (drawing: boolean): void => put({ drawing });
export const setChartType = (type: ChartType): void => { store.set(TYPE_KEY, type); put({ type }); };
/** Drawing points stick to the nearest open, high, low or close. */
export const setMagnet = (magnet: boolean): void => { store.set(MAGNET_KEY, magnet ? "1" : "0"); put({ magnet }); };
/** The chart over the whole screen. */
export const setFull = (full: boolean): void => put({ full });
export const useChartTools = (): State => useSyncExternalStore((f) => { subs.add(f); return () => void subs.delete(f); }, get, get);

/** The bar under the crosshair and the one before it. */
export interface HoverBar { bar: { timestamp: number; open: number; high: number; low: number; close: number; volume?: number }; prevClose?: number }
let hover: HoverBar | null = null;
const hoverSubs = new Set<() => void>();
export const setHoverBar = (next: HoverBar | null): void => {
  if (next === hover || (next && hover && next.bar.timestamp === hover.bar.timestamp && next.bar.close === hover.bar.close)) return;
  hover = next;
  for (const f of hoverSubs) f();
};
const getHover = () => hover;
export const useHoverBar = (): HoverBar | null => useSyncExternalStore((f) => { hoverSubs.add(f); return () => void hoverSubs.delete(f); }, getHover, getHover);

export interface Drawing { name: DrawTool; points: { timestamp: number; value: number }[] }
const drawingsKey = (symbol: string) => `garuda.drawings.${symbol}`;

export function drawingsFromStored(raw: string | null | undefined): Drawing[] {
  try {
    const v = JSON.parse(raw ?? "null") as unknown;
    if (!Array.isArray(v)) return [];
    return (v as Drawing[]).filter((d) => DRAW_TOOLS.some((x) => x.id === d?.name) && Array.isArray(d.points) && d.points.length > 0 && d.points.every((p) => Number.isFinite(p?.timestamp) && Number.isFinite(p?.value)));
  } catch {
    return [];
  }
}
export const readDrawings = (symbol: string): Drawing[] => drawingsFromStored(store.get(drawingsKey(symbol)));
export const writeDrawings = (symbol: string, list: Drawing[]): void => store.set(drawingsKey(symbol), JSON.stringify(list.slice(-50)));
