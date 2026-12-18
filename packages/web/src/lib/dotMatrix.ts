/**
 * Geometry for the terminal LED chart.
 * The price scale matches the old pane: top 6% margin, bottom 22% reserved for volume,
 * so tags land where they did on lightweight-charts. Order prices stretch that scale.
 * The profit target, entry, and breach do not.
 */

export const BAR_PITCH = 10.6667;
export const PRICE_AXIS_W = 64;
export const TIME_AXIS_H = 26;
export const SCALE_TOP = 0.06;
export const SCALE_BOTTOM = 0.22;

export interface ChartView {
  /** Left edge in candle-index space. Fractional while panning. */
  from: number;
  /** Right edge in candle-index space. */
  to: number;
  /** Set when the trader has zoomed the price axis. Null keeps autoscale. */
  price: { min: number; max: number } | null;
}

export interface Plot {
  width: number;
  height: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  priceTop: number;
  priceBottom: number;
  volTop: number;
  volBottom: number;
}

export interface ViewMeta {
  key: string;
  first: number;
  count: number;
  fitted: boolean;
}

export function plotOf(width: number, height: number): Plot {
  const left = 0;
  const right = Math.max(0, width - PRICE_AXIS_W);
  const top = 0;
  const bottom = Math.max(0, height - TIME_AXIS_H);
  const h = Math.max(0, bottom - top);
  const priceTop = top + h * SCALE_TOP;
  const priceBottom = bottom - h * SCALE_BOTTOM;
  return {
    width,
    height,
    left,
    right,
    top,
    bottom,
    priceTop,
    priceBottom,
    volTop: Math.min(bottom - 4, priceBottom + 10),
    volBottom: Math.max(priceBottom + 14, bottom - 5),
  };
}

export function gridXs(plot: Pick<Plot, "left" | "right">, pitch = BAR_PITCH): number[] {
  const left = plot.left + 8;
  const right = plot.right - 4;
  if (!(right > left)) return [left];
  const xs: number[] = [];
  for (let x = left; x <= right + 0.01; x += pitch) xs.push(Number(x.toFixed(4)));
  return xs;
}

export function columnCount(plotWidth: number): number {
  return Math.max(2, gridXs({ left: 0, right: Math.max(40, plotWidth) }).length);
}

/** Latest candles, one per column, with a one-column pad so the live dot is not on the axis. */
export function initialView(candleCount: number, plotWidth: number): ChartView {
  const columns = columnCount(plotWidth);
  const span = columns - 1;
  const n = Math.max(candleCount, 1);
  const rightPad = 1;
  const to = n - 1 + rightPad;
  return { from: to - span, to, price: null };
}

export function shiftForPrepend(view: ChartView, added: number): ChartView {
  if (!(added > 0)) return view;
  return { ...view, from: view.from + added, to: view.to + added };
}

/** Keep the same candles on screen when a new bar opens and the trader is still on the live edge. */
export function followLive(view: ChartView, prevCount: number, nextCount: number): ChartView {
  if (nextCount <= prevCount) return view;
  const pinned = view.to >= prevCount - 1 + 0.5;
  if (!pinned) return view;
  const delta = nextCount - prevCount;
  return { ...view, from: view.from + delta, to: view.to + delta };
}

export function clampView(view: ChartView, candleCount: number): ChartView {
  const span = Math.max(1, view.to - view.from);
  let from = view.from;
  let to = view.to;
  const n = Math.max(candleCount, 1);
  const maxTo = n - 1 + span * 0.7;
  const minFrom = 1 - span;
  if (to - from !== span) to = from + span;
  if (from < minFrom) {
    to += minFrom - from;
    from = minFrom;
  }
  if (to > maxTo) {
    from -= to - maxTo;
    to = maxTo;
  }
  if (from < minFrom) from = minFrom;
  return { ...view, from, to };
}

export function panIndex(view: ChartView, dIndex: number, candleCount: number): ChartView {
  return clampView({ ...view, from: view.from + dIndex, to: view.to + dIndex }, candleCount);
}

/** `factor` > 1 zooms in. The anchor index stays under the cursor. Price lock is left alone. */
export function zoomIndex(view: ChartView, anchor: number, factor: number, candleCount: number, plotWidth: number): ChartView {
  const columns = columnCount(plotWidth);
  const cur = Math.max(1e-6, view.to - view.from);
  const minSpan = Math.min(12, Math.max(4, columns / 4));
  const maxSpan = Math.max(cur, candleCount + columns);
  const span = Math.min(maxSpan, Math.max(minSpan, cur / (factor > 0 ? factor : 1)));
  const ratio = (anchor - view.from) / cur;
  const from = anchor - ratio * span;
  return clampView({ ...view, from, to: from + span }, candleCount);
}

export function zoomPrice(range: { min: number; max: number }, anchor: number, factor: number): { min: number; max: number } {
  const cur = range.max - range.min || Math.abs(range.min) * 0.01 || 1;
  const safe = factor > 0 ? factor : 1;
  const span = Math.min(cur * 40, Math.max(cur * 0.05, cur / safe));
  const min = anchor - (anchor - range.min) * (span / cur);
  return { min, max: min + span };
}

/** Drag down on the axis zooms out, around the centre of the locked range. */
export function zoomPriceByDrag(range: { min: number; max: number }, dyPx: number): { min: number; max: number } {
  const mid = (range.min + range.max) / 2;
  return zoomPrice(range, mid, Math.exp(-dyPx * 0.008));
}

