import { describe, expect, it } from "vitest";
import {
  COMMON_RULES,
  FUNDED_LIVE_MARKETS,
  COMPUTE_MARKETS,
  isComputeMarket,
  PRE_IPO_MARKETS,
  isPreIpoMarket,
  PAYOUT_ECONOMICS,
  PHOENIX_FEE_RATES,
  RULES_VERSION,
  SOURCE_URL,
  TIER_ORDER,
  TIERS,
  bestDayMaxShareForTier,
  isScalingTier,
  levelSize,
  maxLevel,
  nextStep,
  publishedRules,
  scalingTable,
} from "../src/index.js";

describe("published rules", () => {
  it("locks the targets, the daily loss, the drawdown and the split", () => {
    expect(COMMON_RULES).toMatchObject({ dailyLossPct: 0.03, maxDrawdownPct: 0.06, profitTargetPct: 0.1, profitSplit: 0.8, minPayoutUsd: 20 });
    expect(TIERS.pixel_knight).toMatchObject({ name: "Pixel Knight", accountSize: 1_000, fee: 10, reviveFee: 8, payouts: true });
    expect(TIERS.squire).toMatchObject({ accountSize: 5_000, fee: 39 });
    expect(TIERS.knight.accountSize).toBe(10_000);
    expect(TIERS.paladin.accountSize).toBe(15_000);
    expect(TIERS.ascended.accountSize).toBe(25_000);
  });

  it("locks the funded ladder", () => {
    expect([1, 2, 3].map((l) => levelSize("squire", l))).toEqual([5_000, 6_666.67, 8_333.33]);
    expect([1, 2, 3].map((l) => levelSize("knight", l))).toEqual([10_000, 11_666.67, 13_333.33]);
    expect([1, 2, 3].map((l) => levelSize("paladin", l))).toEqual([15_000, 18_333.33, 21_666.67]);
    expect(maxLevel("ascended")).toBe(1);
    expect(levelSize("ascended", 1)).toBe(25_000);
    expect(levelSize("ascended", 99)).toBe(25_000);
    expect(nextStep("squire", 3)).toEqual({ tier: "knight", level: 1, size: 10_000, graduates: true });
    expect(nextStep("ascended", 1)).toBeUndefined();
  });

  it("states that a payout reduces account equity", () => {
    expect(PAYOUT_ECONOMICS.reducesAccountEquity).toBe(true);
    expect(PAYOUT_ECONOMICS.neverReducesEquity).toBe(false);
    expect(PAYOUT_ECONOMICS.resetsBalanceToAccountSize).toBe(true);
    expect(PAYOUT_ECONOMICS.statement).toMatch(/falls by the whole profit/);
  });

  it("publishes the FX allowlist, a source URL and a dated changelog", () => {
    expect(FUNDED_LIVE_MARKETS).toEqual(["EURUSD", "GBPUSD", "USDJPY"]);
    expect(COMPUTE_MARKETS).toEqual(["H100", "H200", "B200", "B300"]);
    expect(isComputeMarket("H100-USD")).toBe(true);
    expect(FUNDED_LIVE_MARKETS as readonly string[]).not.toContain("H100");
    expect(PRE_IPO_MARKETS).toEqual(["OPENAI", "ANT", "DEEPSEEK", "DATABRICKS", "PERPLEXITY", "COGNITION", "CBRS", "UNITREE"]);
    expect(isPreIpoMarket("ANT-USD")).toBe(true);
    expect(FUNDED_LIVE_MARKETS as readonly string[]).not.toContain("OPENAI");
    expect(SOURCE_URL).toMatch(/packages\/rules\/src\/published\.ts$/);
    expect(RULES_VERSION).toBe("1.8.0");
    const doc = publishedRules();
    expect(doc.changelog[0]?.date).toBe("2026-12-22");
    expect(doc.changelog[0]?.version).toBe("1.8.0");
    expect(doc.changelog[0]?.changes.join(" ")).toMatch(/soft daily lock/);
    expect(doc.changelog[0]?.changes.join(" ")).not.toMatch(/identity|KYC/i);
    expect(doc.changelog.map((c) => c.date)).toEqual(["2026-12-22", "2026-12-22", "2026-12-18", "2026-12-02", "2026-12-02", "2026-11-30", "2026-11-11", "2026-11-11", "2026-11-04"]);
    expect(COMMON_RULES.dailyLossSoftLock).toBe(true);
    expect(scalingTable().map((r) => r.tier)).toEqual(["squire", "knight", "paladin", "ascended"]);
  });

  it("Pixel Knight uses the shared percentages and does not scale", () => {
    const spec = TIERS.pixel_knight;
    expect(TIER_ORDER).toEqual(["demo", "pixel_knight", "squire", "knight", "paladin", "ascended"]);
    expect(spec.accountSize * COMMON_RULES.profitTargetPct).toBe(100);
    expect(spec.accountSize * COMMON_RULES.dailyLossPct).toBe(30);
    expect(spec.accountSize * COMMON_RULES.maxDrawdownPct).toBe(60);
    expect(spec.accountSize * (1 - COMMON_RULES.maxDrawdownPct)).toBe(940);
    expect(isScalingTier("pixel_knight")).toBe(false);
    expect(isScalingTier("demo")).toBe(false);
    expect(isScalingTier("squire")).toBe(true);
    expect(scalingTable().map((r) => r.tier)).not.toContain("pixel_knight");
    expect(bestDayMaxShareForTier("pixel_knight")).toBe(1);
    expect(bestDayMaxShareForTier("squire")).toBe(COMMON_RULES.bestDayMaxShare);
    expect(bestDayMaxShareForTier("knight")).toBe(0.5);
  });

  it("publishes Phoenix trading fees at cost", () => {
    expect(PHOENIX_FEE_RATES).toEqual({ takerFeeRate: 0.00035, makerFeeRate: 0.00005 });
    expect(publishedRules().fees).toEqual(PHOENIX_FEE_RATES);
  });
});
