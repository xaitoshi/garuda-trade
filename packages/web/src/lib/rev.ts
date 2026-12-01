/**
 * Client-side rev and cost projection.
 * Prices and the level-up sizes are the live rules as of 1 Dec 2026.
 * Percent inputs are plain numbers: 5 means 5%, not 0.05.
 * Demo is free and is not a tier here.
 */

import { usd } from "./format";

export const TIER_IDS = ["squire", "knight", "paladin", "ascended"] as const;
export type TierId = (typeof TIER_IDS)[number];

export interface TierDef {
  id: TierId;
  name: string;
  size: number;
  fee: number;
  /** Sizes at which the three A3 level-ups happen, then the account breaches. */
  levels: readonly number[];
}

/** Squire / Knight / Paladin graduate on the third level-up. Ascended steps +$5k. */
export const TIERS: readonly TierDef[] = [
  { id: "squire", name: "Squire", size: 5_000, fee: 39, levels: [5_000, 6_666.67, 8_333.33] },
  { id: "knight", name: "Knight", size: 10_000, fee: 79, levels: [10_000, 11_666.67, 13_333.33] },
  { id: "paladin", name: "Paladin", size: 15_000, fee: 119, levels: [15_000, 18_333.33, 21_666.67] },
  { id: "ascended", name: "Ascended", size: 25_000, fee: 200, levels: [25_000, 30_000, 35_000] },
];

export const PAYOUT_SPLIT = 0.8;
export const STATIC_FLOOR = 0.06;
export const LEVEL_GROSS = 0.05;

export type PayoutModel = "A0" | "A1" | "A2" | "A3" | "customUsd" | "customPct";
export type CostMode = "today" | "routing" | "stacked";

export interface RevInputs {
  buys: Record<TierId, number>;
  /** 5 means 5% of challenges become funded. */
  fundedPct: number;
  /** 100 means every funded account is paid. The rest breach at the 6% floor unpaid. */
  paidSharePct: number;
  payoutModel: PayoutModel;
  /** Dollars per paid account when the model is Custom $. */
  customUsd: number;
  /** 5 means 5% of that tier's starting size when the model is Custom %. */
  customPct: number;
  costMode: CostMode;
  /** Mirror multiplier. Used only when cost mode is Routing ON. */
  mirrorM: number;
  /** 25 means 25% of failed buyers revive once. */
  revivePct: number;
  /** Dollars that are not in any source: infra, KYC, gas, mint, support, team. */
  otherCosts: number;
}

export const DEFAULT_INPUTS: RevInputs = {
  buys: { squire: 100, knight: 0, paladin: 0, ascended: 0 },
  fundedPct: 5,
  paidSharePct: 100,
  payoutModel: "A1",
  customUsd: 0,
  customPct: 4,
  costMode: "today",
  mirrorM: 0.1,
  revivePct: 0,
  otherCosts: 0,
};

export interface TierResult {
  id: TierId;
  name: string;
  size: number;
  fee: number;
  reviveFee: number;
  a3Paid: number;
  buys: number;
  revives: number;
  funded: number;
  paid: number;
  unpaid: number;
  payoutPerPaid: number;
  revenue: number;
  payoutCost: number;
  venueCost: number;
  cost: number;
  net: number;
  /** Revenue / funded, or fee / pass rate when this tier has no buys. */
  breakevenPerFunded: number | null;
  breakevenPctOfSize: number | null;
}

export interface Scenario {
  tiers: TierResult[];
  buys: number;
  revives: number;
  funded: number;
  paid: number;
  unpaid: number;
  revenue: number;
  payoutCost: number;
  venueCost: number;
  tierCost: number;
  otherCosts: number;
  totalCost: number;
  net: number;
  netPerChallenge: number | null;
  marginPct: number | null;
  /** Trading cost (payout + drawdown/venue) per funded account. */
  costPerFunded: number | null;
}

export interface LevelTail {
  ascendedGross: number;
  ascendedPaid: number;
  squirePathGross: number;
  squirePathPaid: number;
}

export function roundCents(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

function n0(n: number): number {
  return Number.isFinite(n) ? n : 0;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n0(n)));
}

export function tierById(id: TierId): TierDef {
  const tier = TIERS.find((t) => t.id === id);
  if (!tier) throw new Error(`unknown tier ${id}`);
  return tier;
}

