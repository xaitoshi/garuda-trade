/**
 * Garuda Trading Rules, as code. The numbers live in `@garuda/rules` (packages/rules/src/published.ts).
 * This module re-exports them and keeps the functions the engine calls. Section numbers refer to docs/trading-rules.md.
 */

export type { TierId, TierSpec } from "@garuda/rules";
export {
  ACCOUNT_CAPS,
  COMMON_RULES,
  DEMO_RULES,
  DORMANCY,
  ENTITY,
  FUNDED_LIVE_MARKETS,
  COMPUTE_LEVERAGE,
  COMPUTE_MIN_NOTIONAL_USD,
  isComputeMarket,
  PRE_IPO_MARKETS,
  PRE_IPO_LEVERAGE_BY_SYMBOL,
  PRE_IPO_MIN_NOTIONAL_USD,
  isPreIpoMarket,
  isPolymarketEvalMarket,
  PAYOUT_ECONOMICS,
  PHOENIX_FEE_RATES,
  REVIVE_RULES,
  RULES_CHANGELOG,
  RULES_VERSION,
  SOURCE_URL,
  PAID_TIER_ORDER,
  TIER_IDS,
  TIER_ORDER,
  TIERS,
  bestDayMaxShareForTier,
  bestDayRuleEnabled,
  cents,
  publishedRules,
  TREASURY,
  TREASURY_RPC,
  TREASURY_USDC_MINT,
  TREASURY_VAULT,
} from "@garuda/rules";

import { COMMON_RULES, TIERS, bestDayMaxShareForTier, cents, type TierId } from "@garuda/rules";

export type Stage = "evaluation" | "funded";

export interface RiskLimits {
  startingBalance: number;
  dailyLossPct: number;
  maxDrawdownPct: number;
  /** null in the funded stage (no target). */
  profitTargetPct: number | null;
  /** Path to Funded (evaluation): minimum UTC trading days before a pass. */
  minTradingDays: number;
  /** Path to Funded: best-day consistency share (soft gate on pass and on payouts). 1 or more disables the gate. */
  bestDayMaxShare: number;
  warningLevels: readonly number[];
}

/**
 * Risk limits for an account. `size` overrides the tier's account size: a funded account that has levelled up
 * (Funded scaling) measures its 6% floor and 3% daily limit from its CURRENT level's size.
 */
export function limitsForTier(tier: TierId, stage: Stage = "evaluation", size?: number): RiskLimits {
  const spec = TIERS[tier];
  return {
    startingBalance: size ?? spec.accountSize,
    dailyLossPct: COMMON_RULES.dailyLossPct,
    maxDrawdownPct: COMMON_RULES.maxDrawdownPct,
    profitTargetPct: stage === "evaluation" ? COMMON_RULES.profitTargetPct : null,
    minTradingDays: COMMON_RULES.minTradingDays,
    bestDayMaxShare: bestDayMaxShareForTier(tier),
    warningLevels: COMMON_RULES.warningLevels,
  };
}

/** Static max-drawdown equity floor (§7): start x (1 - 6%). */
export function drawdownFloor(startingBalance: number, maxDrawdownPct: number = COMMON_RULES.maxDrawdownPct): number {
  return cents(startingBalance * (1 - maxDrawdownPct));
}

/** Profit-target balance (§9): the CLOSED balance must reach this. */
export function targetEquity(startingBalance: number, profitTargetPct: number = COMMON_RULES.profitTargetPct): number {
  return cents(startingBalance * (1 + profitTargetPct));
}

