import { describe, expect, it } from "vitest";
import {
  ECHOES_UI_CLOSED,
  chronologicalMatchOrder,
  clampEchoIndex,
  clampWindow,
  defaultWindow,
  echoHeadline,
  echoesCandleLimit,
  echoesUi,
  findEchoes,
  formatEchoSpan,
  formatMatchScore,
  median,
  normalizedReturns,
  pearson,
  summarizeEchoes,
  topEchoes,
  zScore,
  type EchoBar,
  type EchoMatch,
} from "../src/lib/echoes";
import { axisLabelGutter, echoOverlaySeries, echoSeriesDomain, echoYScale, lerpSeries, overlayDomainValues, sampleSeriesAt, scrubberBarHeight, stippleHash } from "../src/lib/echoesChart";
import {
  ASCII_ORANGE,
  ASCII_BONE,
  ASCII_EMBER,
  ASCII_GREEN,
  BOX,
  asciiBarLabel,
  fitAsciiGrid,
  gridToLines,
  mirrorGrid,
  plotBraille,
  plotBrailleXY,
  selectFrameGrid,
  sparkGrid,
} from "../src/lib/echoesAscii";

function barsFrom(closes: number[], t0 = Date.UTC(2024, 0, 1)): EchoBar[] {
  return closes.map((close, i) => ({ time: t0 + i * 3_600_000, close }));
}

/** A repeating motif so the matcher has real analogs, plus a quieter tail. */
function motifSeries(): EchoBar[] {
  const motif = [100, 101, 103, 102, 104, 107, 106, 108, 110, 109, 111, 114, 113, 115, 117, 116, 118, 120, 119, 121];
  const closes: number[] = [];
  for (let k = 0; k < 8; k++) {
    const scale = 1 + k * 0.03;
    for (const p of motif) closes.push(p * scale);
    for (let i = 0; i < 12; i++) closes.push(motif[motif.length - 1]! * scale * (1 + (i % 3) * 0.004 - 0.004));
  }
  for (const p of motif) closes.push(p * 1.28);
  return barsFrom(closes);
}

