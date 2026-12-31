import { describe, expect, it } from "vitest";
import { COMMON_RULES, TIERS } from "@garuda/rules";
import {
  ACCOUNT_SIZE,
  DAILY_FLOOR,
  DAILY_LOSS_USD,
  DRAWDOWN_FLOOR,
  MAJOR_LEVERAGE_CAP,
  MAX_DRAWDOWN_USD,
  dailyLossPrice,
  defaultPlan,
  ladderLevels,
  liquidationPrice,
  payoffAt,
  planFromDrag,
  sizeFromRisk,
} from "../src/lib/calmTrade";

describe("calm demo math", () => {
  it("reads the Squire floors from the rules module", () => {
    expect(ACCOUNT_SIZE).toBe(TIERS.squire.accountSize);
    expect(ACCOUNT_SIZE).toBe(5_000);
    expect(DAILY_LOSS_USD).toBe(ACCOUNT_SIZE * COMMON_RULES.dailyLossPct);
    expect(MAX_DRAWDOWN_USD).toBe(ACCOUNT_SIZE * COMMON_RULES.maxDrawdownPct);
    expect(DAILY_FLOOR).toBe(4_850);
    expect(DRAWDOWN_FLOOR).toBe(4_700);
    expect(MAJOR_LEVERAGE_CAP).toBe(10);
  });

  it("builds a 3R long when the drag goes up", () => {
    const plan = planFromDrag(100, 130, 1);
    expect(plan).toEqual({ side: "long", entry: 100, stop: 90, target: 130 });
  });

  it("builds a 3R short when the drag goes down", () => {
    const plan = planFromDrag(100, 70, 1);
    expect(plan).toEqual({ side: "short", entry: 100, stop: 110, target: 70 });
  });

  it("sizes from risk and caps leverage at 10x", () => {
    const open = sizeFromRisk({ equity: 5_000, riskPct: 0.01, entry: 100, stop: 90, target: 130, leverageCap: 10 });
    expect(open.riskUsd).toBeCloseTo(50);
    expect(open.rewardUsd).toBeCloseTo(150);
    expect(open.rMultiple).toBeCloseTo(3);
    expect(open.capped).toBe(false);
    expect(open.leverage).toBeLessThan(10);

    const tight = sizeFromRisk({ equity: 5_000, riskPct: 0.02, entry: 100, stop: 99.9, target: 100.3, leverageCap: 10 });
    expect(tight.capped).toBe(true);
    expect(tight.leverage).toBeCloseTo(10);
    expect(tight.notional).toBeCloseTo(50_000);
  });

  it("pays the bracket and marks liquidation and the daily floor", () => {
    const plan = defaultPlan("BTC");
    const sized = sizeFromRisk({
      equity: ACCOUNT_SIZE,
      riskPct: 0.01,
      entry: plan.entry,
      stop: plan.stop,
      target: plan.target,
      leverageCap: MAJOR_LEVERAGE_CAP,
    });
    expect(payoffAt(plan, sized.size, plan.entry)).toBeCloseTo(0);
    expect(payoffAt(plan, sized.size, plan.stop)).toBeCloseTo(-sized.riskUsd);
    expect(payoffAt(plan, sized.size, plan.target)).toBeCloseTo(sized.rewardUsd);
    expect(payoffAt(plan, sized.size, plan.stop - 50)).toBeCloseTo(-sized.riskUsd);

    const liq = liquidationPrice("long", plan.entry, sized.leverage);
    expect(liq).toBeLessThan(plan.entry);
    const day = dailyLossPrice("long", plan.entry, sized.size, DAILY_LOSS_USD);
    expect(day).toBeLessThan(plan.entry);
  });

  it("lays an odd ladder around the mark", () => {
    const levels = ladderLevels(97_240, 20, 21);
    expect(levels).toHaveLength(21);
    expect(levels[10]).toBe(97_240);
    expect(levels[0]).toBeGreaterThan(levels[20]!);
  });
});
