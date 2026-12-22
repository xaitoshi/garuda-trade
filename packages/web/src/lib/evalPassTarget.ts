import type { ChallengeState, Position } from "./types";

/**
 * How far the profit-target price may sit from the entry or the mark before it is hidden.
 * A level beyond a double (or under a half) is not drawn at all.
 */
export const EVAL_TARGET_PRICE_SPAN = 2;

/** Where a target that is already allowed on the chart is drawn. */
export type EvalTargetPlacement = "line" | "above" | "below";

/**
 * `priceY` is the target's pixel on the plot, 0 at the top. `paneHeight` is the plot height.
 * Inside the plot the gold line is drawn. Past the top or bottom edge the chip pins there,
 * and the price scale is left to the candles and the resting orders.
 */
export function evalTargetPlacement(priceY: number, paneHeight: number): EvalTargetPlacement | undefined {
  if (!Number.isFinite(priceY) || !Number.isFinite(paneHeight) || !(paneHeight > 0)) return undefined;
  if (priceY < 0) return "above";
  if (priceY > paneHeight) return "below";
  return "line";
}

/** Visible chip. Does not say the evaluation passes. */
export const EVAL_TARGET_LABEL = "Profit target";

/** Tooltip and accessible name. Names the other Path to Funded gates. */
export const EVAL_TARGET_TITLE =
  "Closing this whole position here reaches the profit target on closed profit. It does not pass the evaluation by itself. A pass also needs a flat book, the minimum trading days, and the best-day rule.";

/** Pixel Knight has no best-day gate, so the tooltip names only the remaining pass requirements. */
export const EVAL_TARGET_TITLE_NO_BEST_DAY =
  "Closing this whole position here reaches the profit target on closed profit. It does not pass the evaluation by itself. A pass also needs a flat book and the minimum trading days.";

export function evalTargetTitle(bestDayMaxShare?: number): string {
  return bestDayMaxShare !== undefined && bestDayMaxShare >= 1 ? EVAL_TARGET_TITLE_NO_BEST_DAY : EVAL_TARGET_TITLE;
}

export interface EvalPassTarget {
  /** Exit price at which closing this whole position realizes `gap`. */
  price: number;
  /** Closed profit still needed. Fee-free price PnL, the same figure the TP/SL tags show. */
  gap: number;
}

export interface EvalTargetAccount {
  stage: "evaluation" | "funded";
  status: "active" | "passed" | "wounded";
  /** Closed balance: starting balance + realized PnL − fees paid − funding paid. */
  balance: number;
  /** Closed-balance target. Null when the account has no profit target. */
  targetBalance: number | null;
  /** True when the closed balance is already at the target. */
  targetMet: boolean;
  positions: Pick<Position, "symbol" | "side" | "size" | "entryPrice" | "markPrice">[];
}

/**
 * Price where closing this position realizes exactly `gap` of fee-free PnL.
 * Long: entry + gap / size (above entry). Short: entry − gap / size (below entry).
 * Hidden when the price is not a positive finite number inside the 2× band of the entry or the mark.
 */
export function evalPassTargetPrice(args: {
  side: "long" | "short";
  entry: number;
  size: number;
  gap: number;
  mark?: number;
}): EvalPassTarget | undefined {
  const { side, entry, size, gap, mark } = args;
  if (side !== "long" && side !== "short") return undefined;
  if (!Number.isFinite(entry) || !Number.isFinite(size) || !Number.isFinite(gap)) return undefined;
  if (!(entry > 0) || !(size > 0) || !(gap > 0)) return undefined;
  const price = side === "long" ? entry + gap / size : entry - gap / size;
  if (!Number.isFinite(price) || !(price > 0)) return undefined;
  const near = (ref: number | undefined) =>
    ref !== undefined && Number.isFinite(ref) && ref > 0 && price >= ref / EVAL_TARGET_PRICE_SPAN && price <= ref * EVAL_TARGET_PRICE_SPAN;
  if (!near(entry) && !near(mark)) return undefined;
  return { price, gap };
}

/**
 * The chart level for `symbol` on this account, or undefined when it should not be drawn.
 * Only the position on `symbol` is used. Other markets stay open, so their open PnL is not in the gap.
 * `mark` is the live price when the terminal has one; otherwise the position's mark is used for the band.
 */
export function evalPassTargetForAccount(account: EvalTargetAccount, symbol: string, mark?: number): EvalPassTarget | undefined {
  if (account.stage !== "evaluation" || account.status !== "active") return undefined;
  if (account.targetMet || account.targetBalance === null || !Number.isFinite(account.targetBalance)) return undefined;
  if (!Number.isFinite(account.balance)) return undefined;
  const pos = account.positions.find((p) => p.symbol === symbol);
  if (!pos) return undefined;
  return evalPassTargetPrice({
    side: pos.side,
    entry: pos.entryPrice,
    size: pos.size,
    gap: account.targetBalance - account.balance,
    mark: mark ?? pos.markPrice,
  });
}

/** Map a challenge snapshot onto the inputs the chart level needs. Funded accounts have no target. */
export function evalTargetAccountFromChallenge(
  c: Pick<ChallengeState, "stage" | "status" | "account" | "pathToFunded" | "risk" | "positions">,
): EvalTargetAccount {
  const path = c.pathToFunded ?? null;
  const targetBalance = path?.targetBalance ?? (c.stage === "evaluation" ? c.risk.targetEquity : null);
  const targetMet = path ? path.targetMet : c.risk.targetProgressPct !== null && c.risk.targetProgressPct >= 1;
  return {
    stage: c.stage,
    status: c.status,
    balance: c.account.balance,
    targetBalance,
    targetMet,
    positions: c.positions,
  };
}
