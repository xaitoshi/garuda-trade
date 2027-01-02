/**
 * Published Garuda rules. This file is the only copy of the numbers.
 * The risk engine and the web app import it. /verify renders it.
 * Source: docs/trading-rules.md. A change here is a changelog entry below.
 */

export const RULES_VERSION = "1.9.0";

export const SOURCE_URL = "https://github.com/xaitoshi/garuda-trade/blob/main/packages/rules/src/published.ts";

export const ENTITY = {
  name: "Garuda",
  legalName: "Garuda",
  site: "https://garuda.markets",
  venue: "Phoenix Perps (Solana)",
  signIn: "Privy (wallet or email-to-wallet)",
} as const;

/** Buy-page order. Pixel Knight sits between Demo and Squire and is not the $10,000 Knight. */
export const TIER_ORDER = ["demo", "pixel_knight", "squire", "knight", "paladin", "ascended"] as const;
export type TierId = (typeof TIER_ORDER)[number];
/** Paid tiers in buy-page order. */
export const PAID_TIER_ORDER = ["pixel_knight", "squire", "knight", "paladin", "ascended"] as const satisfies readonly Exclude<TierId, "demo">[];

export interface TierSpec {
  id: TierId;
  name: string;
  accountSize: number;
  /** USDC. 0 for the free demo. */
  fee: number;
  /** 20% off the tier fee. */
  reviveFee: number;
  payouts: boolean;
}

/** Targets, drawdowns, daily loss, split. One-step, static drawdown. */
export const COMMON_RULES = {
  /** 3% of the balance at the start of the current rolling 24h window, measured on equity. Soft lock: flatten, cancel rests, pause opens for 24 hours from the hit. The account stays alive. */
  dailyLossPct: 0.03,
  /** Hitting the daily floor locks trading for 24 hours from the hit. It does not fail the account. */
  dailyLossSoftLock: true,
  /** Static, from the current account size, never trails. Sole hard breach: the account is wounded. */
  maxDrawdownPct: 0.06,
  /** 10% of starting balance, evaluation only, closed balance, no time limit. */
  profitTargetPct: 0.1,
  minTradingDays: 3,
  bestDayMaxShare: 0.5,
  /** 80% of profit to the trader. */
  profitSplit: 0.8,
  minPayoutUsd: 20,
  warningLevels: [0.5, 0.8] as const,
  /** Lock length after a daily-loss hit. There is no fixed daily reset clock. */
  dailyLockHours: 24,
} as const;

/**
 * Best-day consistency share for a tier. 1 or more disables the gate on the pass and on payouts
 * (see payout.ts). Pixel Knight has no consistency rule; every other tier keeps the 50% rulebook share.
 */
export function bestDayMaxShareForTier(tier: TierId): number {
  return tier === "pixel_knight" ? 1 : COMMON_RULES.bestDayMaxShare;
}

/** True when the best-day consistency gate is on. */
export const bestDayRuleEnabled = (maxShare: number): boolean => maxShare < 1;

export const TIERS: Record<TierId, TierSpec> = {
  demo: { id: "demo", name: "Demo", accountSize: 5_000, fee: 0, reviveFee: 0, payouts: false },
  pixel_knight: { id: "pixel_knight", name: "Pixel Knight", accountSize: 1_000, fee: 10, reviveFee: 8, payouts: true },
  squire: { id: "squire", name: "Squire", accountSize: 5_000, fee: 39, reviveFee: 31.2, payouts: true },
  knight: { id: "knight", name: "Knight", accountSize: 10_000, fee: 79, reviveFee: 63.2, payouts: true },
  paladin: { id: "paladin", name: "Paladin", accountSize: 15_000, fee: 119, reviveFee: 95.2, payouts: true },
  ascended: { id: "ascended", name: "Ascended", accountSize: 25_000, fee: 200, reviveFee: 160, payouts: true },
};

export const TIER_IDS: TierId[] = [...TIER_ORDER];

export const REVIVE_RULES = { discount: 0.2, maxPerKnight: 3, cooldownHours: 24 } as const;

export const ACCOUNT_CAPS = { evaluationAggregateUsd: 200_000, fundedAggregateUsd: 300_000 } as const;

export const DORMANCY = { dormantAfterDays: 90, archiveAfterDays: 365 } as const;

export const DEMO_RULES = { restartCooldownMs: 3_600_000, idleResetDays: 30 } as const;

export const PHOENIX_FEE_RATES = { takerFeeRate: 0.00035, makerFeeRate: 0.00005 } as const;

/**
 * What a payout does to the trading account. This is Garuda's rule, not Vanta's.
 * The sweep removes the full gross profit. The trader is paid `profitSplit` of it in USDC.
 * Account equity falls by the gross profit. Do not change this without a version bump.
 */
