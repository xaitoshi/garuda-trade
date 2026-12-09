import type { Fill } from "@garuda/sim-engine";
import type { Challenge } from "../store.js";
import type { Payout } from "../payouts.js";
import { explorerTx } from "../transparency.js";
import { entryPrice, isListed, netPnl, proofFor, rMultiple, stageLabel, type TradeProof, type VenueFill } from "../farcaster/cards.js";

/**
 * Garuda Social cards (docs/prd/garuda-social.md, sections 5 and 10).
 * Every number on a card is read from Garuda's own records at post time. The client only sends an id.
 * Phase 1 has Tier 1 (Garuda native) only.
 */
export type SocialCard = TradeCard | PayoutSocialCard;

export interface TradeCard {
  kind: "trade";
  verification: "T1";
  /** The fill id. */
  id: string;
  pair: string;
  side: "long" | "short";
  /** Null when the fill has no stored stop. Never zero as a stand-in. */
  r: number | null;
  pnlUsd: number;
  /** P&L as a share of the account's starting balance. */
  pnlPct: number;
  entry: number | null;
  exit: number;
  size: number;
  accountSize: number;
  stage: "evaluation" | "funded";
  stageLabel: "Challenge" | "Funded";
  status: string;
  knight: string;
  tier: string;
  ts: number;
  /** Only for accounts the owner listed publicly. */
  accountId?: string;
  proof: TradeProof;
}

export interface PayoutSocialCard {
  kind: "payout";
  verification: "T1";
  id: string;
  amountUsd: number;
  paidAt: number;
  stageLabel: "Challenge" | "Funded";
  knight: string;
  accountSize: number;
  /** Only when the owner chose to show their wallet on that account: the payout transaction names it. */
  explorerUrl?: string;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const round4 = (n: number) => Math.round(n * 10000) / 10000;

/** A closed fill (it reduced exposure) on a paid account. Demo accounts never produce cards. */
export function closedFill(f: Fill): boolean {
  return f.closedSize > 0 && Boolean(f.closedDirection) && netPnl(f) !== null;
}

export function tradeCard(c: Challenge, fill: Fill, venues: VenueFill[]): TradeCard | undefined {
  if (c.tier === "demo" || !closedFill(fill)) return undefined;
  const pnl = netPnl(fill)!;
  const r = rMultiple(fill, c.account.orders.values());
  const entry = entryPrice(fill);
  const listed = isListed(c);
  const proof = proofFor(fill, venues);
  return {
    kind: "trade",
    verification: "T1",
    id: fill.id,
    pair: fill.symbol,
    side: fill.closedDirection!,
    r: r === null ? null : round2(r),
    pnlUsd: round2(pnl),
    pnlPct: c.account.startingBalance > 0 ? round4(pnl / c.account.startingBalance) : 0,
    entry: entry === null ? null : round2(entry),
    exit: fill.price,
    size: fill.closedSize,
    accountSize: c.account.startingBalance,
    stage: c.stage,
    stageLabel: stageLabel(c.stage),
    status: c.risk.status,
    knight: c.knight,
    tier: c.tier,
    ts: fill.ts,
    ...(listed ? { accountId: c.id } : {}),
    // A venue signature points at the account's onchain activity; unlisted accounts keep it private.
    proof: listed || proof.kind === "simulated" ? proof : { kind: "simulated", note: "Executed on the venue. The account is not public, so the transaction is not shown." },
  };
}

export function payoutSocialCard(p: Payout, c: Challenge): PayoutSocialCard | undefined {
  if (p.status !== "paid" || c.tier === "demo" || p.challengeId !== c.id) return undefined;
  return {
    kind: "payout",
    verification: "T1",
    id: p.id,
    amountUsd: round2(p.amountUsd),
    paidAt: p.paidAt ?? p.createdAt,
    stageLabel: stageLabel(c.stage),
    knight: c.knight,
    accountSize: c.account.startingBalance,
    ...(p.signature && c.listing?.showWallet ? { explorerUrl: explorerTx(p.signature) } : {}),
  };
}

export interface ProfileStats {
  /** Which accounts the numbers cover. `all` once the trader joined Social, `listed` otherwise. */
  scope: "all" | "listed";
  accounts: number;
  avgR: number | null;
  ratedTrades: number;
  winRate: number | null;
  closedTrades: number;
  challengesPassed: number;
  fundedAccounts: number;
  /** Null when there is no payout ledger or nothing was paid: the UI shows an empty state, never a zero. */
  payouts: { count: number; totalUsd: number } | null;
  /** Largest active funded account, for the orange Funded badge. Null when none. */
  funded: { accountSize: number; tier: string } | null;
}

/** Stats from real Garuda data only. Demo accounts never count. */
export function profileStats(wallet: string, challenges: Challenge[], payouts: Payout[] | null, scope: "all" | "listed"): ProfileStats {
  const mine = challenges.filter((c) => c.wallet === wallet && c.tier !== "demo" && (scope === "all" || isListed(c)));
  let wins = 0;
  let closed = 0;
  const rated: number[] = [];
  for (const c of mine) {
    for (const f of c.account.fills) {
      if (!closedFill(f)) continue;
      closed += 1;
      if (netPnl(f)! > 0) wins += 1;
      const r = rMultiple(f, c.account.orders.values());
      if (r !== null) rated.push(r);
    }
  }
  const funded = mine.filter((c) => c.stage === "funded" && c.lifecycle !== "archived");
  const biggest = [...funded].sort((a, b) => b.account.startingBalance - a.account.startingBalance)[0];
  const ids = new Set(mine.map((c) => c.id));
  const paid = (payouts ?? []).filter((p) => p.status === "paid" && ids.has(p.challengeId));
  return {
    scope,
    accounts: mine.length,
    avgR: rated.length === 0 ? null : round2(rated.reduce((s, r) => s + r, 0) / rated.length),
    ratedTrades: rated.length,
    winRate: closed === 0 ? null : round4(wins / closed),
    closedTrades: closed,
    challengesPassed: mine.filter((c) => c.stage === "evaluation" && c.risk.status === "passed").length,
    fundedAccounts: funded.length,
    payouts: paid.length === 0 ? null : { count: paid.length, totalUsd: round2(paid.reduce((s, p) => s + p.amountUsd, 0)) },
    funded: biggest ? { accountSize: biggest.account.startingBalance, tier: biggest.tier } : null,
  };
}

/** The trader's closed trades across non-demo accounts, newest first, as cards. */
export function tradeCards(wallet: string, challenges: Challenge[], venuesOf: (id: string) => VenueFill[], o: { listedOnly: boolean; limit: number }): TradeCard[] {
  const out: TradeCard[] = [];
  for (const c of challenges) {
    if (c.wallet !== wallet || c.tier === "demo") continue;
    if (o.listedOnly && !isListed(c)) continue;
    const venues = venuesOf(c.id);
    for (const f of c.account.fills) {
      const card = tradeCard(c, f, venues);
      if (card) out.push(card);
    }
  }
  out.sort((a, b) => b.ts - a.ts || b.id.localeCompare(a.id));
  return out.slice(0, o.limit);
}
