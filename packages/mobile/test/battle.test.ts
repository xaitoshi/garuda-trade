import { describe, expect, it } from "vitest";
import { arenaStatus, artKey, knightHp, phoenixHp } from "../src/lib/battle";
import { createDemoAccount } from "../src/lib/demoEngine";
import { fallbackCandles, normalizeCandles } from "../src/lib/fallbackCandles";

describe("battle view", () => {
  it("maps tiers onto knight art and starts holding", () => {
    const demo = createDemoAccount("demo", "demo-local");
    expect(artKey("demo")).toBe(1);
    expect(artKey("pixel_knight")).toBe("pixel");
    expect(arenaStatus(demo)).toBe("HOLDING");
    expect(knightHp(demo)).toBe(100);
    expect(phoenixHp(demo)).toBe(100);
  });
});

describe("candles", () => {
  it("normalizes the live API envelope and always has a fallback series", () => {
    const live = normalizeCandles({ candles: [{ time: 1, open: 1, high: 2, low: 0.5, close: 1.5, volume: 3 }] });
    expect(live).toHaveLength(1);
    expect(fallbackCandles("BTC", 12).length).toBe(12);
  });
});