/** 80% of 5% of the three level sizes. Not a flat percent of the original size. */
export function a3Paid(levels: readonly number[]): number {
  const gross = LEVEL_GROSS * levels.reduce((sum, size) => sum + size, 0);
  return roundCents(PAYOUT_SPLIT * gross);
}

export function reviveFee(fee: number): number {
  return roundCents(PAYOUT_SPLIT * fee);
}

export function payoutPerPaid(tier: TierDef, input: Pick<RevInputs, "payoutModel" | "customUsd" | "customPct">): number {
  switch (input.payoutModel) {
    case "A0":
      return 0;
    case "A1":
      return roundCents(0.04 * tier.size);
    case "A2":
      return roundCents(0.08 * tier.size);
    case "A3":
      return a3Paid(tier.levels);
    case "customUsd":
      return roundCents(Math.max(0, n0(input.customUsd)));
    case "customPct":
      return roundCents((Math.max(0, n0(input.customPct)) / 100) * tier.size);
    default: {
      const _never: never = input.payoutModel;
      return _never;
    }
  }
}

function venueRaw(mode: CostMode, m: number, size: number, funded: number, paid: number, payout: number): number {
  if (mode === "today") return 0;
  if (mode === "stacked") return STATIC_FLOOR * size * funded;
  const gross = payout / PAYOUT_SPLIT;
  return m * STATIC_FLOOR * size * funded - m * paid * gross;
}

function breakevenPerFunded(tier: TierDef, buys: number, funded: number, revenue: number, fundedPct: number): number | null {
  if (buys <= 0) {
    if (fundedPct <= 0) return null;
    return roundCents((tier.fee * 100) / fundedPct);
  }
  if (funded > 0) return roundCents(revenue / funded);
  return null;
}

export function project(input: RevInputs): Scenario {
  const fundedPct = clamp(input.fundedPct, 0, 100);
  const p = fundedPct / 100;
  const q = clamp(input.paidSharePct, 0, 100) / 100;
  const r = clamp(input.revivePct, 0, 100) / 100;
  const m = Math.max(0, n0(input.mirrorM));
  const otherCosts = roundCents(Math.max(0, n0(input.otherCosts)));

  const tiers: TierResult[] = TIERS.map((tier) => {
    const buys = Math.max(0, n0(input.buys[tier.id]));
    const revives = buys * (1 - p) * r;
    const funded = (buys + revives) * p;
    const paid = funded * q;
    const unpaid = funded - paid;
    const perPaid = payoutPerPaid(tier, input);
    const revenue = roundCents(buys * tier.fee + revives * PAYOUT_SPLIT * tier.fee);
    const payoutCost = roundCents(paid * perPaid);
    const venueCost = roundCents(venueRaw(input.costMode, m, tier.size, funded, paid, perPaid));
    const cost = roundCents(payoutCost + venueCost);
    const net = roundCents(revenue - cost);
    const be = breakevenPerFunded(tier, buys, funded, revenue, fundedPct);
    return {
      id: tier.id,
      name: tier.name,
      size: tier.size,
      fee: tier.fee,
      reviveFee: reviveFee(tier.fee),
      a3Paid: a3Paid(tier.levels),
      buys,
      revives,
      funded,
      paid,
      unpaid,
      payoutPerPaid: perPaid,
      revenue,
      payoutCost,
      venueCost,
      cost,
      net,
      breakevenPerFunded: be,
      breakevenPctOfSize: be == null ? null : (be / tier.size) * 100,
    };
  });

  const sum = (pick: (t: TierResult) => number) => tiers.reduce((acc, t) => acc + pick(t), 0);
  const revenue = roundCents(sum((t) => t.revenue));
  const payoutCost = roundCents(sum((t) => t.payoutCost));
  const venueCost = roundCents(sum((t) => t.venueCost));
  const tierCost = roundCents(sum((t) => t.cost));
  const totalCost = roundCents(tierCost + otherCosts);
  const net = roundCents(revenue - totalCost);
  const buys = sum((t) => t.buys);
  const funded = sum((t) => t.funded);
  return {
    tiers,
    buys,
    revives: sum((t) => t.revives),
    funded,
    paid: sum((t) => t.paid),
    unpaid: sum((t) => t.unpaid),
    revenue,
    payoutCost,
    venueCost,
    tierCost,
    otherCosts,
    totalCost,
    net,
    netPerChallenge: buys > 0 ? net / buys : null,
    marginPct: revenue !== 0 ? (net / revenue) * 100 : null,
    costPerFunded: funded > 0 ? tierCost / funded : null,
  };
}