describe("echoes engine", () => {
  it("normalizes from the window start and z-scores the shape", () => {
    const rets = normalizedReturns([100, 110, 90]);
    expect(rets[0]).toBe(0);
    expect(rets[1]).toBeCloseTo(10, 8);
    expect(rets[2]).toBeCloseTo(-10, 8);
    const z = zScore([0, 10, -10]);
    expect(z[0]).toBeCloseTo(0, 8);
    expect(z[1]! + z[2]!).toBeCloseTo(0, 8);
    expect(pearson([1, 2, 3, 4], [2, 4, 6, 8])).toBeCloseTo(1, 8);
    expect(pearson([1, 2, 3], [3, 2, 1])).toBeCloseTo(-1, 8);
  });

  it("ranks a planted analog above unrelated windows and reports forward returns", () => {
    const bars = motifSeries();
    const win = defaultWindow(bars.length, 20);
    const found = findEchoes(bars, win.startIdx, win.endIdx, { forwardBars: 12 });
    expect(found.matches.length).toBeGreaterThan(0);
    expect(found.reference[0]).toBe(0);
    for (const m of found.matches) {
      expect(m.matched[0]).toBe(0);
      expect(m.forward).toHaveLength(12);
      expect(m.endIdx - m.startIdx + 1).toBe(found.windowLen);
      expect(m.similarity).toBeGreaterThan(0.5);
      expect(bars[m.endIdx + 12]).toBeDefined();
    }
    expect(found.matches[0]!.similarity).toBeGreaterThanOrEqual(found.matches[found.matches.length - 1]!.similarity);
  });

  it("keeps the top matches at least half a window apart and skips the selected window", () => {
    const bars = motifSeries();
    const win = defaultWindow(bars.length, 20);
    const found = findEchoes(bars, win.startIdx, win.endIdx, { forwardBars: 12 });
    const half = Math.ceil(found.windowLen / 2);
    for (const m of found.matches) {
      expect(m.endIdx < win.startIdx || m.startIdx > win.endIdx).toBe(true);
    }
    for (let i = 0; i < found.matches.length; i++) {
      for (let j = i + 1; j < found.matches.length; j++) {
        expect(Math.abs(found.matches[i]!.startIdx - found.matches[j]!.startIdx)).toBeGreaterThanOrEqual(half);
      }
    }
  });

  it("summarizes rose-after, median, and range across the echoes", () => {
    const matches = [
      { forwardReturn: 2 },
      { forwardReturn: -1 },
      { forwardReturn: 4 },
      { forwardReturn: 0.5 },
      { forwardReturn: -3 },
    ] as EchoMatch[];
    const s = summarizeEchoes(matches);
    expect(s.roseAfter).toBe(3);
    expect(s.of).toBe(5);
    expect(s.median).toBe(0.5);
    expect(s.rangeMin).toBe(-3);
    expect(s.rangeMax).toBe(4);
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it("clamps the selection to 20–120 bars and asks for deeper 1h history", () => {
    expect(clampWindow(0, 5, 200)).toEqual({ startIdx: 0, endIdx: 19 });
    const wide = clampWindow(10, 200, 200);
    expect(wide.endIdx - wide.startIdx + 1).toBe(120);
    expect(defaultWindow(80).endIdx).toBe(79);
    expect(echoesCandleLimit("1h")).toBe(1500);
    expect(echoesCandleLimit("15m")).toBe(1000);
    expect(formatEchoSpan(1800, Date.UTC(2024, 2, 1))).toMatch(/1,800 bars since Mar 2024/);
  });

  it("returns every distinct match above the quality bar and summarizes all of them", () => {
    const motif = [100, 101, 103, 102, 104, 107, 106, 108, 110, 109, 111, 114, 113, 115, 117, 116, 118, 120, 119, 121];
    const closes: number[] = [];
    for (let k = 0; k < 16; k++) {
      const scale = 1 + k * 0.02;
      for (const p of motif) closes.push(p * scale);
      for (let i = 0; i < 14; i++) closes.push(motif[motif.length - 1]! * scale * (1 + (i % 3) * 0.003 - 0.003));
    }
    for (const p of motif) closes.push(p * 1.4);
    const bars = barsFrom(closes);
    const win = defaultWindow(bars.length, 20);
    const found = findEchoes(bars, win.startIdx, win.endIdx, { forwardBars: 12 });
    expect(found.matches.length).toBeGreaterThan(5);
    expect(found.summary.of).toBe(found.matches.length);
    expect(found.summary.roseAfter).toBe(found.matches.filter((m) => m.forwardReturn > 0).length);
    const half = Math.ceil(found.windowLen / 2);
    for (let i = 0; i < found.matches.length; i++) {
      expect(found.matches[i]!.similarity).toBeGreaterThanOrEqual(0.62);
      for (let j = i + 1; j < found.matches.length; j++) {
        expect(Math.abs(found.matches[i]!.startIdx - found.matches[j]!.startIdx)).toBeGreaterThanOrEqual(half);
      }
    }
  });

  it("falls back to the best distinct matches when few windows clear the threshold", () => {
    const closes = Array.from({ length: 220 }, (_, i) => 100 + Math.sin(i / 7) * 3 + (i % 11) * 0.15);
    const bars = barsFrom(closes);
    const win = defaultWindow(bars.length, 20);
    const found = findEchoes(bars, win.startIdx, win.endIdx, { forwardBars: 12, minSimilarity: 0.99 });
    expect(found.matches.length).toBeGreaterThan(0);
    expect(found.matches.length).toBeLessThanOrEqual(5);
  });

  it("stays fast on a 5,000-bar series", () => {
    const closes = Array.from({ length: 5200 }, (_, i) => 100 + Math.sin(i / 9) * 4 + Math.sin(i / 23) * 2);
    const bars = barsFrom(closes);
    const win = defaultWindow(bars.length, 48);
    const t0 = Date.now();
    const found = findEchoes(bars, win.startIdx, win.endIdx);
    const ms = Date.now() - t0;
    expect(found.windowLen).toBe(48);
    expect(ms).toBeLessThan(750);
  });
});

describe("echoes UI state", () => {
  it("opens a single compare screen and can pick an echo", () => {
    let s = echoesUi(ECHOES_UI_CLOSED, { type: "open" });
    expect(s).toMatchObject({ open: true, phase: "compare", echoIndex: 0 });
    s = echoesUi(s, { type: "pick", index: 2 });
    expect(s).toMatchObject({ open: true, phase: "compare", echoIndex: 2 });
    s = echoesUi(s, { type: "back" });
    expect(s.open).toBe(false);
    s = echoesUi(ECHOES_UI_CLOSED, { type: "open" });
    s = echoesUi(s, { type: "close" });
    expect(s.open).toBe(false);
  });
});

describe("echoes v2 compare helpers", () => {
  it("states the rose-after headline from the live summary", () => {
    expect(echoHeadline({ roseAfter: 60, of: 112, median: 0.4, rangeMin: -21, rangeMax: 15 })).toBe("60 of 112 echoes rose after");
    expect(echoHeadline({ roseAfter: 0, of: 0, median: 0, rangeMin: 0, rangeMax: 0 })).toBe("No echoes found");
    expect(formatMatchScore(0.891)).toBe("0.89");
  });

  it("orders matches by time for the scrubber and keeps the similarity leaders", () => {
    const matches = [
      { startIdx: 80, similarity: 0.91, forwardReturn: 2 },
      { startIdx: 20, similarity: 0.8, forwardReturn: -1 },
      { startIdx: 50, similarity: 0.74, forwardReturn: 4 },
    ] as EchoMatch[];
    expect(chronologicalMatchOrder(matches)).toEqual([1, 2, 0]);
    expect(topEchoes(matches, 2).map((x) => x.index)).toEqual([0, 1]);
    expect(clampEchoIndex(9, 3)).toBe(2);
    expect(clampEchoIndex(-1, 3)).toBe(0);
  });

  it("aligns overlay series on a shared percent-from-start domain and lerps between echoes", () => {
    const matched = [0, 1.2, 0.4, 2];
    const forward = [2.4, 3.1];
    expect(echoOverlaySeries(matched, forward)).toEqual([0, 1.2, 0.4, 2, 2.4, 3.1]);
    expect(overlayDomainValues([0, 1], matched, forward)).toContain(0);
    expect(sampleSeriesAt([0, 10], 0.5)).toBeCloseTo(5, 8);
    expect(lerpSeries([0, 10], [10, 0], 0.5)).toEqual([5, 5]);
    expect(stippleHash(3, 7)).toBeGreaterThanOrEqual(0);
    expect(stippleHash(3, 7)).toBeLessThan(1);
    expect(stippleHash(3, 7)).toBe(stippleHash(3, 7));
    expect(scrubberBarHeight(0.9, 0.7, 0.9)).toBeGreaterThan(scrubberBarHeight(0.7, 0.7, 0.9));
    expect(scrubberBarHeight(0.9, 0.7, 0.9) - scrubberBarHeight(0.8, 0.7, 0.9)).toBeGreaterThan(0.12);
    expect(axisLabelGutter(28)).toBeGreaterThanOrEqual(38);
  });
});

describe("echoes chart y-scale", () => {
  const h = 400;
  const pad = 8;
  const top = pad;
  const bottom = h - pad;
  const mid = h / 2;

  function occupiesPlot(ys: number[]) {
    const lo = Math.min(...ys);
    const hi = Math.max(...ys);
    expect(lo).toBeGreaterThanOrEqual(top - 1e-6);
    expect(hi).toBeLessThanOrEqual(bottom + 1e-6);
    expect(hi - lo).toBeGreaterThan((bottom - top) * 0.7);
    expect(lo).toBeLessThan(mid);
    expect(hi).toBeGreaterThan(mid);
  }

  it("fits high-priced BTC closes to the plot instead of pinning the domain at 0", () => {
    const btc = [91240, 91880, 90510, 93120, 92440, 94010, 92880];
    const { lo, hi } = echoSeriesDomain(btc);
    expect(lo).toBeGreaterThan(80_000);
    expect(hi).toBeLessThan(100_000);
    expect(lo).toBeLessThan(Math.min(...btc));
    expect(hi).toBeGreaterThan(Math.max(...btc));

    const yOf = echoYScale(btc, h, pad);
    occupiesPlot(btc.map(yOf));
    expect(yOf(Math.max(...btc))).toBeLessThan(yOf(Math.min(...btc)));
    // A zero-anchored scale would squash this 3.5k range into the top few percent of the plot.
    expect(yOf(Math.min(...btc))).toBeGreaterThan(h * 0.7);
  });

  it("fits mid-priced ETH/SOL and low-priced series the same way", () => {
    const eth = [3180, 3244, 3098, 3310, 3272];
    const sol = [142.2, 148.6, 139.1, 151.4, 146.8];
    const cheap = [0.084, 0.091, 0.079, 0.096, 0.088];
    for (const series of [eth, sol, cheap]) {
      const { lo, hi } = echoSeriesDomain(series);
      expect(lo).toBeGreaterThan(0);
      expect(lo).toBeLessThan(Math.min(...series));
      expect(hi).toBeGreaterThan(Math.max(...series));
      occupiesPlot(series.map(echoYScale(series, h, pad)));
    }
  });

  it("centers a flat series when min === max", () => {
    for (const px of [94_000, 180, 0.05]) {
      const flat = [px, px, px, px];
      const { lo, hi } = echoSeriesDomain(flat);
      expect(hi).toBeGreaterThan(lo);
      expect(lo).toBeLessThan(px);
      expect(hi).toBeGreaterThan(px);
      const y = echoYScale(flat, h, pad)(px);
      expect(y).toBeCloseTo(mid, 6);
    }
  });

  it("keeps percent-return series that include 0 inside the plot, with 0 between the extremes", () => {
    const pct = [0, 1.4, -0.8, 2.1, 0.6, -1.2];
    const yOf = echoYScale([...pct, 0], h, pad);
    occupiesPlot(pct.map(yOf));
    expect(yOf(0)).toBeGreaterThan(yOf(Math.max(...pct)));
    expect(yOf(0)).toBeLessThan(yOf(Math.min(...pct)));
  });

  it("maps match-marker prices with the same scale as the Select price line", () => {
    const closes = [180.2, 176.4, 188.1, 191.5, 184.0, 179.7];
    const yOf = echoYScale(closes, h, pad);
    const lineYs = closes.map(yOf);
    const markerYs = [closes[1]!, closes[3]!, closes[5]!].map(yOf);
    expect(markerYs[0]).toBe(lineYs[1]);
    expect(markerYs[1]).toBe(lineYs[3]);
    expect(markerYs[2]).toBe(lineYs[5]);
    occupiesPlot(lineYs);
  });
});

describe("echoes ASCII charts", () => {
  function occupiedRows(bits: number[][]): number[] {
    return bits.map((row, y) => (row.some((b) => b !== 0) ? y : -1)).filter((y) => y >= 0);
  }

  it("plots a rising series toward the top of the braille grid", () => {
    const plot = plotBraille([0, 1, 2, 3, 4, 5], 12, 6);
    expect(plot.glyphs).toHaveLength(6);
    expect(plot.glyphs.every((line) => line.length === 12)).toBe(true);
    const leftInk = plot.bits.flatMap((row, y) => (row[0] ? [y] : []));
    const rightInk = plot.bits.flatMap((row, y) => (row[11] ? [y] : []));
    expect(Math.min(...leftInk)).toBeGreaterThan(Math.min(...rightInk));
    expect(occupiedRows(plot.bits).length).toBeGreaterThan(2);
  });

  it("plots a falling series toward the bottom of the braille grid", () => {
    const plot = plotBraille([5, 4, 3, 2, 1, 0], 12, 6);
    const leftInk = plot.bits.flatMap((row, y) => (row[0] ? [y] : []));
    const rightInk = plot.bits.flatMap((row, y) => (row[11] ? [y] : []));
    expect(Math.max(...rightInk)).toBeGreaterThan(Math.max(...leftInk));
  });

  it("builds an ASCII select frame with corners, handles, and a bar-count label", () => {
    const grid = selectFrameGrid(28, 10, 48);
    const lines = gridToLines(grid);
    expect(lines).toHaveLength(10);
    expect(lines.every((line) => line.length === 28)).toBe(true);
    expect(lines[0]!.startsWith(BOX.tl)).toBe(true);
    expect(lines[0]!.endsWith(BOX.tr)).toBe(true);
    expect(lines[9]!.startsWith(BOX.bl)).toBe(true);
    expect(lines[9]!.endsWith(BOX.br)).toBe(true);
    expect(lines[5]![0]).toBe(BOX.handleL);
    expect(lines[5]![27]).toBe(BOX.handleR);
    expect(lines.join("\n")).toContain(asciiBarLabel(48));
    expect(lines.join("")).not.toContain(BOX.dot);
    expect(grid[0]![0]!.color).toBe(ASCII_ORANGE);
    expect(grid[5]![0]!.color).toBe(ASCII_ORANGE);
    for (let y = 1; y < 9; y++) {
      for (let x = 1; x < 27; x++) {
        expect(grid[y]![x]!.ch).toBe(" ");
      }
    }
  });

  it("maps the in-window ASCII line onto the same fitted y-scale as the Select chart", () => {
    const visible = [91240, 91880, 90510, 93120, 92440, 94010, 92880];
    const yOf = echoYScale(visible, 400, 8);
    const width = 200;
    const height = 400;
    const pts = visible.map((close, i) => ({
      x: (i / (visible.length - 1)) * width,
      y: yOf(close),
    }));
    const plot = plotBrailleXY(pts, width, height, 20, 16);
    expect(plot.glyphs).toHaveLength(16);
    expect(plot.bits[0]!.some((_, x) => plot.bits.some((row) => row[x]))).toBe(true);
    const inkAt = (col: number) => plot.bits.flatMap((row, y) => (row[col] ? [y] : []));
    expect(inkAt(0).length).toBeGreaterThan(0);
    expect(inkAt(19).length).toBeGreaterThan(0);
    const firstY = pts[0]!.y;
    const lastY = pts[pts.length - 1]!.y;
    const firstRow = Math.round((firstY / height) * (16 * 4 - 1) / 4);
    const lastRow = Math.round((lastY / height) * (16 * 4 - 1) / 4);
    expect(Math.min(...inkAt(0))).toBeLessThanOrEqual(firstRow + 1);
    expect(Math.max(...inkAt(0))).toBeGreaterThanOrEqual(firstRow - 1);
    expect(Math.min(...inkAt(19))).toBeLessThanOrEqual(lastRow + 1);
    expect(Math.max(...inkAt(19))).toBeGreaterThanOrEqual(lastRow - 1);
    expect(yOf(Math.min(...visible))).toBeGreaterThan(yOf(Math.max(...visible)));
  });

  it("colors spark cards bone on the match and green or ember on the forward path", () => {
    const series = [0, 1.2, 0.4, 1.8, 2.4, 3.1, 2.2];
    const up = sparkGrid(series, 16, 6, { color: ASCII_BONE, splitAt: 3, fwdColor: ASCII_GREEN });
    const down = sparkGrid([0, 0.4, -0.2, -1.1, -2, -2.4], 16, 6, { color: ASCII_BONE, splitAt: 2, fwdColor: ASCII_EMBER });
    const upColors = new Set(up.flat().filter((c) => c.ch !== " " && c.ch !== BOX.dot).map((c) => c.color));
    const downColors = new Set(down.flat().filter((c) => c.ch !== " " && c.ch !== BOX.dot).map((c) => c.color));
    expect(upColors.has(ASCII_BONE)).toBe(true);
    expect(upColors.has(ASCII_GREEN)).toBe(true);
    expect(downColors.has(ASCII_BONE)).toBe(true);
    expect(downColors.has(ASCII_EMBER)).toBe(true);
    expect(gridToLines(up).every((line) => line.length === 16)).toBe(true);
  });

  it("renders a Mirror grid with a divider, both titles, and orange/green series", () => {
    const grid = mirrorGrid([0, 1, 0.4, 1.6], [0, 0.8, 0.2, 1.4], [1.4, 1.8, 2.2], 48, 12, {
      forwardUp: true,
      similarity: 0.91,
      forwardReturn: "+2.2%",
    });
    const lines = gridToLines(grid);
    expect(lines).toHaveLength(12);
    expect(lines.every((line) => [...line].length === 48)).toBe(true);
    expect(lines[0]).toContain("MATCHED WINDOW");
    expect(lines[0]).toContain("WHAT HAPPENED NEXT");
    const narrow = gridToLines(
      mirrorGrid([0, 1, 0.4], [0, 0.8, 0.2], [0.2, -0.4], 24, 10, {
        forwardUp: false,
        similarity: 0.8,
        forwardReturn: "-0.4%",
      }),
    );
    expect(narrow.every((line) => [...line].length === 24)).toBe(true);
    expect(narrow[0]).toContain("MATCHED");
    expect(narrow[0]).toMatch(/NEXT/);
    expect(lines.some((line) => line.includes(BOX.v) || line.includes("┼"))).toBe(true);
    const colors = new Set(grid.flat().map((c) => c.color));
    expect(colors.has(ASCII_ORANGE)).toBe(true);
    expect(colors.has(ASCII_GREEN)).toBe(true);
    const down = mirrorGrid([0, 1, 0.4, 1.6], [0, 0.8, 0.2, 1.4], [1.4, 0.2, -1.1], 48, 12, {
      forwardUp: false,
      similarity: 0.77,
      forwardReturn: "-1.1%",
    });
    const downColors = new Set(down.flat().map((c) => c.color));
    expect(downColors.has(ASCII_ORANGE)).toBe(true);
    expect(downColors.has(ASCII_EMBER)).toBe(true);
    expect(ASCII_EMBER).not.toBe(ASCII_ORANGE);
    expect(lines[11]).toContain("91%");
    expect(lines[11]).toContain("+2.2%");
  });

  it("fits ASCII grids to the canvas without collapsing below a readable minimum", () => {
    expect(fitAsciiGrid(320, 120, 7, 12)).toEqual({ cols: 45, rows: 10 });
    expect(fitAsciiGrid(20, 10, 7, 12).cols).toBeGreaterThanOrEqual(4);
    expect(fitAsciiGrid(20, 10, 7, 12).rows).toBeGreaterThanOrEqual(3);
  });
});
