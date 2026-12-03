import type { BacktestStats, ParsedSpec, TemplateSpec } from "./api";
import { ApiError } from "./api";
import { num, usd, usdSigned } from "./format";

export const CHAT_SOON = "Chat backtesting coming soon";

export const CHAT_EXAMPLES = [
  "Buy BTC when RSI < 30, 2% stop, 4% take profit, last 90 days",
  "ETH, 1h, last 30 days, 10/30 MA cross, 1.5% stop, Knight",
  "Breakout on EURUSD, 4h, 20 bar lookback, last 60 days",
  "Short SOL when RSI > 70, 3% stop, last 45 days",
] as const;

/** How long each example stays in the empty composer before the next one. */
export const PLACEHOLDER_MS = 3200;

export function exampleAt(index: number, examples: readonly string[] = CHAT_EXAMPLES): string {
  const n = examples.length;
  if (!n) return "";
  return examples[((index % n) + n) % n]!;
}

/** Examples that contain the query, excluding an exact match. Empty query returns nothing so the placeholder can rotate. */
export function suggestExamples(query: string, examples: readonly string[] = CHAT_EXAMPLES): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return examples.filter((ex) => ex.toLowerCase().includes(q) && ex.toLowerCase() !== q).slice(0, 4);
}

/** The untyped tail of the first example that starts with the query. */
export function ghostSuffix(query: string, examples: readonly string[] = CHAT_EXAMPLES): string {
  if (!query || !query.trim()) return "";
  const hit = examples.find((ex) => ex.length > query.length && ex.toLowerCase().startsWith(query.toLowerCase()));
  return hit ? hit.slice(query.length) : "";
}

export interface StatItem {
  label: string;
  value: string;
  tone?: "up" | "dn";
}

/** The headline numbers, formatted once so the chat card and the results pane agree. */
export function statItems(s: BacktestStats): StatItem[] {
  const pnlTone = s.pnl > 0 ? "up" : s.pnl < 0 ? "dn" : undefined;
  return [
    { label: "PnL", value: `${usdSigned(s.pnl, 2)} (${s.pnlPct >= 0 ? "+" : ""}${num(s.pnlPct, 2)}%)`, tone: pnlTone },
    { label: "Win rate", value: s.winRate === null ? "No closed trades" : `${num(s.winRate * 100, 1)}% (${s.wins} of ${s.roundTrips})` },
    { label: "Max drawdown", value: `${usd(s.maxDrawdown, 2)} (${num(s.maxDrawdownPct, 2)}%)`, tone: s.maxDrawdown > 0 ? "dn" : undefined },
    { label: "Fees", value: usd(s.fees, 2) },
    { label: "Fills", value: `${s.fills}${s.openPosition ? ", one still open" : ""}` },
    { label: "Funding", value: s.funding === "applied" ? "Applied" : "Not in this data" },
  ];
}

function templateLine(t: TemplateSpec): string {
  const side = t.side && t.side !== "long" ? `${t.side} ` : "";
  const parts: string[] = [];
  if (t.name === "rsi") {
    parts.push(`${side}RSI(${t.period ?? 14})`);
    if (t.side !== "short") parts.push(`long below ${t.entryBelow ?? 30}`);
    if (t.side === "short" || t.side === "both") parts.push(`short above ${t.entryAbove ?? 70}`);
    if (t.exitLevel !== undefined) parts.push(`exit at ${t.exitLevel}`);
    else if (!t.stopLossPct && !t.takeProfitPct) parts.push("exit at 50");
  } else if (t.name === "ma_cross") {
    parts.push(`${side}MA cross ${t.fast ?? 10}/${t.slow ?? 30}`);
  } else {
    parts.push(`${side}breakout ${t.lookback ?? 20} bars`);
  }
  return parts.join(", ");
}

/** Plain rows for the "what ran" card. Every field of the spec is shown, nothing is hidden. */
export function specRows(spec: ParsedSpec, range?: { from: number; to: number }): [string, string][] {
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const when = spec.lastDays ? `Last ${spec.lastDays} days` : range ? `${day(range.from)} to ${day(range.to)}` : spec.from && spec.to ? `${day(spec.from)} to ${day(spec.to)}` : "";
  const rows: [string, string][] = [
    ["Market", `${spec.symbol} ${spec.timeframe}`],
    ["Range", when],
    ["Account", spec.tier],
    ["Entry", templateLine(spec.template)],
    ["Stop", spec.template.stopLossPct ? `${spec.template.stopLossPct}% from entry` : "None"],
    ["Take profit", spec.template.takeProfitPct ? `${spec.template.takeProfitPct}% from entry` : "None"],
    ["Size", spec.template.notionalUsd ? `$${spec.template.notionalUsd}` : "10% of the account"],
  ];
  if (spec.spreadBps !== undefined || spec.slippageBps !== undefined) rows.push(["Costs", `spread ${spec.spreadBps ?? "default"} bps, slippage ${spec.slippageBps ?? "default"} bps`]);
  return rows.filter(([, v]) => v);
}

/** What the chat shows when a send fails. The form always remains available. */
export function chatErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 401) return "Sign in to use chat backtesting.";
    if (e.status === 503 && e.code === "chat_disabled") return CHAT_SOON;
    if (e.status === 429) {
      const secs = (e.detail as { retryAfterSeconds?: number } | undefined)?.retryAfterSeconds;
      return secs && e.code !== "chat_budget_exhausted" ? `${e.message} Try again in ${secs}s.` : e.message;
    }
    return e.message;
  }
  return e instanceof Error ? e.message : "Something went wrong";
}
