import { describe, expect, it } from "vitest";
import {
  autoscalePrice,
  axisLabels,
  clampView,
  columnCount,
  followLive,
  formatHoverTime,
  gridXs,
  indexToX,
  initialView,
  needsHistory,
  panIndex,
  plotOf,
  priceTicks,
  priceToY,
  reduceView,
  shiftForPrepend,
  xToIndex,
  yToPrice,
  zoomIndex,
  zoomPrice,
  type ChartView,
  type ViewMeta,
} from "../src/lib/dotMatrix";

const emptyMeta = (): ViewMeta => ({ key: "", first: 0, count: 0, fitted: false });

describe("dot matrix chart geometry", () => {
  it("maps a price through the candle scale and back", () => {
    const plot = plotOf(1000, 500);
    const range = { min: 70_000, max: 82_000 };
    expect(priceToY(range.max, range, plot)).toBeCloseTo(plot.priceTop, 4);
    expect(priceToY(range.min, range, plot)).toBeCloseTo(plot.priceBottom, 4);
    for (const p of [70_000, 76_000, 78_485.23, 82_000]) {
      expect(yToPrice(priceToY(p, range, plot), range, plot)).toBeCloseTo(p, 4);
    }
  });

  it("keeps dot columns on a constant pitch inside the plot", () => {
    const plot = plotOf(1100, 640);
    const xs = gridXs(plot);
    expect(xs.length).toBeGreaterThan(20);
    const step = (xs[1] ?? 0) - (xs[0] ?? 0);
    for (let i = 1; i < xs.length; i++) expect((xs[i] ?? 0) - (xs[i - 1] ?? 0)).toBeCloseTo(step, 3);
    expect(xs[0]).toBeGreaterThanOrEqual(plot.left);
    expect(xs[xs.length - 1] ?? 0).toBeLessThanOrEqual(plot.right);
  });

  it("seats the latest candle on a grid column", () => {
    const plot = plotOf(1000, 500);
    const width = plot.right - plot.left;
    const view = initialView(200, width);
    const x = indexToX(199, view, plot);
    const cols = gridXs(plot);
    const nearest = cols.reduce((best, x0) => (Math.abs(x0 - x) < Math.abs(best - x) ? x0 : best), cols[0] ?? 0);
    expect(Math.abs(nearest - x)).toBeLessThan(0.6);
    expect(clampView(view, 200)).toEqual(view);
    expect(xToIndex(indexToX(140, view, plot), view, plot)).toBeCloseTo(140, 3);
  });

  it("stretches the scale for resting orders and ignores a far guide", () => {
    const candles = [
      { high: 110, low: 100 },
      { high: 108, low: 102 },
    ];
    const range = autoscalePrice(candles, 0, 2, [130]);
    expect(range).not.toBeNull();
    expect(range!.min).toBeLessThan(100);
    expect(range!.max).toBeGreaterThan(130);
    // A profit target at 500 is not an input. The same candles plus the order stay under 200.
    expect(range!.max).toBeLessThan(200);
    expect(autoscalePrice([], 0, 1, [])).toBeNull();
  });

  it("keeps a pinned window on a new candle and a scrolled window where it is", () => {
    const pinned: ChartView = { from: 80, to: 160, price: null };
    expect(followLive(pinned, 160, 161)).toEqual({ from: 81, to: 161, price: null });
    const away: ChartView = { from: 10, to: 40, price: { min: 1, max: 2 } };
    expect(followLive(away, 160, 161)).toEqual(away);
  });

  it("shifts the window when older bars are prepended", () => {
    const view: ChartView = { from: 20, to: 80, price: { min: 5, max: 9 } };
    expect(shiftForPrepend(view, 50)).toEqual({ from: 70, to: 130, price: view.price });
  });

  it("zooms time around the cursor without clearing a price lock", () => {
    const view: ChartView = { from: 0, to: 100, price: { min: 10, max: 20 } };
    const zoomed = zoomIndex(view, 80, 2, 200, 800);
    expect(zoomed.price).toEqual(view.price);
    expect(zoomed.to - zoomed.from).toBeLessThan(100);
    const before = (80 - view.from) / (view.to - view.from);
    const after = (80 - zoomed.from) / (zoomed.to - zoomed.from);
    expect(after).toBeCloseTo(before, 4);
    expect(panIndex(view, -5, 200).price).toEqual(view.price);
  });

  it("zooms price around the anchor", () => {
    const range = { min: 100, max: 200 };
    const next = zoomPrice(range, 160, 2);
    expect(next.max - next.min).toBeCloseTo(50, 4);
    const t0 = (160 - range.min) / (range.max - range.min);
    const t1 = (160 - next.min) / (next.max - next.min);
    expect(t1).toBeCloseTo(t0, 4);
  });

  it("fits on a new symbol, follows a live bar, and prepends history", () => {
    const times = Array.from({ length: 40 }, (_, i) => 1_000 + i * 60_000);
    const fit = reduceView(emptyMeta(), { from: 0, to: 20, price: null }, { key: "BTC:1h", times, plotWidth: 800 });
    expect(fit.meta.fitted).toBe(true);
    expect(fit.view.price).toBeNull();
    expect(fit.view.to).toBeGreaterThan(fit.view.from);

    const tick = reduceView(fit.meta, fit.view, { key: "BTC:1h", times, plotWidth: 800 });
    expect(tick.view).toBe(fit.view);

    const grown = [...times, times[times.length - 1]! + 60_000];
    const followed = reduceView(fit.meta, fit.view, { key: "BTC:1h", times: grown, plotWidth: 800 });
    expect(followed.view.from).toBeCloseTo(fit.view.from + 1, 4);
    expect(followed.view.to).toBeCloseTo(fit.view.to + 1, 4);

    const older = [times[0]! - 60_000, times[0]! - 30_000, ...times];
    const prepended = reduceView(fit.meta, fit.view, { key: "BTC:1h", times: older, plotWidth: 800 });
    expect(prepended.view.from).toBeCloseTo(fit.view.from + 2, 4);
    expect(prepended.view.to).toBeCloseTo(fit.view.to + 2, 4);

    const locked = { ...fit.view, price: { min: 1, max: 3 } };
    const nextKey = reduceView({ ...fit.meta, fitted: true }, locked, { key: "ETH:5m", times, plotWidth: 800 });
    expect(nextKey.view.price).toBeNull();
    expect(nextKey.meta.key).toBe("ETH:5m");
  });

  it("waits for a real pane before the first fit", () => {
    const times = [1, 2, 3];
    const held = reduceView(emptyMeta(), { from: 0, to: 20, price: null }, { key: "SOL:1h", times, plotWidth: 0 });
    expect(held.meta.fitted).toBe(false);
    expect(held.view).toEqual({ from: 0, to: 20, price: null });
  });

  it("asks for history only near the oldest bars", () => {
    expect(needsHistory({ from: 4, to: 40, price: null })).toBe(true);
    expect(needsHistory({ from: 12, to: 80, price: null })).toBe(false);
    expect(columnCount(800)).toBeGreaterThan(10);
  });

  it("labels days across a week and hours inside one session", () => {
    const day = 86_400_000;
    const start = Date.UTC(2026, 11, 14);
    const days = Array.from({ length: 8 }, (_, i) => ({ time: start + i * day }));
    const labels = axisLabels(days, 0, 8);
    expect(labels.map((l) => l.text)).toContain("14");
    expect(labels.map((l) => l.text)).toContain("18");
    const hours = Array.from({ length: 6 }, (_, i) => ({ time: start + i * 3_600_000 }));
    expect(axisLabels(hours, 0, 6).map((l) => l.text)).toContain("00:00");
    expect(formatHoverTime(Date.UTC(2026, 11, 17, 0, 0))).toBe("17 Dec  00:00");
  });

  it("places price ticks inside the range", () => {
    const ticks = priceTicks({ min: 74_000, max: 81_500 }, 8);
    expect(ticks.length).toBeGreaterThan(2);
    for (const t of ticks) {
      expect(t).toBeGreaterThan(74_000);
      expect(t).toBeLessThan(81_500);
    }
  });
});
