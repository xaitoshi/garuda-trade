import { correctionsFromAdjustments, dailyLedger, fundedProgress, isScalingTier, levelProgress, limitsForTier, type FundedProgress } from "@garuda/risk-engine";
import type { Fill, Order } from "@garuda/sim-engine";
import type { Challenge } from "../store.js";
import type { Payout } from "../payouts.js";
import { explorerTx } from "../transparency.js";
import type { PublicHandle, TraderProfile } from "./handles.js";

export const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export const SIMULATED_PROOF = "Simulated fill against the Phoenix book. No venue transaction.";

export interface VenueFill {
  symbol: string;
  side?: string;
  size: number;
  price?: number;
  signature: string;
  ts: number;
}

export type TradeProof =
  | { kind: "venue"; signature: string; explorerUrl: string }
  | { kind: "simulated"; note: string };

export interface PublicTrade {
  id: string;
  pair: string;
  side: "long" | "short";
  /** Null when the fill has no stored stop. Never zero as a stand-in. */
  r: number | null;
  pnlUsd: number;
  accountSize: number;
  stage: "evaluation" | "funded";
  stageLabel: "Challenge" | "Funded";
  status: string;
  knight: string;
  tier: string;
  accountId: string;
  ts: number;
  proof: TradeProof;
}

export interface TraderSnapshot {
  handle: string;
  fid: number | null;
  winRate: number | null;
  wins: number;
  closedTrades: number;
  avgR: number | null;
  ratedTrades: number;
  /** Null when this process has no payout ledger. Zero only when the ledger was read and nothing was paid. */
  payoutsUsd: number | null;
  payoutCount: number | null;
  payoutsNote?: string;
  fundedAccounts: number;
  openOnGaruda: string | null;
}

export interface PayoutCard {
  id: string;
  amountUsd: number;
  status: string;
  createdAt: number;
  paidAt?: number;
  signature?: string;
  explorerUrl?: string;
  knight?: string;
  stageLabel?: "Challenge" | "Funded";
}

export interface ProgressCard {
  accountId: string;
  knight: string;
  tier: string;
  stageLabel: "Challenge" | "Funded";
  status: string;
  accountSize: number;
  balance: number;
  evaluation?: {
    closedProfit: number;
    targetProfit: number;
    targetMet: boolean;
    flat: boolean;
    tradingDays: number;
    minTradingDays: number;
    daysMet: boolean;
    bestDayShare: number | null;
    bestDayMet: boolean;
    bestDayMaxShare: number;
    eligible: boolean;
  };
  funded?: {
    level: number;
    label: string;
    profitSinceLevel: number;
    profitTarget: number;
    profitMet: boolean;
    payoutsSinceLevel: number;
    payoutsNeeded: number;
    payoutsMet: boolean;
    atCap: boolean;
    nextLabel?: string;
  };
}

export interface WeekRow {
  accountId: string;
  knight: string;
  tier: string;
  sumR: number;
  trades: number;
}

