import { describe, expect, it } from "vitest";
import {
  ECHOES_UI_CLOSED,
  clampWindow,
  defaultWindow,
  echoesCandleLimit,
  echoesUi,
  findEchoes,
  median,
  normalizedReturns,
  pearson,
  summarizeEchoes,
  zScore,
  type EchoBar,
  type EchoMatch,
} from "../src/lib/echoes";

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
    const found = findEchoes(bars, win.startIdx, win.endIdx, { forwardBars: 12, topN: 5 });
    expect(found.matches.length).toBeGreaterThan(0);
    expect(found.matches.length).toBeLessThanOrEqual(5);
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
  });
});

describe("echoes UI state", () => {
  it("walks Select -> Grid -> Mirror -> Back", () => {
    let s = echoesUi(ECHOES_UI_CLOSED, { type: "open" });
    expect(s).toMatchObject({ open: true, phase: "select" });
    s = echoesUi(s, { type: "find" });
    expect(s.phase).toBe("fly");
    s = echoesUi(s, { type: "flyDone" });
    expect(s.phase).toBe("grid");
    s = echoesUi(s, { type: "pick", index: 2 });
    expect(s).toMatchObject({ phase: "mirror", echoIndex: 2 });
    s = echoesUi(s, { type: "all" });
    expect(s).toMatchObject({ phase: "grid", echoIndex: null });
    s = echoesUi(s, { type: "back" });
    expect(s.phase).toBe("select");
    s = echoesUi(s, { type: "find" });
    s = echoesUi(s, { type: "flyDone" });
    s = echoesUi(s, { type: "back" });
    expect(s.phase).toBe("select");
    s = echoesUi(s, { type: "close" });
    expect(s.open).toBe(false);
  });
});
