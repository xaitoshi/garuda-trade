/**
 * Mock math for the /calm demo. No orders, no API.
 * Challenge floors come from @garuda/rules. The 10x cap is the rulebook figure
 * for BTC, ETH and SOL (docs/trading-rules.md); the web app does not import the risk engine.
 */
import { COMMON_RULES, TIERS } from "@garuda/rules";

export const CALM_TIER = TIERS.squire;
export const ACCOUNT_SIZE = CALM_TIER.accountSize;
export const DAILY_LOSS_PCT = COMMON_RULES.dailyLossPct;
export const MAX_DRAWDOWN_PCT = COMMON_RULES.maxDrawdownPct;
export const DAILY_LOSS_USD = ACCOUNT_SIZE * DAILY_LOSS_PCT;
export const MAX_DRAWDOWN_USD = ACCOUNT_SIZE * MAX_DRAWDOWN_PCT;
export const DAILY_FLOOR = ACCOUNT_SIZE - DAILY_LOSS_USD;
export const DRAWDOWN_FLOOR = ACCOUNT_SIZE - MAX_DRAWDOWN_USD;

/** Rulebook cap for the three majors shown on this demo. */
export const MAJOR_LEVERAGE_CAP = 10;

export type CalmSide = "long" | "short";
export type CalmMarket = "BTC" | "ETH" | "SOL";

export const CALM_MARKETS: Record<CalmMarket, { mark: number; tick: number; digits: number }> = {
  BTC: { mark: 97_240, tick: 20, digits: 0 },
  ETH: { mark: 3_412.4, tick: 1, digits: 1 },
  SOL: { mark: 178.42, tick: 0.1, digits: 2 },
};

export interface CalmPlan {
  side: CalmSide;
  entry: number;
  stop: number;
  target: number;
}

export interface CalmSize {
  size: number;
  riskUsd: number;
  rewardUsd: number;
  notional: number;
  leverage: number;
  capped: boolean;
  rMultiple: number;
}

export function snapPrice(price: number, tick: number): number {
  if (!(tick > 0) || !Number.isFinite(price)) return price;
  return Math.round(price / tick) * tick;
}

export function ladderLevels(mark: number, tick: number, count = 21): number[] {
  const mid = snapPrice(mark, tick);
  const half = Math.floor(count / 2);
  const levels: number[] = [];
  for (let i = half; i >= -half; i--) levels.push(snapPrice(mid + i * tick, tick));
  return levels;
}

/** Resting size in 0..1. Heavier near the mark, slow breath from `phase`. */
export function restingWeight(price: number, mark: number, phase: number): number {
  const dist = Math.abs(price - mark) / Math.max(mark, 1);
  const near = Math.exp(-dist * 90);
  const wave = 0.62 + 0.38 * Math.sin(price * 0.013 + phase);
  return Math.min(1, Math.max(0.08, near * wave));
}

/**
 * Drag up from entry: long, target follows the pointer, stop sits at one third
 * of the reward so the default shape is 3R. Drag down: short, same ratio.
 */
export function planFromDrag(entry: number, pointer: number, tick: number): CalmPlan {
  const at = snapPrice(pointer, tick);
  if (at >= entry) {
    const target = Math.max(at, snapPrice(entry + tick, tick));
    const reward = target - entry;
    return { side: "long", entry, stop: snapPrice(entry - reward / 3, tick), target };
  }
  const target = Math.min(at, snapPrice(entry - tick, tick));
  const reward = entry - target;
  return { side: "short", entry, stop: snapPrice(entry + reward / 3, tick), target };
}

export function defaultPlan(market: CalmMarket): CalmPlan {
  const { mark, tick } = CALM_MARKETS[market];
  const entry = snapPrice(mark, tick);
  return planFromDrag(entry, entry + tick * 15, tick);
}

export function sizeFromRisk(opts: {
  equity: number;
  riskPct: number;
  entry: number;
  stop: number;
  target: number;
  leverageCap: number;
}): CalmSize {
  const stopDist = Math.abs(opts.entry - opts.stop);
  const rewardDist = Math.abs(opts.target - opts.entry);
  const wantedRisk = Math.max(0, opts.equity * opts.riskPct);
  const empty: CalmSize = { size: 0, riskUsd: 0, rewardUsd: 0, notional: 0, leverage: 0, capped: false, rMultiple: 0 };
  if (!(opts.entry > 0) || !(stopDist > 0) || !(opts.equity > 0)) return empty;

  let size = wantedRisk / stopDist;
  let notional = size * opts.entry;
  const maxNotional = opts.equity * Math.max(1, opts.leverageCap);
  let capped = false;
  if (notional > maxNotional) {
    size = maxNotional / opts.entry;
    notional = maxNotional;
    capped = true;
  }
  const riskUsd = size * stopDist;
  const rewardUsd = size * rewardDist;
  const leverage = notional / opts.equity;
  const rMultiple = riskUsd > 0 ? rewardUsd / riskUsd : 0;
  return { size, riskUsd, rewardUsd, notional, leverage, capped, rMultiple };
}

/** Isolated-style liquidation, ignoring fees and maintenance margin. Demo only. */
export function liquidationPrice(side: CalmSide, entry: number, leverage: number): number {
  const lev = Math.max(1, leverage);
  return side === "long" ? entry * (1 - 1 / lev) : entry * (1 + 1 / lev);
}

/** Price where this position's loss equals the remaining daily-loss budget. */
export function dailyLossPrice(side: CalmSide, entry: number, size: number, budgetUsd: number): number {
  if (!(size > 0)) return entry;
  const dist = budgetUsd / size;
  return side === "long" ? entry - dist : entry + dist;
}

/** Bracket payoff: flat beyond stop and target, linear in between. */
export function payoffAt(plan: CalmPlan, size: number, price: number): number {
  if (!(size > 0)) return 0;
  if (plan.side === "long") {
    const px = Math.min(plan.target, Math.max(plan.stop, price));
    return (px - plan.entry) * size;
  }
  const px = Math.max(plan.target, Math.min(plan.stop, price));
  return (plan.entry - px) * size;
}

export function formatCalmPrice(price: number, digits: number): string {
  return price.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function formatCalmUsd(n: number, digits = 0): string {
  const abs = Math.abs(n);
  const body = abs.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${n < 0 ? "-" : ""}$${body}`;
}

export function formatCalmSize(size: number, market: CalmMarket): string {
  const digits = market === "BTC" ? 4 : market === "ETH" ? 3 : 2;
  return `${size.toFixed(digits)} ${market}`;
}
