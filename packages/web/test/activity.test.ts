import { describe, expect, it } from "vitest";
import { riskEventToCombat } from "../../risk-engine/src/combat-log";
import { activityLines } from "../src/lib/activity";
import type { CombatEntry } from "../src/lib/types";

const ctx = { knight: "Sir Lag", startingBalance: 5000 };
const line = (e: CombatEntry) => activityLines([e], ctx.knight)[0];
const say = (text: string, kind: CombatEntry["kind"] = "dawn") => line({ ts: 1, kind, text: `Sir Lag${text}` });

describe("activity", () => {
  // Written by the real risk engine, so a change of its wording fails here instead of showing the game text.
  const ev = (e: object) => line(riskEventToCombat(ctx, { ts: 1, ...e } as never) as CombatEntry);
  it("puts risk events in plain words", () => {
    expect(ev({ type: "warning", rule: "daily_loss", level: 0.8, remaining: 30 })).toMatchObject({ tone: "warn", title: "80% of the daily loss limit used", detail: "$30 left" });
    expect(ev({ type: "breach", rule: "max_drawdown", equity: 4690, floor: 4700 })).toMatchObject({ tone: "bad", title: "Account failed: total loss limit", detail: "Equity fell to $4,690, the limit was $4,700" });
    expect(ev({ type: "daily_lock", equity: 4849, floor: 4850 })?.title).toBe("Locked until 00:00 UTC: daily loss limit");
    expect(ev({ type: "pass", equity: 5510, balance: 5510, targetEquity: 5500 })).toMatchObject({ tone: "good", title: "Challenge passed" });
    expect(ev({ type: "day_reset", wasDailyLocked: true, dailyLossLimit: 150, dailyFloor: 4700 })?.title).toBe("Unlocked, you can trade again");
    expect(ev({ type: "day_reset", wasDailyLocked: false, dailyLossLimit: 150, dailyFloor: 4700 })).toBeUndefined();
  });
  it("puts account events in plain words", () => {
    expect(say(" rides out with 5,000 simulated USDC. Daily limit 3%, drawdown 6% static, boss at +10%")).toMatchObject({ title: "Account opened", detail: "$5,000 to trade with" });
    expect(say(" is revived (scar 1, 2 revives left) for $29.00")).toMatchObject({ title: "Account revived", detail: "Paid $29.00, 2 revives left" });
    expect(say("'s funded account is live: $5,000, 80% profit split")).toMatchObject({ title: "Funded account opened", detail: "$5,000" });
    expect(say(" pays tribute: $400 of profit swept, balance back to $5,000", "tribute")?.title).toBe("Payout requested");
    expect(say(" levels up to Squire Lv.2: account $7,500, drawdown floor $7,050")).toMatchObject({ title: "Moved up to Squire Lv.2", detail: "Account is now $7,500" });
    expect(say("'s resting buy for 10 SOL is cancelled: leverage cap", "warning")?.title).toBe("Order cancelled: buy SOL");
  });
  it("leaves trades to History, keeps unknown lines, newest first", () => {
    const rows = activityLines([
      { ts: 1, kind: "tribute", text: "Payout of $40 sent" },
      { ts: 2, kind: "strike", text: "Sir Lag strikes for +$96 (SOL long closed)" },
      { ts: 3, kind: "dawn", text: "Sir Lag wakes from dormancy" },
    ], "Sir Lag");
    expect(rows.map((r) => r.title)).toEqual(["Account active again", "Payout of $40 sent"]);
  });
});
