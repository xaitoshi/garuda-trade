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
export type SocialCard = TradeCard | PayoutSocialCard | LiveTradeCard;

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

export interface LiveTradeCard {
  kind: "live_trade";
  verification: "T1";
  symbol: string;
  side: "long" | "short";
  leverage: number;
  size: number;
  notional: number;
  entry: number;
  mark: number;
  upnlUsd: number;
  roePct: number;
  status: "live" | "closed";
  knight: string;
  tier: string;
  stage: "evaluation" | "funded";
  stageLabel: "Challenge" | "Funded";
  openedAt: number;
  positionId?: string;
  /** Present only when the owner listed the account. */
  accountId?: string;
  closedPnlUsd?: number;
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

const EPS = 1e-12;

export function positionOpenedAt(c: Challenge, symbol: string): { openedAt: number; positionId?: string } {
  let size = 0;
  let openedAt = c.createdAt;
  let positionId: string | undefined;
  for (const f of c.account.fills) {
    if (f.symbol !== symbol) continue;
    const prev = size;
    size = f.positionAfter;
    if (Math.abs(prev) <= EPS && Math.abs(size) > EPS) {
      openedAt = f.ts;
      positionId = f.id;
    }
  }
  return positionId ? { openedAt, positionId } : { openedAt };
}

function positionLeverage(c: Challenge, size: number, mark: number): number {
  const equity = Math.max(c.account.equity(), 1e-9);
  const lev = (Math.abs(size) * mark) / equity;
  return Math.max(1, Math.round(lev * 10) / 10);
}

function liveNumbers(entry: number, mark: number, signedSize: number, leverage: number) {
  const upnlUsd = round2((mark - entry) * signedSize);
  const margin = leverage > 0 ? (Math.abs(signedSize) * entry) / leverage : 0;
  const roePct = margin > 0 ? Math.round((upnlUsd / margin) * 10000) / 100 : 0;
  return { upnlUsd, roePct };
}

function closedPnlSince(c: Challenge, symbol: string, openedAt: number): number {
  let pnl = 0;
  for (const f of c.account.fills) {
    if (f.symbol !== symbol || f.ts < openedAt || !(f.closedSize > 0)) continue;
    pnl += netPnl(f) ?? f.realizedPnl;
  }
  return round2(pnl);
}

/** Snapshot of an open position. Demo accounts never produce cards. */
export function liveTradeCard(c: Challenge, symbol: string): LiveTradeCard | undefined {
  if (c.tier === "demo") return undefined;
  const pos = c.account.positions.get(symbol);
  if (!pos || Math.abs(pos.size) <= EPS) return undefined;
  const mark = c.account.markOf(symbol) ?? pos.entryPrice;
  const leverage = positionLeverage(c, pos.size, mark);
  const { upnlUsd, roePct } = liveNumbers(pos.entryPrice, mark, pos.size, leverage);
  const opened = positionOpenedAt(c, symbol);
  const listed = isListed(c);
  return {
    kind: "live_trade",
    verification: "T1",
    symbol,
    side: pos.size > 0 ? "long" : "short",
    leverage,
    size: round4(Math.abs(pos.size)),
    notional: round2(Math.abs(pos.size) * mark),
    entry: round2(pos.entryPrice),
    mark: round2(mark),
    upnlUsd,
    roePct,
    status: "live",
    knight: c.knight,
    tier: c.tier,
    stage: c.stage,
    stageLabel: stageLabel(c.stage),
    openedAt: opened.openedAt,
    ...(opened.positionId ? { positionId: opened.positionId } : {}),
    ...(listed ? { accountId: c.id } : {}),
  };
}

/** Reprice a stored live card from the current book. Closed or missing positions fall back to realized PnL. */
export function hydrateLiveTrade(card: LiveTradeCard, c: Challenge | undefined, challengeId: string | null): LiveTradeCard {
  if (!c || c.risk.status === "wounded") {
    const closedPnlUsd = c ? closedPnlSince(c, card.symbol, card.openedAt) : (card.closedPnlUsd ?? card.upnlUsd);
    const margin = card.leverage > 0 ? card.notional / card.leverage : 0;
    const roePct = margin > 0 ? Math.round((closedPnlUsd / margin) * 10000) / 100 : 0;
    return { ...card, status: "closed", upnlUsd: closedPnlUsd, closedPnlUsd, roePct };
  }
  const live = liveTradeCard(c, card.symbol);
  if (live && live.openedAt === card.openedAt) {
    return { ...live, ...(card.accountId ? { accountId: card.accountId } : {}) };
  }
  if (live && live.openedAt !== card.openedAt) {
    // The original position closed and a new one opened on the same symbol. Keep the posted trade closed.
  }
  const closedPnlUsd = closedPnlSince(c, card.symbol, card.openedAt);
  const listed = isListed(c);
  const margin = card.leverage > 0 ? (card.size * card.entry) / card.leverage : 0;
  const roePct = margin > 0 ? Math.round((closedPnlUsd / margin) * 10000) / 100 : 0;
  const next: LiveTradeCard = {
    ...card,
    status: "closed",
    mark: card.mark,
    upnlUsd: closedPnlUsd,
    closedPnlUsd,
    roePct,
  };
  if (listed) next.accountId = challengeId ?? c.id;
  else delete next.accountId;
  return next;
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

export interface ProfileAccount {
  knight: string;
  tier: string;
  stage: "evaluation" | "funded";
  stageLabel: "Evaluation" | "Funded";
  status: "active" | "passed" | "breached";
  size: number;
  equity: number;
  pnlUsd: number;
  returnPct: number;
  /** Present only when the owner listed the account. */
  accountId?: string;
}

export interface ProfileStats {
  /** Which accounts the numbers cover. `all` once the trader joined Social, `listed` otherwise. */
  scope: "all" | "listed";
  accounts: number;
  avgR: number | null;
  ratedTrades: number;
  winRate: number | null;
  closedTrades: number;
  fills: number;
  challengesPassed: number;
  /** Evaluation accounts that are still active. */
  activeChallenges: number;
  fundedAccounts: number;
  /** Sum of live equity across the included evaluation and funded accounts. */
  equityUsd: number;
  /** Best live return % across those accounts. Null when there are none. */
  bestReturnPct: number | null;
  /** Null when there is no payout ledger or nothing was paid: the UI shows an empty state, never a zero. */
  payouts: { count: number; totalUsd: number } | null;
  /** Largest active funded account, for the orange Funded badge. Null when none. */
  funded: { accountSize: number; tier: string } | null;
  /** Evaluation and funded accounts, never demo. */
  rows: ProfileAccount[];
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
  const rows = mine
    .filter((c) => c.stage === "evaluation" || c.stage === "funded")
    .map((c) => profileAccount(c))
    .sort((a, b) => Number(b.stage === "funded") - Number(a.stage === "funded") || b.returnPct - a.returnPct || a.knight.localeCompare(b.knight));
  const equityUsd = round2(rows.reduce((s, r) => s + r.equity, 0));
  const bestReturnPct = rows.length === 0 ? null : Math.max(...rows.map((r) => r.returnPct));
  return {
    scope,
    accounts: mine.length,
    avgR: rated.length === 0 ? null : round2(rated.reduce((s, r) => s + r, 0) / rated.length),
    ratedTrades: rated.length,
    winRate: closed === 0 ? null : round4(wins / closed),
    closedTrades: closed,
    fills: mine.reduce((s, c) => s + c.account.fills.length, 0),
    challengesPassed: mine.filter((c) => c.stage === "evaluation" && c.risk.status === "passed").length,
    activeChallenges: mine.filter((c) => c.stage === "evaluation" && c.risk.status === "active" && c.lifecycle !== "archived").length,
    fundedAccounts: funded.length,
    equityUsd,
    bestReturnPct,
    payouts: paid.length === 0 ? null : { count: paid.length, totalUsd: round2(paid.reduce((s, p) => s + p.amountUsd, 0)) },
    funded: biggest ? { accountSize: biggest.account.startingBalance, tier: biggest.tier } : null,
    rows,
  };
}

function profileAccount(c: Challenge): ProfileAccount {
  const size = c.account.startingBalance;
  const equity = round2(c.account.equity());
  const pnlUsd = round2(equity - size);
  const returnPct = size > 0 ? Math.round((pnlUsd / size) * 10000) / 100 : 0;
  const status = c.risk.status === "wounded" ? "breached" : c.risk.status === "passed" ? "passed" : "active";
  return {
    knight: c.knight,
    tier: c.tier,
    stage: c.stage === "funded" ? "funded" : "evaluation",
    stageLabel: c.stage === "funded" ? "Funded" : "Evaluation",
    status,
    size,
    equity,
    pnlUsd,
    returnPct,
    ...(isListed(c) ? { accountId: c.id } : {}),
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
