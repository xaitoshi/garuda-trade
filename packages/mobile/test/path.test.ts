import { describe, expect, it } from "vitest";
import { bestDayRequired, pathProgress, pathRequirements } from "../src/lib/path";
import type { PathToFunded } from "../src/lib/types";

const base = (maxShare: number): PathToFunded => ({
  targetBalance: 1100,
  closedProfit: 40,
  targetProfit: 100,
  targetMet: false,
  openPositions: 1,
  flat: false,
  tradingDays: 1,
  minTradingDays: 3,
  daysMet: false,
  bestDay: { bestDay: 40, profitableTotal: 40, share: 1, maxShare, ok: maxShare >= 1 },
  eligible: false,
  next: "trade",
});

describe("Path to Funded", () => {
  it("omits the best-day consistency rule for Pixel Knight", () => {
    const p = base(1);
    expect(bestDayRequired(p, "pixel_knight")).toBe(false);
    expect(pathRequirements(p, "pixel_knight").map((r) => r.id)).toEqual(["target", "flat", "days"]);
    expect(pathProgress(p, "pixel_knight").total).toBe(3);
  });

  it("keeps the 50% best-day gate on other tiers", () => {
    const p = base(0.5);
    expect(bestDayRequired(p, "squire")).toBe(true);
    expect(pathRequirements(p, "squire").map((r) => r.id)).toContain("bestday");
    expect(pathProgress(p, "squire").total).toBe(4);
  });
});
