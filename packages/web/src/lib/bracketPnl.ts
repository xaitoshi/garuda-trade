import { usdSigned } from "./format";

export type BracketSide = "long" | "short";

export interface ChartBracket {
  side: BracketSide;
  entry: number;
  size: number;
}

/**
 * Price PnL if a stop or take-profit fills.
 * Long: (exit − entry) × size. Short: the same move with the sign flipped.
 * Fees are not included. Returns undefined when a figure would not be a real order.
 */
export function bracketPnl(side: BracketSide, entry: number, exit: number, size: number): number | undefined {
  if (!Number.isFinite(entry) || !Number.isFinite(exit) || !Number.isFinite(size)) return undefined;
  if (!(entry > 0) || !(exit > 0) || !(size > 0)) return undefined;
  const raw = (exit - entry) * size;
  return side === "short" ? -raw : raw;
}

/** The same move as a percent of the entry price. Same sign as `bracketPnl`. */
export function bracketPnlPct(side: BracketSide, entry: number, exit: number): number | undefined {
  if (!Number.isFinite(entry) || !Number.isFinite(exit) || !(entry > 0) || !(exit > 0)) return undefined;
  const raw = ((exit - entry) / entry) * 100;
  return side === "short" ? -raw : raw;
}

/** Signed dollars, cents, the same shape as the chart tag: "+$48.20" / "-$21.10". */
export function formatBracketUsd(pnl: number): string {
  return usdSigned(pnl, 2);
}

/** Signed percent to two decimals: "+2.00%" / "-1.05%". */
export function formatBracketPct(pct: number): string {
  const sign = pct < 0 ? "-" : "+";
  return `${sign}${Math.abs(pct).toFixed(2)}%`;
}

/**
 * Entry the ticket estimates against.
 * Limit orders use the limit. Stop orders use the trigger. Market orders use the mark.
 * An empty price is undefined so the ticket does not invent a PnL from the mark.
 */
export function ticketEntryPrice(tab: "market" | "limit" | "stop", mark: number, limit: number, trigger: number): number | undefined {
  if (tab === "limit") return limit > 0 ? limit : undefined;
  if (tab === "stop") return trigger > 0 ? trigger : undefined;
  return mark > 0 ? mark : undefined;
}

/** Ticket estimate. Hidden for an empty size, a missing entry, a wrong-side price, or a reduce-only order (no bracket is sent). */
export function ticketBracketEstimate(opts: {
  side: BracketSide;
  entry: number | undefined;
  exit: number;
  size: number;
  wrongSide: boolean;
  reduceOnly: boolean;
  blocked?: boolean;
}): { pnl: number; pct: number } | undefined {
  if (opts.reduceOnly || opts.wrongSide || opts.blocked || opts.entry === undefined) return undefined;
  const pnl = bracketPnl(opts.side, opts.entry, opts.exit, opts.size);
  const pct = bracketPnlPct(opts.side, opts.entry, opts.exit);
  if (pnl === undefined || pct === undefined) return undefined;
  return { pnl, pct };
}

/** TP and SL chart tags only. Size is the order's remaining size. Entry is the open position's entry. */
export function chartBracket(
  kind: "buy" | "sell" | "tp" | "sl" | "stop",
  pos: { side: BracketSide; entryPrice: number } | undefined,
  remaining: number,
): ChartBracket | undefined {
  if (kind !== "tp" && kind !== "sl") return undefined;
  if (!pos || !(pos.entryPrice > 0) || !(remaining > 0)) return undefined;
  return { side: pos.side, entry: pos.entryPrice, size: remaining };
}

/** PnL at the tag's shown price. Pass the drag preview price while the tag is being dragged. */
export function tagPnl(bracket: ChartBracket | undefined, price: number): number | undefined {
  if (!bracket) return undefined;
  return bracketPnl(bracket.side, bracket.entry, price, bracket.size);
}
