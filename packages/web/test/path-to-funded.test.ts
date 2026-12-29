import { describe, expect, it } from "vitest";
import { requirements } from "../src/components/PathToFunded";
import { evalTargetTitle, EVAL_TARGET_TITLE, EVAL_TARGET_TITLE_NO_BEST_DAY } from "../src/lib/evalPassTarget";
import type { PathToFunded } from "../src/lib/types";

const path = (maxShare: number): PathToFunded => ({
  targetBalance: 1_100,
  closedProfit: 110,
  targetProfit: 100,
  targetMet: true,
  openPositions: 0,
  flat: true,
  tradingDays: 3,
  minTradingDays: 3,
  daysMet: true,
  bestDay: { bestDay: 110, profitableTotal: 110, share: 1, maxShare, ok: maxShare >= 1 },
  eligible: maxShare >= 1,
  next: "claim",
});

describe("Path to Funded UI", () => {
  it("hides the best-day requirement when the gate is disabled", () => {
    expect(requirements(path(1)).map((r) => r.id)).toEqual(["target", "flat", "days"]);
    expect(requirements(path(0.5)).map((r) => r.id)).toEqual(["target", "flat", "days", "bestday"]);
  });

  it("drops the best-day clause from the profit-target tooltip when the gate is off", () => {
    expect(evalTargetTitle(1)).toBe(EVAL_TARGET_TITLE_NO_BEST_DAY);
    expect(evalTargetTitle(undefined)).toBe(EVAL_TARGET_TITLE_NO_BEST_DAY);
    expect(evalTargetTitle(0.5)).toBe(EVAL_TARGET_TITLE);
    expect(evalTargetTitle(1)).not.toMatch(/best-day/);
  });
});