/** Ascended Lv.1 → Lv.16, and Squire all the way to Ascended Lv.16. Minimums the level-up rule requires. */
export function levelUpTail(): LevelTail {
  const ascendedSizes = Array.from({ length: 15 }, (_, i) => 25_000 + 5_000 * i);
  const ascendedGross = LEVEL_GROSS * ascendedSizes.reduce((a, b) => a + b, 0);
  // Squire, Knight and Paladin each level three times to reach Ascended Lv.1. Ascended's own 15 steps are not in that ladder.
  const ladder = TIERS.filter((tier) => tier.id !== "ascended").flatMap((tier) => tier.levels);
  const squirePathGross = LEVEL_GROSS * ladder.reduce((a, b) => a + b, 0) + ascendedGross;
  return {
    ascendedGross: roundCents(ascendedGross),
    ascendedPaid: roundCents(PAYOUT_SPLIT * ascendedGross),
    squirePathGross: roundCents(squirePathGross),
    squirePathPaid: roundCents(PAYOUT_SPLIT * squirePathGross),
  };
}

export function netByPaidShare(input: RevInputs, steps = 21): { paidSharePct: number; net: number }[] {
  const n = Math.max(2, steps);
  const out: { paidSharePct: number; net: number }[] = [];
  for (let i = 0; i < n; i++) {
    const paidSharePct = (100 * i) / (n - 1);
    out.push({ paidSharePct, net: project({ ...input, paidSharePct }).net });
  }
  return out;
}

export function netByPayoutPct(input: RevInputs, maxPct: number, step = 0.5): { pctOfSize: number; net: number }[] {
  const end = Math.max(0, maxPct);
  const out: { pctOfSize: number; net: number }[] = [];
  const count = Math.max(1, Math.round(end / step));
  for (let i = 0; i <= count; i++) {
    const pctOfSize = roundCents((end * i) / count);
    out.push({
      pctOfSize,
      net: project({ ...input, payoutModel: "customPct", customPct: pctOfSize }).net,
    });
  }
  return out;
}

/** Payout percent of starting size where the swept curve crosses zero. Null when payouts do not move net. */
export function breakevenPayoutPctOfSize(input: RevInputs): number | null {
  const at = (pct: number) => project({ ...input, payoutModel: "customPct", customPct: pct }).net;
  const n0net = at(0);
  const slope = at(1) - n0net;
  if (Math.abs(slope) < 0.005) return null;
  if (n0net === 0) return 0;
  if (n0net < 0 && slope < 0) return null;
  if (n0net > 0 && slope > 0) return null;
  let lo = 0;
  let hi = 1;
  let hiNet = at(hi);
  for (let guard = 0; n0net * hiNet > 0 && hi < 500 && guard < 12; guard++) {
    hi *= 2;
    hiNet = at(hi);
  }
  if (n0net * hiNet > 0) return null;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (n0net * at(mid) <= 0) hi = mid;
    else lo = mid;
  }
  return (lo + hi) / 2;
}

/** The current payout, expressed as a percent of starting size across paid accounts. */
export function currentPayoutPctOfSize(input: RevInputs): number | null {
  const scenario = project(input);
  let paidSize = 0;
  for (const tier of scenario.tiers) paidSize += tier.paid * tier.size;
  if (paidSize <= 0) return scenario.paid > 0 ? 0 : null;
  return (scenario.payoutCost / paidSize) * 100;
}

export function payoutAxisMax(breakeven: number | null, marker: number | null): number {
  const need = Math.max(24, breakeven ?? 0, marker ?? 0);
  const padded = Math.ceil(need * 1.2);
  return Math.min(80, Math.max(24, padded));
}

export function formatUsd(n: number): string {
  if (!Number.isFinite(n)) return "—";
  const cents = roundCents(n);
  const whole = Math.abs(cents - Math.round(cents)) < 0.001;
  return usd(cents, whole ? 0 : 2);
}

export function formatCount(n: number): string {
  if (!Number.isFinite(n)) return "—";
  return (Math.round(n * 100) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });
}

export function formatPct(n: number, digits = 1): string {
  if (!Number.isFinite(n)) return "—";
  return `${n.toFixed(digits)}%`;
}

/** 15.6, 15.867 and 16.0 — enough places to tell the tiers apart, without trailing zeros past one decimal. */
export function formatBePct(n: number | null): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const rounded = Math.round(n * 1000) / 1000;
  let text = rounded.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
  if (!text.includes(".")) text += ".0";
  return `${text}%`;
}
