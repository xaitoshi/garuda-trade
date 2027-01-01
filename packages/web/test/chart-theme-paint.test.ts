import { describe, expect, it } from "vitest";
import {
  ASCII_GLYPHS,
  LED_DIAMETER_RATIO,
  LED_PITCH,
  LED_VOL_ALPHA,
  LED_VOL_HEIGHT,
  asciiGlyphAt,
  asciiHeaderParts,
  asciiInk,
  barSpacing,
  candleBodyDots,
  dottedHairlines,
  dottedVolumeY,
  formatAsciiHover,
  formatAsciiHoverTime,
  ledDiameter,
  perpLabel,
  visibleCandles,
  volumeAverage,
  volumeGlyph,
} from "../src/lib/chartThemePaint";

describe("chart theme renderer helpers", () => {
  it("keeps LED pitch and diameter in the decluttered band", () => {
    expect(LED_PITCH).toBeGreaterThanOrEqual(9);
    expect(LED_PITCH).toBeLessThanOrEqual(11);
    expect(LED_DIAMETER_RATIO).toBeGreaterThan(0.5);
    expect(LED_DIAMETER_RATIO).toBeLessThan(0.72);
    expect(ledDiameter()).toBeCloseTo(LED_PITCH * LED_DIAMETER_RATIO, 5);
    expect(LED_VOL_HEIGHT).toBeGreaterThanOrEqual(0.14);
    expect(LED_VOL_HEIGHT).toBeLessThanOrEqual(0.16);
    expect(LED_VOL_ALPHA).toBeGreaterThanOrEqual(0.45);
    expect(LED_VOL_ALPHA).toBeLessThanOrEqual(0.6);
  });

  it("draws hairlines instead of an unlit LED wallpaper", () => {
    const lines = dottedHairlines(240, 48);
    expect(lines.length).toBeGreaterThan(2);
    expect(lines[0]).toBe(48);
    expect((lines[1] ?? 0) - (lines[0] ?? 0)).toBe(48);
    expect(lines[lines.length - 1] ?? 0).toBeLessThan(240);
  });

  it("stacks sparse body dots and caps volume to a short bottom band", () => {
    expect(candleBodyDots(40, 42, 10)).toEqual([41]);
    const tall = candleBodyDots(20, 62, 10);
    expect(tall[0]).toBe(20);
    expect(tall[tall.length - 1] ?? 0).toBeGreaterThanOrEqual(58);
    expect(tall.length).toBeLessThan(8);
    for (let i = 1; i < tall.length; i++) expect((tall[i] ?? 0) - (tall[i - 1] ?? 0)).toBeLessThanOrEqual(10.01);
    expect(dottedVolumeY(0, 100, 200, 400)).toBe(200);
    expect(200 - dottedVolumeY(100, 100, 200, 400)).toBeCloseTo(60, 5);
    expect(dottedVolumeY(50, 100, 200, 400)).toBeCloseTo(170, 5);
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
