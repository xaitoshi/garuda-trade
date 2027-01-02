import type { CombatEntry } from "./types";

export interface ActivityLine {
  ts: number;
  tone: "good" | "bad" | "warn" | "plain";
  title: string;
  detail?: string;
}

/** Trades have their own tab (History). */
const TRADES = new Set<CombatEntry["kind"]>(["strike", "scorch", "advance"]);
const LIMIT: Record<string, string> = { "Daily Loss": "daily loss limit", "Max Drawdown": "total loss limit" };
const MONEY = "(-?\\$\\d+(?:,\\d{3})*(?:\\.\\d+)?)";

type Rule = [RegExp, (m: RegExpExecArray) => Omit<ActivityLine, "ts">];
/** The stored lines are written in the game's voice. Each pattern matches one of them, without the knight's name in front. */
const RULES: Rule[] = [
  [/^rides out with ([\d,.]+) simulated USDC/, (m) => ({ tone: "plain", title: "Account opened", detail: `$${m[1]} to trade with` })],
  [new RegExp(`(\\d+)% of the (Daily Loss|Max Drawdown) buffer is gone, ${MONEY} left`), (m) => ({ tone: "warn", title: `${m[1]}% of the ${LIMIT[m[2]!]} used`, detail: `${m[3]} left` })],
  [new RegExp(`^falls, Wounded! (Daily Loss|Max Drawdown) limit breached at equity ${MONEY} \\(limit ${MONEY}\\)`), (m) => ({ tone: "bad", title: `Account failed: ${LIMIT[m[1]!]}`, detail: `Equity fell to ${m[2]}, the limit was ${m[3]}` })],
  [new RegExp(`^is locked: Daily Loss at equity ${MONEY} \\(floor ${MONEY}\\)`), (m) => ({ tone: "bad", title: "Locked for 24 hours: daily loss limit", detail: `Equity fell to ${m[1]}, the limit was ${m[2]}. New opens pause for 24 hours from the hit` })],
  [/^can only close or reduce until the position is flat/, () => ({ tone: "warn", title: "Closing out", detail: "New opens pause until the position is flat. A 24 hour lock starts then" })],
  [new RegExp(`^slays the boss! Closed balance ${MONEY}`), (m) => ({ tone: "good", title: "Challenge passed", detail: `Balance ${m[1]}. Claim your funded account` })],
  [/daily lock lifted/, () => ({ tone: "good", title: "Unlocked, you can trade again" })],
  [/^resting (buy|sell) for (\S+) (\S+) is (cancelled|trimmed to (\S+)): leverage cap/, (m) => ({ tone: "warn", title: m[5] ? `Order made smaller: ${m[1]} ${m[3]}` : `Order cancelled: ${m[1]} ${m[3]}`, detail: m[5] ? `${m[2]} became ${m[5]}, over the leverage limit` : "Over the leverage limit" })],
  [/^wakes from dormancy/, () => ({ tone: "plain", title: "Account active again" })],
  [/^falls dormant after (\d+) idle days/, (m) => ({ tone: "warn", title: "Account paused", detail: `No trades for ${m[1]} days` })],
  [/^is archived after (\d+) dormant days/, (m) => ({ tone: "bad", title: "Account closed", detail: `Paused for ${m[1]} days` })],
  [/^claims a funded account/, () => ({ tone: "plain", title: "Funded account requested", detail: "Under review" })],
  [/^funded claim is rejected/, () => ({ tone: "bad", title: "Funded account declined", detail: "After the risk review" })],
  [new RegExp(`^funded account is live: ${MONEY}`), (m) => ({ tone: "good", title: "Funded account opened", detail: m[1] })],
  [new RegExp(`^pays tribute: ${MONEY} of profit swept, balance back to ${MONEY}`), (m) => ({ tone: "plain", title: "Payout requested", detail: `${m[1]} of profit taken out, balance back to ${m[2]}` })],
  [new RegExp(`^payout is declined: ${MONEY}`), (m) => ({ tone: "warn", title: "Payout declined", detail: `${m[1]} returned to the balance` })],
  [/^earned (.+) but it is held: your funded accounts would pass the (\$[\d,]+) cap/, (m) => ({ tone: "warn", title: `${m[1]} is on hold`, detail: `Your funded accounts would go over ${m[2]} in total` })],
  [new RegExp(`^(?:graduates from .+? to|levels up to) (.+?): account ${MONEY}`), (m) => ({ tone: "good", title: `Moved up to ${m[1]}`, detail: `Account is now ${m[2]}` })],
  [/^is revived \(scar \d+, (\d+) revives left\) for (\$[\d.]+)/, (m) => ({ tone: "good", title: "Account revived", detail: `Paid ${m[2]}, ${m[1]} revives left` })],
];

/** What happened to the account, newest first, in plain words. A line no pattern knows is shown as it was written. */
export function activityLines(entries: CombatEntry[], knight: string): ActivityLine[] {
  const out: ActivityLine[] = [];
  for (const e of entries) {
    if (TRADES.has(e.kind)) continue;
    const text = knight && e.text.startsWith(knight) ? e.text.slice(knight.length).replace(/^'s/, "").trim() : e.text;
    // The limit resets every day at midnight. Only the end of a lock is news.
    if (e.kind === "dawn" && e.text.startsWith("The daily window rolled") && !e.text.includes("daily lock lifted")) continue;
    let line: Omit<ActivityLine, "ts"> | undefined;
    for (const [re, make] of RULES) {
      const m = re.exec(text);
      if (m) {
        line = make(m);
        break;
      }
    }
    out.push({ ts: e.ts, ...(line ?? { tone: "plain" as const, title: text ? text[0]!.toUpperCase() + text.slice(1) : e.text }) });
  }
  return out.reverse();
}