export const PAYOUT_ECONOMICS = {
  split: COMMON_RULES.profitSplit,
  sweepsGrossProfit: true,
  resetsBalanceToAccountSize: true,
  /** A payout reduces account equity by the full closed profit. The USDC sent is 80% of that profit. */
  reducesAccountEquity: true,
  neverReducesEquity: false,
  statement:
    "A payout sweeps the full closed profit off the account and resets the balance to the account size. You are paid 80% of that profit in USDC. The account equity falls by the whole profit. A payout is not added on top of the balance.",
} as const;

export const SCALING_RULES = {
  levelUpProfitPct: 0.05,
  levelUpPayouts: 1,
  ascendedStepUsd: 5_000,
  ascendedMaxUsd: 25_000,
} as const;

/** Funded ladder. Pixel Knight passes into a funded $1,000 account and does not scale. */
export type ScalingTier = Exclude<TierId, "demo" | "pixel_knight">;

export const NEXT_TIER: Record<ScalingTier, ScalingTier | undefined> = {
  squire: "knight",
  knight: "paladin",
  paladin: "ascended",
  ascended: undefined,
};

/** FX markets the firm will route when funded live routing is on. Also on the sim whitelist at 25x. */
export const FUNDED_LIVE_MARKETS = ["EURUSD", "GBPUSD", "USDJPY"] as const;

/**
 * Every Phoenix FX perp on the sim whitelist (class fx, FX_LEVERAGE). The first three are the funded routing default; the
 * four Phoenix listed on 2026-12-15 (USDKRW, USDCHF, USDCAD, AUDUSD) are evaluation-only until Anthony adds them to the
 * FUNDED_LIVE_MARKETS allowlist (docs/prd/phoenix-fx-markets.md).
 */
export const FX_MARKETS = [...FUNDED_LIVE_MARKETS, "USDKRW", "USDCHF", "USDCAD", "AUDUSD"] as const;

export const FX_LEVERAGE = 25;

/**
 * Polymarket Perps GPU-hour markets. Evaluation and demo only: they are not Phoenix markets and
 * must never be added to FUNDED_LIVE_MARKETS (docs/prd/polymarket-compute-markets.md).
 */
export const COMPUTE_MARKETS = ["H100", "H200", "B200", "B300"] as const;

export const COMPUTE_LEVERAGE = 3;

export const COMPUTE_MIN_NOTIONAL_USD = 10;

export function isComputeMarket(symbol: string): boolean {
  const s = symbol.trim().toUpperCase().replace(/-?(PERP|USD)$/, "");
  return (COMPUTE_MARKETS as readonly string[]).includes(s);
}

/**
 * Polymarket Perps AI Pre-IPO markets. Evaluation and demo only.
 * Caps follow each instrument's Polymarket max leverage (docs/prd/polymarket-eval-markets.md).
 */
export const PRE_IPO_MARKETS = ["OPENAI", "ANT", "DEEPSEEK", "DATABRICKS", "PERPLEXITY", "COGNITION", "CBRS", "UNITREE"] as const;

export const PRE_IPO_LEVERAGE_BY_SYMBOL: Readonly<Record<(typeof PRE_IPO_MARKETS)[number], number>> = {
  OPENAI: 10,
  ANT: 10,
  DEEPSEEK: 3,
  DATABRICKS: 3,
  PERPLEXITY: 3,
  COGNITION: 3,
  CBRS: 10,
  UNITREE: 10,
};

export const PRE_IPO_MIN_NOTIONAL_USD = 10;

export function isPreIpoMarket(symbol: string): boolean {
  const s = symbol.trim().toUpperCase().replace(/-?(PERP|USD)$/, "");
  return (PRE_IPO_MARKETS as readonly string[]).includes(s);
}

export function isPolymarketEvalMarket(symbol: string): boolean {
  return isComputeMarket(symbol) || isPreIpoMarket(symbol);
}

