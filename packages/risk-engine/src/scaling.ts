import { cents } from "./rules.js";
import {
  SCALING_RULES,
  levelSize,
  nextStep,
  tierLevelLabel,
  type ScalingTier,
  type TierLevel,
} from "@garuda/rules";

export {
  NEXT_TIER,
  SCALING_RULES,
  isScalingTier,
  levelSize,
  maxLevel,
  nextStep,
  scalingTable,
  tierLevelLabel,
  type ScalingTier,
  type TierLevel,
} from "@garuda/rules";

/**
 * Funded scaling (rulebook section 16). The ladder and the 5% / one-payout rule live in `@garuda/rules`.
 * This file keeps the progress view the engine attaches to an account.
 */

export interface LevelProgress {
  tier: ScalingTier;
  level: number;
  /** "Knight Lv.2" */
  label: string;
  size: number;
  /** Realized profit since the last level-up (fills net of fees and funding, payouts included). */
  profitSinceLevel: number;
  /** Profit needed: 5% of the current size. */
  profitTarget: number;
  profitMet: boolean;
  /** Completed payouts requested since the last level-up. */
  payoutsSinceLevel: number;
  payoutsNeeded: number;
  payoutsMet: boolean;
  /** Both conditions met. The level-up is applied when the book is flat. */
  eligible: boolean;
  /** Undefined at the Ascended cap (a single $25,000 level). */
  next?: TierLevel & { size: number; graduates: boolean; label: string };
  atCap: boolean;
}

export function levelProgress(a: { tier: ScalingTier; level: number; profitSinceLevel: number; payoutsSinceLevel: number }): LevelProgress {
  const size = levelSize(a.tier, a.level);
  const profitTarget = cents(size * SCALING_RULES.levelUpProfitPct);
  const n = nextStep(a.tier, a.level);
  const profitMet = a.profitSinceLevel >= profitTarget - 1e-9;
  const payoutsMet = a.payoutsSinceLevel >= SCALING_RULES.levelUpPayouts;
  return {
    tier: a.tier,
    level: a.level,
    label: tierLevelLabel(a.tier, a.level),
    size,
    profitSinceLevel: a.profitSinceLevel,
    profitTarget,
    profitMet,
    payoutsSinceLevel: a.payoutsSinceLevel,
    payoutsNeeded: SCALING_RULES.levelUpPayouts,
    payoutsMet,
    eligible: Boolean(n) && profitMet && payoutsMet,
    next: n ? { ...n, label: tierLevelLabel(n.tier, n.level) } : undefined,
    atCap: !n,
  };
}
