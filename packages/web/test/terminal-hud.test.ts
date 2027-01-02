import { describe, expect, it } from "vitest";
import { compactHud, dailyLocked, hudSurfaces, ORDER_BOOK_COLLAPSED_KEY, pairUsd, readOrderBookCollapsed, readStatsExpanded, STATS_EXPANDED_KEY, writeOrderBookCollapsed, writeStatsExpanded } from "../src/lib/terminalHud";
import type { ChallengeState } from "../src/lib/types";

function mem(init: Record<string, string> = {}) {
  const data = { ...init };
  return {
    getItem: (k: string) => (k in data ? data[k]! : null),
    setItem: (k: string, v: string) => {
      data[k] = v;
    },
    data,
  };
}

const ch = (o: Record<string, unknown> = {}): ChallengeState =>
  ({
    id: "ch_1",
    tier: "squire",
    stage: "evaluation",
    status: "active",
    lifecycle: "active",
    demo: true,
    knight: "Demo recruit",
    account: { startingBalance: 5_000, balance: 5_000, equity: 5_012.5, unrealizedPnl: 12.5, feesPaid: 0, effectiveLeverage: 0 },
    risk: {
      startingBalance: 5_000,
      startOfDayBalance: 5_000,
      balance: 5_000,
      equity: 5_012.5,
      dailyLossLimit: 150,
      dailyFloor: 4_850,
      drawdownFloor: 4_700,
      dailyUsedPct: 0.2,
      drawdownUsedPct: 0,
      dailyRemaining: 120,
      drawdownRemaining: 312.5,
      targetEquity: 5_500,
      targetProgressPct: 0.1,
      profitLoss: 12.5,
      msUntilReset: 3_600_000,
    },
    ...o,
  }) as unknown as ChallengeState;

describe("terminal stats drawer", () => {
  it("defaults to collapsed and persists the Stats toggle", () => {
    const store = mem();
    expect(readStatsExpanded(store)).toBe(false);
    writeStatsExpanded(true, store);
    expect(store.data[STATS_EXPANDED_KEY]).toBe("1");
    expect(readStatsExpanded(store)).toBe(true);
    writeStatsExpanded(false, store);
    expect(readStatsExpanded(store)).toBe(false);
  });

  it("treats a missing or private store as collapsed", () => {
    expect(readStatsExpanded(null)).toBe(false);
    expect(readStatsExpanded({ getItem: () => { throw new Error("blocked"); } })).toBe(false);
  });

  it("shows the slim bar only when collapsed and the expanded HUD only when open", () => {
    expect(hudSurfaces(false)).toEqual({ slimBar: true, expandedHud: false });
    expect(hudSurfaces(true)).toEqual({ slimBar: false, expandedHud: true });
  });

  it("keeps the two-row slim bar on phones even if Stats was saved open", () => {
    expect(hudSurfaces(false, true)).toEqual({ slimBar: true, expandedHud: false });
    expect(hudSurfaces(true, true)).toEqual({ slimBar: true, expandedHud: false });
  });
});

describe("terminal order book collapse", () => {
  it("defaults to open and persists the collapsed preference", () => {
    const store = mem();
    expect(readOrderBookCollapsed(store)).toBe(false);
    writeOrderBookCollapsed(true, store);
    expect(store.data[ORDER_BOOK_COLLAPSED_KEY]).toBe("1");
    expect(readOrderBookCollapsed(store)).toBe(true);
    writeOrderBookCollapsed(false, store);
    expect(readOrderBookCollapsed(store)).toBe(false);
  });

  it("treats a missing or private store as open", () => {
    expect(readOrderBookCollapsed(null)).toBe(false);
    expect(readOrderBookCollapsed({ getItem: () => { throw new Error("blocked"); } })).toBe(false);
  });
});

describe("compact terminal HUD", () => {
  it("builds the DEMO badge, equity, and used/limit pairs from the challenge payload", () => {
    const m = compactHud(ch());
    expect(m.badge).toBe("DEMO · $5K");
    expect(m.equity).toBe(5_012.5);
    expect(pairUsd(m.targetClosed, m.targetLimit)).toBe("$0 / $500");
    expect(pairUsd(m.dailyUsed, m.dailyLimit)).toBe("$30 / $150");
    expect(pairUsd(m.drawdownUsed, m.drawdownLimit)).toBe("$0 / $300");
    expect(m.knightHp).toBeCloseTo(80);
    expect(m.phoenixHp).toBeCloseTo(90);
  });

  it("labels evaluation and funded accounts", () => {
    expect(compactHud(ch({ demo: false, stage: "evaluation" })).badge).toBe("EVAL · $5K");
    expect(compactHud(ch({ demo: false, stage: "funded", account: { startingBalance: 10_000, equity: 10_000 } })).badge).toBe("FUNDED · $10K");
  });

  it("reads the Rules v1.9.0 daily lock from the challenge or the risk block", () => {
    expect(dailyLocked(ch())).toBe(false);
    expect(dailyLocked(ch({ dailyLocked: true }))).toBe(true);
    expect(dailyLocked(ch({ risk: { ...ch().risk, dailyLocked: true } }))).toBe(true);
    expect(compactHud(ch({ dailyLocked: true })).locked).toBe(true);
  });
});