export function autoscalePrice(
  candles: { high: number; low: number }[],
  from: number,
  to: number,
  orderPrices: number[],
): { min: number; max: number } | null {
  let min = Infinity;
  let max = -Infinity;
  const i0 = Math.max(0, Math.floor(from));
  const i1 = Math.min(candles.length - 1, Math.ceil(to));
  for (let i = i0; i <= i1; i++) {
    const c = candles[i];
    if (!c) continue;
    if (Number.isFinite(c.low) && c.low < min) min = c.low;
    if (Number.isFinite(c.high) && c.high > max) max = c.high;
  }
  for (const p of orderPrices) {
    if (Number.isFinite(p) && p > 0) {
      if (p < min) min = p;
      if (p > max) max = p;
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  if (max - min < 1e-9) {
    const pad = Math.abs(min) * 0.01 || 1;
    return { min: min - pad, max: max + pad };
  }
  const pad = (max - min) * 0.06;
  return { min: min - pad, max: max + pad };
}

export function priceToY(price: number, range: { min: number; max: number }, plot: Plot): number {
  const span = range.max - range.min || 1;
  const t = (price - range.min) / span;
  return plot.priceBottom - t * (plot.priceBottom - plot.priceTop);
}

export function yToPrice(y: number, range: { min: number; max: number }, plot: Plot): number {
  const span = range.max - range.min || 1;
  const height = plot.priceBottom - plot.priceTop || 1;
  const t = (plot.priceBottom - y) / height;
  return range.min + t * span;
}

export function indexToX(index: number, view: ChartView, plot: Plot): number {
  const cols = gridXs(plot);
  const n = cols.length;
  const first = cols[0] ?? plot.left;
  const second = cols[1] ?? first + BAR_PITCH;
  const step = second - first || BAR_PITCH;
  if (n < 2) return first;
  const span = view.to - view.from || 1;
  const f = ((index - view.from) / span) * (n - 1);
  if (f <= 0) return first + f * step;
  if (f >= n - 1) return (cols[n - 1] ?? first) + (f - (n - 1)) * step;
  const i = Math.floor(f);
  const a = cols[i] ?? first;
  const b = cols[i + 1] ?? a + step;
  return a + (f - i) * (b - a);
}

export function xToIndex(x: number, view: ChartView, plot: Plot): number {
  const cols = gridXs(plot);
  const first = cols[0] ?? plot.left;
  const second = cols[1] ?? first + BAR_PITCH;
  const step = second - first || BAR_PITCH;
  const n = Math.max(2, cols.length);
  const span = view.to - view.from || 1;
  const f = (x - first) / step;
  return view.from + (f / (n - 1)) * span;
}

export function needsHistory(view: ChartView): boolean {
  return view.from < 10;
}

export function reduceView(
  meta: ViewMeta,
  view: ChartView,
  next: { key: string; times: number[]; plotWidth: number },
): { meta: ViewMeta; view: ChartView } {
  const count = next.times.length;
  const first = next.times[0] ?? 0;
  if (count === 0) {
    const same = meta.key === next.key;
    return { meta: { key: next.key, first: 0, count: 0, fitted: same && meta.fitted }, view: same ? view : { from: 0, to: 20, price: null } };
  }
  if (!meta.fitted || meta.key !== next.key) {
    if (next.plotWidth < 2) return { meta, view };
    return { meta: { key: next.key, first, count, fitted: true }, view: initialView(count, next.plotWidth) };
  }
  if (meta.count > 0 && first < meta.first) {
    let added = 0;
    for (const t of next.times) {
      if (t >= meta.first) break;
      added += 1;
    }
    return { meta: { key: next.key, first, count, fitted: true }, view: shiftForPrepend(view, added) };
  }
  if (count !== meta.count) {
    return { meta: { key: next.key, first, count, fitted: true }, view: followLive(view, meta.count, count) };
  }
  return { meta: { key: next.key, first, count, fitted: true }, view };
}

export function priceTicks(range: { min: number; max: number }, slots = 6): number[] {
  const span = range.max - range.min;
  if (!(span > 0) || !Number.isFinite(span)) return [];
  const raw = span / Math.max(2, slots);
  const pow = 10 ** Math.floor(Math.log10(raw));
  const n = raw / pow;
  const nice = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  const step = nice * pow;
  if (!(step > 0)) return [];
  const decimals = Math.min(8, Math.max(0, -Math.floor(Math.log10(step)) + 1));
  const out: number[] = [];
  const start = Math.ceil((range.min + step * 1e-6) / step) * step;
  for (let p = start; p <= range.max + step * 1e-6 && out.length < 16; p += step) {
    const rounded = Number(p.toFixed(decimals));
    if (rounded > range.min && rounded < range.max) out.push(rounded);
  }
  return out;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export function formatHoverTime(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()] ?? ""}  ${hh}:${mm}`;
}

export function axisLabels(candles: { time: number }[], from: number, to: number): { index: number; text: string }[] {
  const n = candles.length;
  const i0 = Math.max(0, Math.ceil(from));
  const i1 = Math.min(n - 1, Math.floor(to - 0.01));
  if (i1 < i0) return [];
  const t0 = candles[i0]?.time ?? 0;
  const t1 = candles[i1]?.time ?? t0;
  const span = t1 - t0;
  const byDay = span > 2 * 86_400_000;
  const step = Math.max(1, Math.round((i1 - i0) / 6));
  const out: { index: number; text: string }[] = [];
  let last = "";
  for (let i = i0; i <= i1; i += step) {
    const time = candles[i]?.time;
    if (time === undefined) continue;
    const d = new Date(time);
    const text = byDay
      ? String(d.getUTCDate())
      : `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
    if (text === last) continue;
    last = text;
    out.push({ index: i, text });
  }
  return out;
}
