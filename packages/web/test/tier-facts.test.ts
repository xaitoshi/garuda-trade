import { describe, expect, it } from "vitest";
import { COMMON_RULES, TIERS, bestDayMaxShareForTier } from "@garuda/rules";
import { pct, usd } from "../src/lib/format";
import { maxPublishedLeverage, tierFacts, tierHeadlines } from "../src/lib/tierFacts";

describe("mini app tier cards", () => {
  it("reads account size, price, and the shared risk percents for each knight", () => {
    for (const id of ["pixel_knight", "squire", "knight", "paladin", "ascended"] as const) {
      const spec = TIERS[id];
      const rows = Object.fromEntries(tierFacts({
        accountSize: spec.accountSize,
        fee: spec.fee,
        profitTargetPct: COMMON_RULES.profitTargetPct,
        maxDrawdownPct: COMMON_RULES.maxDrawdownPct,
        dailyLossPct: COMMON_RULES.dailyLossPct,
        profitSplit: COMMON_RULES.profitSplit,
        minTradingDays: COMMON_RULES.minTradingDays,
        bestDayMaxShare: bestDayMaxShareForTier(id),
        maxLeverage: 50,
      }).map((r) => [r.label, r.value]));
      expect(rows["Account size"]).toBe(`${spec.accountSize.toLocaleString("en-US")} USDC`);
      expect(rows.Price).toBeUndefined();
      expect(tierHeadlines({
        accountSize: spec.accountSize,
        fee: spec.fee,
        profitTargetPct: COMMON_RULES.profitTargetPct,
        maxDrawdownPct: COMMON_RULES.maxDrawdownPct,
        dailyLossPct: COMMON_RULES.dailyLossPct,
        profitSplit: COMMON_RULES.profitSplit,
      }).map((r) => r.label)).toEqual(["Account size", "Profit target", "Max drawdown"]);
      expect(rows["Profit target"]).toBe(`${usd(spec.accountSize * COMMON_RULES.profitTargetPct, 0)} · ${pct(COMMON_RULES.profitTargetPct, 0)}`);
      expect(rows["Max drawdown"]).toBe(`${usd(spec.accountSize * COMMON_RULES.maxDrawdownPct, 0)} · ${pct(COMMON_RULES.maxDrawdownPct, 0)}`);
      expect(rows["Daily loss limit"]).toBe(`${usd(spec.accountSize * COMMON_RULES.dailyLossPct, 0)} · ${pct(COMMON_RULES.dailyLossPct, 0)}`);
      expect(rows["Profit split"]).toBe(pct(COMMON_RULES.profitSplit, 0));
      expect(rows["Trading days"]).toBe(String(COMMON_RULES.minTradingDays));
      expect(rows["Best day"]).toBe(id === "pixel_knight" ? "None" : pct(COMMON_RULES.bestDayMaxShare, 0));
      expect(rows["Max leverage"]).toBe("50×");
    }
  });

  it("omits leverage when the rules payload has no markets", () => {
    expect(maxPublishedLeverage(undefined)).toBeUndefined();
    expect(maxPublishedLeverage([])).toBeUndefined();
    expect(maxPublishedLeverage([{ maxLeverage: 20 }, { maxLeverage: 50 }])).toBe(50);
  });
});
