import { describe, expect, it } from "vitest";
import {
  DEFAULT_INPUTS,
  TIERS,
  a3Paid,
  breakevenPayoutPctOfSize,
  currentPayoutPctOfSize,
  formatBePct,
  formatPct,
  formatUsd,
  levelUpTail,
  project,
  reviveFee,
  type RevInputs,
} from "../src/lib/rev";

function withInputs(patch: Partial<RevInputs> & { buys?: Partial<RevInputs["buys"]> } = {}): RevInputs {
  return {
    ...DEFAULT_INPUTS,
    ...patch,
    buys: { ...DEFAULT_INPUTS.buys, ...patch.buys },
  };
}

describe("rev projection", () => {
  it("locks the live tier constants and A3 as three level-ups, not a flat percent", () => {
    expect(TIERS.map((t) => [t.name, t.size, t.fee, reviveFee(t.fee), a3Paid(t.levels)])).toEqual([
      ["Squire", 5_000, 39, 31.2, 800],
      ["Knight", 10_000, 79, 63.2, 1_400],
      ["Paladin", 15_000, 119, 95.2, 2_200],
      ["Ascended", 25_000, 200, 160, 3_600],
    ]);
    expect(TIERS.some((t) => t.name === "Demo")).toBe(false);
  });

  it("default Current: 100 Squire buys, 5% funded, A1, all paid, routing off", () => {
    const s = project(DEFAULT_INPUTS);
    expect(s.revenue).toBe(3_900);
    expect(s.totalCost).toBe(1_000);
    expect(s.net).toBe(2_900);
    expect(s.funded).toBe(5);
    expect(s.netPerChallenge).toBe(29);
    expect(s.marginPct).toBeCloseTo(74.4, 1);
    expect(formatUsd(s.revenue)).toBe("$3,900");
    expect(formatUsd(s.totalCost)).toBe("$1,000");
    expect(formatUsd(s.net)).toBe("$2,900");
    expect(formatUsd(s.netPerChallenge ?? NaN)).toBe("$29");
    expect(formatPct(s.marginPct ?? NaN, 1)).toBe("74.4%");
    expect(formatUsd(-100)).toBe("-$100");
  });

  it("paid share 0 leaves the fees and pays nobody", () => {
    const s = project(withInputs({ paidSharePct: 0 }));
    expect(s.revenue).toBe(3_900);
    expect(s.totalCost).toBe(0);
    expect(s.net).toBe(3_900);
    expect(s.paid).toBe(0);
    expect(s.unpaid).toBe(5);
  });

  it("A1, A2 and A3 with every funded account paid", () => {
    expect(project(withInputs({ payoutModel: "A1" }))).toMatchObject({ totalCost: 1_000, net: 2_900 });
    expect(project(withInputs({ payoutModel: "A2" }))).toMatchObject({ totalCost: 2_000, net: 1_900 });
    expect(project(withInputs({ payoutModel: "A3" }))).toMatchObject({ totalCost: 4_000, net: -100 });
  });

  it("mixes k of 5 paid accounts at 20/40/60/80 percent", () => {
    const expectNet = (model: RevInputs["payoutModel"], share: number, net: number) => {
      expect(project(withInputs({ payoutModel: model, paidSharePct: share })).net).toBe(net);
    };
    for (const [share, a1, a2, a3] of [
      [20, 3_700, 3_500, 3_100],
      [40, 3_500, 3_100, 2_300],
      [60, 3_300, 2_700, 1_500],
      [80, 3_100, 2_300, 700],
    ] as const) {
      expectNet("A1", share, a1);
      expectNet("A2", share, a2);
      expectNet("A3", share, a3);
    }
  });

  it("breakeven percent of size is fee coverage at 5%, including tiers with no buys", () => {
    const pct = project(DEFAULT_INPUTS).tiers.map((t) => t.breakevenPctOfSize);
    expect(pct[0]).toBeCloseTo(15.6, 5);
    expect(pct[1]).toBeCloseTo(15.8, 5);
    expect(pct[2]).toBeCloseTo(15.866666, 4);
    expect(pct[3]).toBeCloseTo(16, 5);
    expect(project(DEFAULT_INPUTS).tiers.map((t) => formatBePct(t.breakevenPctOfSize))).toEqual([
      "15.6%",
      "15.8%",
      "15.867%",
      "16.0%",
    ]);
    expect(project(DEFAULT_INPUTS).tiers.map((t) => t.breakevenPerFunded)).toEqual([780, 1_580, 2_380, 4_000]);
  });

  it("treats 5 as 5 percent, so 5% of 100 buys is 5 funded", () => {
    expect(project(withInputs({ fundedPct: 5 })).funded).toBe(5);
    expect(project(withInputs({ fundedPct: 0.05 })).funded).toBeCloseTo(0.05, 8);
  });

  it("routing ON m=0.1 A2 is a what-if at net $2,000 ($380 per funded); stacked A2 nets $400", () => {
    const routing = project(withInputs({ payoutModel: "A2", costMode: "routing", mirrorM: 0.1 }));
    expect(routing.net).toBe(2_000);
    expect(routing.costPerFunded).toBe(380);
    expect(routing.totalCost).toBe(1_900);
    const stacked = project(withInputs({ payoutModel: "A2", costMode: "stacked" }));
    expect(stacked.net).toBe(400);
    expect(stacked.totalCost).toBe(3_500);
    expect(DEFAULT_INPUTS.costMode).toBe("today");
    expect(project(withInputs({ otherCosts: 500 })).net).toBe(2_400);
  });

  it("puts the payout-percent breakeven on the zero crossing", () => {
    expect(breakevenPayoutPctOfSize(DEFAULT_INPUTS)).toBeCloseTo(15.6, 2);
    expect(currentPayoutPctOfSize(DEFAULT_INPUTS)).toBeCloseTo(4, 5);
    expect(breakevenPayoutPctOfSize(withInputs({ payoutModel: "A2", costMode: "stacked" }))).toBeCloseTo(9.6, 2);
    expect(breakevenPayoutPctOfSize(withInputs({ payoutModel: "A2", costMode: "routing", mirrorM: 0.1 }))).toBeCloseTo(17.142857, 2);
    expect(currentPayoutPctOfSize(withInputs({ payoutModel: "A3" }))).toBeCloseTo(16, 5);
  });

  it("keeps the level-up tail at the published minimums", () => {
    expect(levelUpTail()).toEqual({
      ascendedGross: 45_000,
      ascendedPaid: 36_000,
      squirePathGross: 50_500,
      squirePathPaid: 40_400,
    });
  });

  it("counts a revive as 80% of the fee and another chance to pass", () => {
    const s = project(withInputs({ revivePct: 25, payoutModel: "A0" }));
    expect(s.revives).toBeCloseTo(23.75, 6);
    expect(s.funded).toBeCloseTo(6.1875, 6);
    expect(s.revenue).toBe(4_641);
    expect(s.net).toBe(4_641);
  });
});
