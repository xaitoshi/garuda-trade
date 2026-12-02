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

/** How long each example sits in the empty input before the next one. */
export const PLACEHOLDER_MS = 3000;

export function nextExampleIndex(index: number, count = CHAT_EXAMPLES.length): number {
  if (count <= 0) return 0;
  return (index + 1) % count;
}

/** Hold the visible example while the field is focused or already has text. */
export function placeholderPaused(text: string, focused: boolean): boolean {
  return focused || text.length > 0;
}

export interface StrategySuggestion {
  id: string;
  label: string;
  kind: "example" | "phrase";
}

const PHRASES: readonly { id: string; label: string }[] = [
  { id: "asset-btc", label: "BTC" },
  { id: "asset-eth", label: "ETH" },
  { id: "asset-sol", label: "SOL" },
  { id: "asset-eurusd", label: "EURUSD" },
  { id: "asset-gbpusd", label: "GBPUSD" },
  { id: "asset-usdjpy", label: "USDJPY" },
  { id: "tf-1m", label: "1m" },
  { id: "tf-5m", label: "5m" },
  { id: "tf-15m", label: "15m" },
  { id: "tf-30m", label: "30m" },
  { id: "tf-1h", label: "1h" },
  { id: "tf-4h", label: "4h" },
  { id: "tf-1d", label: "1d" },
  { id: "ind-rsi-long", label: "RSI < 30" },
  { id: "ind-rsi-short", label: "RSI > 70" },
  { id: "ind-ma", label: "10/30 MA cross" },
  { id: "ind-breakout", label: "breakout" },
  { id: "ind-lookback", label: "20 bar lookback" },
  { id: "risk-stop-1", label: "1% stop" },
  { id: "risk-stop-15", label: "1.5% stop" },
  { id: "risk-stop-2", label: "2% stop" },
  { id: "risk-stop-3", label: "3% stop" },
  { id: "risk-tp-4", label: "4% take profit" },
  { id: "range-30", label: "last 30 days" },
  { id: "range-45", label: "last 45 days" },
  { id: "range-60", label: "last 60 days" },
  { id: "range-90", label: "last 90 days" },
  { id: "tier-squire", label: "Squire" },
  { id: "tier-knight", label: "Knight" },
  { id: "tier-paladin", label: "Paladin" },
  { id: "tier-ascended", label: "Ascended" },
];

const CATALOG: StrategySuggestion[] = [
  ...CHAT_EXAMPLES.map((label, i) => ({ id: `example-${i}`, label, kind: "example" as const })),
  ...PHRASES.map((p) => ({ ...p, kind: "phrase" as const })),
];

function norm(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Client-side matches for the strategy box. No network. Empty text returns nothing (the placeholder covers that). */
export function matchSuggestions(query: string, limit = 5): StrategySuggestion[] {
  const q = norm(query);
  if (!q) return [];
  const tokens = q.split(" ").filter(Boolean);
  const ranked: { item: StrategySuggestion; score: number; order: number }[] = [];
  CATALOG.forEach((item, order) => {
    const label = norm(item.label);
    if (label === q) return;
    if (item.kind === "phrase" && q.includes(label)) return;
    const prefix = label.startsWith(q);
    const includes = label.includes(q);
    const allTokens = tokens.every((t) => label.includes(t));
    if (!prefix && !includes && !allTokens) return;
    let score = 0;
    if (item.kind === "example") score += 100;
    if (prefix) score += 80;
    if (includes) score += 40;
    if (allTokens) score += 20;
    ranked.push({ item, score, order });
  });
  ranked.sort((a, b) => b.score - a.score || a.order - b.order);
  return ranked.slice(0, Math.max(0, limit)).map((r) => r.item);
}

/** Dim completion shown after the caret when the highlighted row continues what was typed. */
export function ghostSuffix(text: string, suggestion: StrategySuggestion | undefined): string {
  if (!suggestion || !text) return "";
  if (!suggestion.label.toLowerCase().startsWith(text.toLowerCase())) return "";
  return suggestion.label.slice(text.length);
}

/** Full examples replace the box. A phrase completes the current word, or is appended. */
export function applySuggestion(text: string, suggestion: StrategySuggestion): string {
  const label = suggestion.label;
  if (!text.trim() || suggestion.kind === "example") return label;
  if (label.toLowerCase().startsWith(text.toLowerCase())) return label;
  const match = /^(.*?)(\S*)$/.exec(text);
  const head = match?.[1] ?? "";
  const token = match?.[2] ?? "";
  if (token && label.toLowerCase().startsWith(token.toLowerCase())) return head + label;
  if (text.endsWith(" ")) return text + label;
  if (text.trimEnd().endsWith(",")) return `${text.trimEnd()} ${label}`;
  return `${text.trimEnd()}, ${label}`;
}

export function splitMatch(label: string, query: string): { text: string; hit: boolean }[] {
  const q = query.trim();
  if (!q) return [{ text: label, hit: false }];
  const at = label.toLowerCase().indexOf(q.toLowerCase());
  if (at < 0) return [{ text: label, hit: false }];
  return [
    { text: label.slice(0, at), hit: false },
    { text: label.slice(at, at + q.length), hit: true },
    { text: label.slice(at + q.length), hit: false },
  ].filter((part) => part.text.length > 0);
}

export interface SuggestKeyState {
  open: boolean;
  index: number;
  count: number;
  text: string;
}

export interface SuggestKeyResult {
  open: boolean;
  index: number;
  prevent: boolean;
  accept?: "suggestion" | "example";
  submit?: boolean;
  dismiss?: boolean;
}

/** Keyboard contract for the strategy box. Shift+Tab and Shift+Enter keep their normal jobs. */
export function reduceSuggestKey(state: SuggestKeyState, key: string, shift = false): SuggestKeyResult {
  const idle = { open: state.open, index: state.index, prevent: false };
  if (state.open && state.count > 0) {
    if (key === "ArrowDown") return { open: true, index: (state.index + 1) % state.count, prevent: true };
    if (key === "ArrowUp") return { open: true, index: (state.index - 1 + state.count) % state.count, prevent: true };
    if (key === "Escape") return { open: false, index: state.index, prevent: true, dismiss: true };
    if (!shift && (key === "Enter" || key === "Tab")) return { open: false, index: state.index, prevent: true, accept: "suggestion" };
  }
  if (!state.text.trim() && key === "Tab" && !shift) return { open: false, index: state.index, prevent: true, accept: "example" };
  if (key === "Enter" && !shift) return { ...idle, prevent: true, submit: true };
  return idle;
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
