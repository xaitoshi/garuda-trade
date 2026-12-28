import { describe, expect, it } from "vitest";
import { accountStatus } from "../src/lib/accountStatus";
import type { ChallengeState } from "../src/lib/types";

const acct = (risk: object = {}, path: object | null = {}, top: object = {}) => ({
  status: "active", stage: "evaluation", demo: false,
  risk: { startingBalance: 5000, equity: 5000, drawdownUsedPct: 0, dailyUsedPct: 0, drawdownRemaining: 300, dailyRemaining: 150, ...risk },
  pathToFunded: path && { targetProfit: 500, closedProfit: 0, targetMet: false, tradingDays: 0, minTradingDays: 3, flat: true, eligible: false, ...path },
  ...top,
}) as unknown as ChallengeState;
const say = (...a: Parameters<typeof acct>) => { const s = accountStatus(acct(...a)); return `${s.title} | ${s.note}`; };

describe("account status line", () => {
  it("says what to do next", () => {
    expect(say()).toBe("Ready to trade | Make $500 to get funded.");
    expect(say({}, { closedProfit: 120, tradingDays: 1 })).toBe("On track | $380 to go until you pass.");
    expect(say({}, { closedProfit: -50, tradingDays: 1 })).toBe("Keep going | $550 to go until you pass.");
    expect(say({}, { closedProfit: 420, tradingDays: 2 })).toBe("Almost there | $80 to go until you pass.");
    expect(say({}, { closedProfit: 510, targetMet: true, tradingDays: 2 })).toBe("Target reached | Trade on 1 more day to pass.");
    expect(say({}, { closedProfit: 510, targetMet: true, tradingDays: 3, flat: false })).toBe("Target reached | Close your open positions to pass.");
  });
  it("danger comes before progress", () => {
    expect(say({ drawdownUsedPct: 0.8, drawdownRemaining: 60 }, { closedProfit: 420, tradingDays: 2 })).toBe("Close to the limit | Only $60 left before the account fails.");
    expect(say({ dailyUsedPct: 0.9, dailyRemaining: 15 })).toContain("Careful today");
    expect(say({ dailyLocked: true, drawdownUsedPct: 0.9 })).toContain("Locked for today");
    expect(say({ dailyLocked: true }, {}, { status: "wounded" })).toContain("Account failed");
  });
  it("a funded account talks about payouts", () => {
    expect(say({ equity: 5400 }, null, { stage: "funded" })).toBe("Funded and in profit | You are up $400. Request a payout in Payouts.");
    expect(say({ equity: 4990 }, null, { stage: "funded" })).toContain("Make a profit");
  });
});