export const RULES_CHANGELOG: readonly { date: string; version: string; changes: readonly string[] }[] = [
  {
    date: "2027-01-02",
    version: "1.9.0",
    changes: [
      "Daily loss is measured on a rolling 24-hour window that starts at the first trade. There is no fixed daily reset time.",
      "Hitting the 3% daily floor flattens positions and locks new opens for 24 hours from the moment of the hit. The account stays alive. The terminal shows a live countdown to unlock.",
    ],
  },
  {
    date: "2026-12-22",
    version: "1.8.0",
    changes: [
      "Daily loss (3% of start-of-day balance, equity, 00:00 UTC) is a soft daily lock: open positions flatten, resting orders cancel, and new opens pause until 00:00 UTC. The account stays alive and resumes automatically at the reset.",
      "Max drawdown (6% static) is the sole hard breach. Hitting it still wounds the account, including on the same tick as a daily-loss hit.",
    ],
  },
  {
    date: "2026-12-22",
    version: "1.7.0",
    changes: [
      "Pixel Knight has no best-day consistency rule on the evaluation pass or on funded payouts. Squire, Knight, Paladin, Ascended and Demo keep best day at most 50%.",
    ],
  },
  {
    date: "2026-12-18",
    version: "1.6.0",
    changes: [
      "Pixel Knight: $1,000 account, $10 fee, $8 revive. Same percentages as Squire. A pass opens a funded $1,000 account with an 80% split and a $20 minimum payout. It does not scale.",
    ],
  },
  {
    date: "2026-12-02",
    version: "1.5.0",
    changes: [
      "Ascended is a single $25,000 level. There is no scaling above it.",
    ],
  },
  {
    date: "2026-12-02",
    version: "1.4.0",
    changes: [
      "A passed challenge is claimed, then an admin risk review opens the funded account. No documents are collected before funded trading.",
      "Pass rules are unchanged: 10% closed profit, flat, 3 UTC days, best day at most 50%.",
    ],
  },
  {
    date: "2026-11-30",
    version: "1.3.0",
    changes: [
      "Rules numbers now live in packages/rules/src/published.ts. The engine and the site import that file.",
      "EURUSD, GBPUSD and USDJPY are on the whitelist at 25x. Funded live routing, when switched on, sends only the configured allowlist (these three by default).",
      "Documented, not changed: a payout resets the account balance to its size, so equity falls by the gross profit. The trader is paid 80%.",
    ],
  },
  {
    date: "2026-11-11",
    version: "1.2.0",
    changes: [
      "Funded level-up: 5% closed profit of the current size and one paid payout since the last level.",
      "Squire 5000 / 6666.67 / 8333.33, Knight 10000 / 11666.67 / 13333.33, Paladin 15000 / 18333.33 / 21666.67, then Ascended. Ascended adds 5000 up to 100000.",
      "Drawdown and daily loss reset to the new size. The split stays 80%.",
    ],
  },
  {
    date: "2026-11-11",
    version: "1.1.0",
    changes: [
      "Profit target counts closed balance only. Flat to pass. At least 3 UTC trading days. Best day at most 50% of profitable days.",
      "Funded account opens only after the trader claims it and the risk review passes.",
      "Fees: Squire 39, Knight 79, Paladin 119, Ascended 200.",
    ],
  },
  {
    date: "2026-11-04",
    version: "1.0.0",
    changes: [
      "One-step challenge: 10% target, 3% daily loss, 6% static drawdown, 80% split, no time limit.",
    ],
  },
];

export function cents(x: number): number {
  return Math.round(x * 100) / 100;
}

export function maxLevel(tier: ScalingTier): number {
  if (tier === "ascended") return 1 + Math.round((SCALING_RULES.ascendedMaxUsd - TIERS.ascended.accountSize) / SCALING_RULES.ascendedStepUsd);
  return 3;
}

export const isScalingTier = (t: TierId): t is ScalingTier => t !== "demo" && t !== "pixel_knight";

export function levelSize(tier: ScalingTier, level: number): number {
  const lv = Math.max(1, Math.min(maxLevel(tier), Math.floor(level)));
  const base = TIERS[tier].accountSize;
  if (tier === "ascended") return cents(base + (lv - 1) * SCALING_RULES.ascendedStepUsd);
  const next = TIERS[NEXT_TIER[tier]!].accountSize;
  return cents(base + ((next - base) * (lv - 1)) / 3);
}

export interface TierLevel {
  tier: ScalingTier;
  level: number;
}

export function nextStep(tier: ScalingTier, level: number): (TierLevel & { size: number; graduates: boolean }) | undefined {
  if (level < maxLevel(tier)) return { tier, level: level + 1, size: levelSize(tier, level + 1), graduates: false };
  const up = NEXT_TIER[tier];
  if (!up) return undefined;
  return { tier: up, level: 1, size: levelSize(up, 1), graduates: true };
}

export const tierLevelLabel = (tier: ScalingTier, level: number): string => `${TIERS[tier].name} Lv.${level}`;

export function scalingTable(): { tier: ScalingTier; name: string; levels: { level: number; size: number }[]; graduatesTo?: ScalingTier }[] {
  return (["squire", "knight", "paladin", "ascended"] as const).map((tier) => ({
    tier,
    name: TIERS[tier].name,
    levels: Array.from({ length: maxLevel(tier) }, (_, i) => ({ level: i + 1, size: levelSize(tier, i + 1) })),
    graduatesTo: NEXT_TIER[tier],
  }));
}

/** The rules block /verify and GET /rules share. No live data. */
export function publishedRules() {
  return {
    version: RULES_VERSION,
    source: SOURCE_URL,
    entity: ENTITY,
    common: COMMON_RULES,
    tiers: TIERS,
    bestDayMaxShareByTier: Object.fromEntries(TIER_ORDER.map((tier) => [tier, bestDayMaxShareForTier(tier)])) as Record<TierId, number>,
    scaling: SCALING_RULES,
    ladder: scalingTable(),
    payoutEconomics: PAYOUT_ECONOMICS,
    changelog: RULES_CHANGELOG,
    fundedLiveMarkets: FUNDED_LIVE_MARKETS,
    accountCaps: ACCOUNT_CAPS,
    revive: REVIVE_RULES,
  };
}
