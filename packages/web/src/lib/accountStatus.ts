import type { ChallengeState } from "./types";
import { usd } from "./format";

export interface AccountStatus {
  title: string;
  note: string;
  tone: "good" | "bad" | "warn" | "plain";
}

const money = (n: number) => usd(n, n % 1 && n < 100 ? 2 : 0);

/** Where the account stands and what to do next, in one short line. The first thing that matters wins. */
export function accountStatus(c: ChallengeState): AccountStatus {
  const r = c.risk, p = c.pathToFunded;
  if (c.status === "wounded") return { title: "Account failed", note: "It hit a loss limit. Revive it to keep trading.", tone: "bad" };
  if (c.status === "passed") return { title: "Challenge passed", note: "Claim your funded account.", tone: "good" };
  if (c.lockOnFlatArmed && !r.dailyLocked) return { title: "Closing out", note: "New opens are paused until the position is flat. Closing and reducing still work.", tone: "warn" };
  if (r.dailyLocked) return { title: "Daily lock", note: "The daily loss limit was hit. New opens pause for 24 hours from that moment.", tone: "warn" };
  if (r.drawdownUsedPct >= 0.7) return { title: "Close to the limit", note: `Only ${money(r.drawdownRemaining)} left before the account fails.`, tone: "bad" };
  if (r.dailyUsedPct >= 0.7) return { title: "Careful", note: `${money(r.dailyRemaining)} left before new opens pause for 24 hours.`, tone: "warn" };
  if (c.stage === "funded") {
    const profit = r.equity - r.startingBalance;
    return profit > 0 ? { title: "Funded and in profit", note: `You are up ${money(profit)}. Request a payout in Payouts.`, tone: "good" } : { title: "Funded", note: "Make a profit, then request a payout.", tone: "plain" };
  }
  if (p) {
    const left = p.targetProfit - p.closedProfit, days = p.minTradingDays - p.tradingDays;
    if (p.eligible) return { title: c.demo ? "Demo cleared" : "You made it", note: c.demo ? "You met every rule. Try a challenge." : "Every rule is met.", tone: "good" };
    if (p.targetMet) {
      if (days > 0) return { title: "Target reached", note: `Trade on ${days} more ${days === 1 ? "day" : "days"} to pass.`, tone: "good" };
      if (!p.flat) return { title: "Target reached", note: "Close your open positions to pass.", tone: "good" };
      return { title: "Target reached", note: "Your best day is too big a share of the profit. Keep trading to even it out.", tone: "good" };
    }
    if (p.closedProfit / p.targetProfit >= 0.8) return { title: "Almost there", note: `${money(left)} to go until you pass.`, tone: "good" };
    if (p.tradingDays === 0) return { title: "Ready to trade", note: c.demo ? `Make ${money(p.targetProfit)} to clear the demo.` : `Make ${money(p.targetProfit)} to get funded.`, tone: "plain" };
    return { title: p.closedProfit >= 0 ? "On track" : "Keep going", note: `${money(left)} to go until you pass.`, tone: "plain" };
  }
  return { title: "Ready to trade", note: "", tone: "plain" };
}