export interface HomeView {
  screen: "home";
  title: string;
  lede: string;
  links: { to: string; label: string }[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function netPnl(fill: Fill): number | null {
  if (!(fill.size > 0) || !(fill.closedSize > 0)) return null;
  return fill.realizedPnl - fill.fee * (fill.closedSize / fill.size);
}

/** Entry reconstructed from gross realized P&L (fees are stored separately on the fill). */
export function entryPrice(fill: Fill): number | null {
  if (!(fill.closedSize > 0) || !fill.closedDirection) return null;
  const per = fill.realizedPnl / fill.closedSize;
  if (!Number.isFinite(per)) return null;
  const entry = fill.closedDirection === "long" ? fill.price - per : fill.price + per;
  return entry > 0 && Number.isFinite(entry) ? entry : null;
}

function stopPrice(fill: Fill, orders: Iterable<Order>): number | null {
  const list = [...orders];
  for (const o of list) {
    if (o.id === fill.orderId && o.type === "stop" && o.triggerPrice !== undefined && o.triggerPrice > 0) return o.triggerPrice;
  }
  let best: Order | undefined;
  for (const o of list) {
    if (o.symbol !== fill.symbol || o.reduceOnly || o.stopLoss === undefined || !(o.stopLoss > 0)) continue;
    if (o.createdAt > fill.ts) continue;
    if (!best || o.createdAt > best.createdAt) best = o;
  }
  return best?.stopLoss ?? null;
}

/**
 * R = net P&L / (|entry − stop| × closed size). Null when no stop was stored.
 * A missing stop is not treated as zero R.
 */
export function rMultiple(fill: Fill, orders: Iterable<Order>): number | null {
  const entry = entryPrice(fill);
  const stop = stopPrice(fill, orders);
  const net = netPnl(fill);
  if (entry === null || stop === null || net === null) return null;
  const risk = Math.abs(entry - stop) * fill.closedSize;
  if (!(risk > 0) || !Number.isFinite(net)) return null;
  return net / risk;
}

export function isListed(c: Challenge): boolean {
  return Boolean(c.listing?.listed) && c.tier !== "demo";
}

export function stageLabel(stage: Challenge["stage"]): "Challenge" | "Funded" {
  return stage === "funded" ? "Funded" : "Challenge";
}

export function matchVenue(fill: Fill, venues: VenueFill[]): VenueFill | undefined {
  let best: VenueFill | undefined;
  let bestDt = Infinity;
  for (const v of venues) {
    if (v.symbol !== fill.symbol || !v.signature) continue;
    if (Math.abs(v.size - fill.size) > 1e-6) continue;
    if (v.price !== undefined && Math.abs(v.price - fill.price) > Math.max(0.01, Math.abs(fill.price) * 1e-4)) continue;
    const dt = Math.abs(v.ts - fill.ts);
    if (dt > 5_000 || dt >= bestDt) continue;
    best = v;
    bestDt = dt;
  }
  return best;
}

export function proofFor(fill: Fill, venues: VenueFill[]): TradeProof {
  const hit = matchVenue(fill, venues);
  if (!hit) return { kind: "simulated", note: SIMULATED_PROOF };
  return { kind: "venue", signature: hit.signature, explorerUrl: explorerTx(hit.signature) };
}

export function toPublicTrade(c: Challenge, fill: Fill, venues: VenueFill[]): PublicTrade | undefined {
  if (!isListed(c) || !(fill.closedSize > 0) || !fill.closedDirection) return undefined;
  const pnl = netPnl(fill);
  if (pnl === null) return undefined;
  const r = rMultiple(fill, c.account.orders.values());
  return {
    id: fill.id,
    pair: fill.symbol,
    side: fill.closedDirection,
    r: r === null ? null : round2(r),
    pnlUsd: round2(pnl),
    accountSize: c.account.startingBalance,
    stage: c.stage,
    stageLabel: stageLabel(c.stage),
    status: c.risk.status,
    knight: c.knight,
    tier: c.tier,
    accountId: c.id,
    ts: fill.ts,
    proof: proofFor(fill, venues),
  };
}

export function findTrade(challenges: Challenge[], id: string, venuesOf: (id: string) => VenueFill[]): PublicTrade | undefined {
  for (const c of challenges) {
    if (!isListed(c)) continue;
    const fill = c.account.fills.find((f) => f.id === id);
    if (!fill) continue;
    return toPublicTrade(c, fill, venuesOf(c.id));
  }
  return undefined;
}

export function weekBoard(challenges: Challenge[], now: number): { from: number; to: number; rows: WeekRow[] } {
  const from = now - WEEK_MS;
  const rows: WeekRow[] = [];
  for (const c of challenges) {
    if (!isListed(c)) continue;
    let sum = 0;
    let trades = 0;
    for (const fill of c.account.fills) {
      if (fill.ts < from || fill.ts > now) continue;
      const r = rMultiple(fill, c.account.orders.values());
      if (r === null) continue;
      sum += r;
      trades += 1;
    }
    if (trades === 0) continue;
    rows.push({ accountId: c.id, knight: c.knight, tier: c.tier, sumR: round2(sum), trades });
  }
  rows.sort((a, b) => b.sumR - a.sumR || a.knight.localeCompare(b.knight) || a.accountId.localeCompare(b.accountId));
  return { from, to: now, rows: rows.slice(0, 20) };
}

function closesOf(c: Challenge): { net: number; r: number | null }[] {
  const out: { net: number; r: number | null }[] = [];
  for (const fill of c.account.fills) {
    if (!(fill.closedSize > 0) || !fill.closedDirection) continue;
    const net = netPnl(fill);
    if (net === null) continue;
    out.push({ net, r: rMultiple(fill, c.account.orders.values()) });
  }
  return out;
}

export function traderSnapshot(profile: TraderProfile, challenges: Challenge[], payouts: Payout[] | null, origin: string): TraderSnapshot {
  const mine = challenges.filter((c) => c.wallet === profile.wallet && isListed(c));
  const closes = mine.flatMap(closesOf);
  const wins = closes.filter((c) => c.net > 0).length;
  const rated = closes.map((c) => c.r).filter((r): r is number => r !== null);
  const funded = mine.filter((c) => c.stage === "funded" && c.lifecycle !== "archived");
  const primary = funded[0] ?? mine[0];
  let payoutsUsd: number | null = null;
  let payoutCount: number | null = null;
  let payoutsNote: string | undefined;
  if (!payouts) {
    payoutsNote = "Payout ledger is not connected on this server.";
  } else {
    const ids = new Set(mine.map((c) => c.id));
    const paid = payouts.filter((p) => p.status === "paid" && ids.has(p.challengeId));
    payoutCount = paid.length;
    payoutsUsd = round2(paid.reduce((s, p) => s + p.amountUsd, 0));
  }
  return {
    handle: profile.handle,
    fid: profile.fid,
    winRate: closes.length === 0 ? null : wins / closes.length,
    wins,
    closedTrades: closes.length,
    avgR: rated.length === 0 ? null : round2(rated.reduce((s, r) => s + r, 0) / rated.length),
    ratedTrades: rated.length,
    payoutsUsd,
    payoutCount,
    ...(payoutsNote ? { payoutsNote } : {}),
    fundedAccounts: funded.length,
    openOnGaruda: primary ? `${origin}/a/${primary.id}` : null,
  };
}

export function payoutCard(p: Payout, challenges: Challenge[]): PayoutCard {
  const listed = challenges.find((c) => c.id === p.challengeId && isListed(c));
  return {
    id: p.id,
    amountUsd: p.amountUsd,
    status: p.status,
    createdAt: p.createdAt,
    ...(p.paidAt !== undefined ? { paidAt: p.paidAt } : {}),
    ...(p.signature ? { signature: p.signature, explorerUrl: explorerTx(p.signature) } : {}),
    ...(listed ? { knight: listed.knight, stageLabel: stageLabel(listed.stage) } : {}),
  };
}

/** Same cursors as ChallengeService.profitSinceLevel: fills and funding from the level-up index onward. */
function profitSinceLevel(c: Challenge): number {
  const sc = c.scaling;
  let n = 0;
  for (const f of c.account.fills.slice(sc?.fillsFrom ?? 0)) n += f.realizedPnl - f.fee;
  for (const p of c.account.fundingPayments.slice(sc?.fundingFrom ?? 0)) n -= p.amount;
  for (const a of c.account.adjustments) if (a.kind === "trade_correction" && a.ts >= (sc?.levelSince ?? 0)) n += a.amount;
  return n;
}

function evaluationView(c: Challenge): ProgressCard["evaluation"] {
  const progress: FundedProgress = fundedProgress({
    startingBalance: c.account.startingBalance,
    balance: c.account.balance,
    openPositions: c.account.positions.size,
    ledger: dailyLedger(c.account.fills, c.account.fundingPayments, undefined, correctionsFromAdjustments(c.account.adjustments)),
    bestDayMaxShare: limitsForTier(c.tier, c.stage, c.account.startingBalance).bestDayMaxShare,
  });
  return {
    closedProfit: round2(progress.closedProfit),
    targetProfit: round2(progress.targetProfit),
    targetMet: progress.targetMet,
    flat: progress.flat,
    tradingDays: progress.tradingDays,
    minTradingDays: progress.minTradingDays,
    daysMet: progress.daysMet,
    bestDayShare: progress.bestDay.share === null ? null : round2(progress.bestDay.share),
    bestDayMet: progress.bestDay.ok,
    bestDayMaxShare: progress.bestDay.maxShare,
    eligible: progress.eligible,
  };
}

export function progressCard(c: Challenge): ProgressCard | undefined {
  if (!isListed(c)) return undefined;
  const base: ProgressCard = {
    accountId: c.id,
    knight: c.knight,
    tier: c.tier,
    stageLabel: stageLabel(c.stage),
    status: c.risk.status,
    accountSize: c.account.startingBalance,
    balance: round2(c.account.balance),
  };
  if (c.stage === "evaluation") return { ...base, evaluation: evaluationView(c) };
  if (!isScalingTier(c.tier)) return base;
  const sc = c.scaling ?? { level: 1, levelSince: c.createdAt, payoutsSinceLevel: [], history: [] };
  const view = levelProgress({
    tier: c.tier,
    level: sc.level,
    profitSinceLevel: profitSinceLevel(c),
    payoutsSinceLevel: sc.payoutsSinceLevel.length,
  });
  return {
    ...base,
    funded: {
      level: view.level,
      label: view.label,
      profitSinceLevel: round2(view.profitSinceLevel),
      profitTarget: view.profitTarget,
      profitMet: view.profitMet,
      payoutsSinceLevel: view.payoutsSinceLevel,
      payoutsNeeded: view.payoutsNeeded,
      payoutsMet: view.payoutsMet,
      atCap: view.atCap,
      ...(view.next ? { nextLabel: view.next.label } : {}),
    },
  };
}

export function homeView(): HomeView {
  return {
    screen: "home",
    title: "Garuda",
    lede: "Verified results from Garuda accounts. Numbers come from the ledger. If a figure is missing, it is not published.",
    links: [
      { to: "/m/leaderboard", label: "Leaderboard" },
      { to: "/m/start", label: "Start a challenge" },
    ],
  };
}

export const publicProfile = (p: TraderProfile): PublicHandle => ({ handle: p.handle, fid: p.fid, updatedAt: p.updatedAt });
