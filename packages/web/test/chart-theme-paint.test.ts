import { describe, expect, it } from "vitest";
import {
  ASCII_GLYPHS,
  LED_DIAMETER_RATIO,
  LED_PITCH,
  asciiGlyphAt,
  asciiHeaderParts,
  asciiInk,
  barSpacing,
  formatAsciiHover,
  formatAsciiHoverTime,
  ledDiameter,
  ledGrid,
  perpLabel,
  visibleCandles,
  volumeAverage,
  volumeGlyph,
} from "../src/lib/chartThemePaint";

describe("chart theme renderer helpers", () => {
  it("keeps LED pitch and diameter in the specified band", () => {
    expect(LED_PITCH).toBeGreaterThanOrEqual(7);
    expect(LED_PITCH).toBeLessThanOrEqual(9);
    expect(LED_DIAMETER_RATIO).toBeGreaterThanOrEqual(0.68);
    expect(LED_DIAMETER_RATIO).toBeLessThanOrEqual(0.72);
    expect(ledDiameter()).toBeCloseTo(LED_PITCH * LED_DIAMETER_RATIO, 5);
  });

  it("lays a constant-pitch unlit grid inside the pane", () => {
    const dots = ledGrid(320, 180, 8);
    expect(dots.length).toBeGreaterThan(20);
    const row = dots.filter((d) => d.y === dots[0]!.y);
    expect(row.length).toBeGreaterThan(2);
    expect((row[1]!.x - row[0]!.x)).toBeCloseTo(8, 5);
    expect(dots[0]!.x).toBeGreaterThanOrEqual(0);
    expect(dots[dots.length - 1]!.x).toBeLessThanOrEqual(320);
  });

  it("maps density from bright contour glyphs down to dim floor glyphs", () => {
    expect(asciiGlyphAt(0)).toBe("@");
    expect(asciiGlyphAt(1)).toBe(".");
    expect(ASCII_GLYPHS.join("")).toBe("@#%*+=-:.");
    expect(asciiInk(0)).toBe("rgb(228,228,231)");
    expect(asciiInk(1)).toBe("rgb(39,39,42)");
    expect(volumeGlyph(0.9)).toBe("▓");
    expect(volumeGlyph(0.4)).toBe("▒");
    expect(volumeGlyph(0.1)).toBe("░");
  });

  it("builds the ASCII header and hover badge from live market data", () => {
    expect(perpLabel("BTC")).toBe("BTC-PERP");
    expect(perpLabel("ETH-PERP")).toBe("ETH-PERP");
    const head = asciiHeaderParts("BTC", 78485.23, 0.0074, (n) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
    expect(head.tag).toBe("[ BTC-PERP · MARK ]");
    expect(head.price).toBe("78,485.23");
    expect(head.change).toBe("+0.74%");
    expect(head.up).toBe(true);
    const down = asciiHeaderParts("SOL", 120, -0.012, (n) => n.toFixed(2));
    expect(down.change).toBe("-1.20%");
    expect(down.up).toBe(false);
    expect(formatAsciiHoverTime(Date.UTC(2026, 11, 17, 0, 0))).toBe("17 Dec 00:00");
    expect(formatAsciiHover(Date.UTC(2026, 11, 17, 0, 0), 78508, (n) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }))).toBe("17 Dec 00:00  78,508.00");
  });

  it("averages volume and keeps candles whose x sits on the pane", () => {
    const candles = [
      { time: 1, open: 1, high: 2, low: 1, close: 2, volume: 10 },
      { time: 2, open: 2, high: 3, low: 2, close: 2.5, volume: 30 },
    ];
    expect(volumeAverage(candles)).toBe(20);
    const xOf = (t: number) => (t === 1 ? 40 : t === 2 ? 52 : null);
    expect(visibleCandles(candles, xOf, 200).map((c) => c.time)).toEqual([1, 2]);
    expect(barSpacing(candles, xOf)).toBe(12);
    expect(visibleCandles(candles, () => -80, 200)).toEqual([]);
  });
});
