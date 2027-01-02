import type { MarketSnapshot } from "@garuda/market-data";
import type {
  ChallengeStatus,
  CombatLogEntry,
  Lifecycle,
  RiskEvent,
  RiskMonitor,
  Stage,
  TierId,
} from "@garuda/risk-engine";
import type { L2Book, SimAccount } from "@garuda/sim-engine";

export interface Challenge {
  id: string;
  tier: TierId;
  stage: Stage;
  knight: string;
  /** Present for paid tiers (the future NFT identity); Demo has no knight NFT. */
  knightId?: string;
  wallet?: string;
  createdAt: number;
  /** Funded accounts go dormant, then archived (rulebook section 18). Always "active" for challenge accounts. */
  lifecycle: Lifecycle;
  /** Last order or payout request. */
  lastActivityAt: number;
  dormantSince?: number;
  archivedAt?: number;
  /** When the account was breached (risk status wounded). */
  breachAt?: number;
  /** Set on the NEW challenge created by a revive: the wounded challenge it replaced. */
  reviveOf?: string;
  /** Set on the WOUNDED challenge once a revive has been bought from it. */
  revivedBy?: string;
  /** Revive generations behind this challenge (the knight's scars). */
  scars: number;
  reviveFeeUsd?: number;
  paymentRef?: string;
  /** Path to Funded claim on a PASSED evaluation: risk review, then the funded account. */
  claim?: FundedClaim;
  /** Funded accounts only: the funded level and its level-up history (rulebook section 16, Funded scaling). */
  scaling?: FundedScaling;
  /** Knight ceremonies (unlock, funded, level-up). Shown once, then replayable. */
  ceremonies: Ceremony[];
  /** Public leaderboard opt-in. Default unlisted. */
  listing: PublicListing;
  account: SimAccount;
  risk: RiskMonitor;
  combatLog: CombatLogEntry[];
  riskEvents: RiskEvent[];
  books: Map<string, L2Book>;
  fundingRates: Map<string, number>;
  dataSource?: MarketSnapshot["source"];
  /** Serialises operations on one challenge. */
  queue: Promise<unknown>;
}

/** One level-up (or graduation into the next tier) of a funded account. */
export interface LevelUpRecord {
  ts: number;
  fromTier: TierId;
  fromLevel: number;
  fromSize: number;
  toTier: TierId;
  toLevel: number;
  toSize: number;
  /** Realized profit since the previous level-up that earned it. */
  profit: number;
  /** Completed payouts since the previous level-up that earned it. */
  payouts: number;
}

/**
 * Funded scaling state. The level-up conditions are counted from `levelSince` (the funded account's opening, or the
 * last level-up): realized profit from the fill and funding ledger entries recorded after it (ledger cursors, so the
 * count is exact even within one millisecond), and completed payouts REQUESTED at or after it.
 */
export interface FundedScaling {
  level: number;
  levelSince: number;
  /** Ledger cursors at `levelSince`: profit since the level-up is the fills and funding payments from these indexes on. */
  fillsFrom?: number;
  fundingFrom?: number;
  /** Ids of completed (paid) payouts requested after `levelSince`. */
  payoutsSinceLevel: string[];
  history: LevelUpRecord[];
  /** Set while a level-up is earned but would push the wallet's funded accounts over the $300,000 aggregate cap. */
  capHeld?: boolean;
}

export interface Ceremony {
  id: string;
  kind: "unlock" | "funded" | "level_up";
  ts: number;
  fromTier: string;
  fromLevel: number;
  fromSize: number;
  toTier: string;
  toLevel: number;
  toSize: number;
  seenAt?: number;
}

export interface PublicListing {
  listed: boolean;
  showWallet: boolean;
  updatedAt: number;
  /** True only after the trader hid the account from the public leaderboard. Default-on boards ignore the historical `listed: false`. */
  optedOut?: boolean;
}

export const defaultListing = (updatedAt = 0): PublicListing => ({ listed: false, showWallet: false, updatedAt });

/** Funded scaling state for an account that has none yet (opened before Funded scaling): Lv.1 counted from its opening. */
export const defaultScaling = (createdAt: number): FundedScaling => ({ level: 1, levelSince: createdAt, payoutsSinceLevel: [], history: [] });

/** @deprecated Kept so old JSON still parses. New claims do not write it. */
export type KycStatus = "pending" | "approved" | "rejected";
export type ClaimStatus = "under_review" | "approved" | "rejected";

export interface FundedClaim {
  status: ClaimStatus;
  claimedAt: number;
  /** Who claimed (the signed-in wallet, or the knight holder). The funded account opens for this wallet. */
  wallet?: string;
  reviewedAt?: number;
  reviewedBy?: string;
  reason?: string;
  /** The funded account opened when the review was approved. */
  fundedId?: string;
  /** Legacy rows from when graduation required an identity check. Ignored. Not written for new claims. */
  kyc?: KycStatus;
  kycAt?: number;
  kycBy?: string;
}

const shortWallet = (wallet: string): string => (wallet.length < 10 ? "••••" : `${wallet.slice(0, 4)}…${wallet.slice(-4)}`);

/** Old rows used `kyc_pending` while ops checked identity. That step is gone: they wait on the risk review. The wallet is shortened; the full address stays on the stored claim. */
export function presentClaim(claim: FundedClaim): FundedClaim {
  const status = (claim.status as string) === "kyc_pending" ? "under_review" : claim.status;
  const { kyc: _kyc, kycAt: _kycAt, kycBy: _kycBy, wallet, ...rest } = claim;
  return { ...rest, status, ...(wallet ? { wallet: shortWallet(wallet) } : {}) };
}

/** Light row used for caps, revive counts and the worker's active list (no ledger load). */
export interface ChallengeSummary {
  id: string;
  tier: TierId;
  stage: Stage;
  status: ChallengeStatus;
  lifecycle: Lifecycle;
  wallet?: string;
  knightId?: string;
  /** Account size (starting balance; a funded account's CURRENT level size). */
  size: number;
  /** Funded accounts: current funded level. */
  fundedLevel?: number;
  createdAt: number;
  breachAt?: number;
  reviveOf?: string;
  revivedBy?: string;
}

/** Grouped trade counts for the admin stats card. Never one row per fill. */
export interface TradeRollupQuery {
  /** Daily rows only cover fills at or after this time. */
  sinceMs: number;
  /** Added to a fill time before cutting it into days (SGT = +8h). */
  tzOffsetMs: number;
}
export interface MarketRollupRow {
  tier: TierId;
  stage: Stage;
  symbol: string;
  fills: number;
  notional: number;
  /** Fills that opened a position from flat. */
  positionsOpened: number;
}
export interface OrderRollupRow {
  tier: TierId;
  stage: Stage;
  /** Orders with status filled. */
  filled: number;
}
export interface DayRollupRow {
  tier: TierId;
  stage: Stage;
  /** floor((fill time + tzOffsetMs) / 1 day). */
  day: number;
  fills: number;
  notional: number;
}
export interface TradeRollup {
  markets: MarketRollupRow[];
  orders: OrderRollupRow[];
  daily: DayRollupRow[];
}

/** A fill opened a position from flat when the position before it was zero. */
export const opensFromFlat = (f: { side: string; size: number; positionAfter: number }): boolean =>
  Math.abs(f.positionAfter - (f.side === "buy" ? f.size : -f.size)) < 1e-9;

export interface SummaryFilter {
  wallet?: string;
  knightId?: string;
  status?: ChallengeStatus;
}

export interface ReviveRequestRecord {
  idempotencyKey: string;
  wallet: string;
  sourceChallengeId: string;
  newChallengeId: string;
  createdAt: number;
}

/**
 * Persistence seam. `save` is called (inside the challenge's serialised queue) after every mutation and must
 * persist the whole challenge: row, resting-order state and any NEW ledger rows. Implementations may cache
 * live challenge objects (a single API process owns each challenge).
 */
export interface ChallengeStore {
  get(id: string): Promise<Challenge | undefined>;
  list(filter?: { wallet?: string }): Promise<Challenge[]>;
  summaries(filter?: SummaryFilter): Promise<ChallengeSummary[]>;
  /** Knight names on every stored challenge, for unique suggestions. */
  knightNames(): Promise<string[]>;
  save(c: Challenge): Promise<void>;
  findReviveRequest(idempotencyKey: string): Promise<ReviveRequestRecord | undefined>;
  saveReviveRequest(r: ReviveRequestRecord): Promise<void>;
  /** Admin stats: all-time fill and filled-order totals grouped by tier and stage, plus a per-day series. */
  tradeRollup(q: TradeRollupQuery): Promise<TradeRollup>;
}

export function summarize(c: Challenge): ChallengeSummary {
  return {
    id: c.id,
    tier: c.tier,
    stage: c.stage,
    status: c.risk.status,
    lifecycle: c.lifecycle,
    wallet: c.wallet,
    knightId: c.knightId,
    size: c.account.startingBalance,
    ...(c.stage === "funded" ? { fundedLevel: c.scaling?.level ?? 1 } : {}),
    createdAt: c.createdAt,
    breachAt: c.breachAt,
    reviveOf: c.reviveOf,
    revivedBy: c.revivedBy,
  };
}

export function matchesFilter(s: ChallengeSummary, f: SummaryFilter = {}): boolean {
  return (
    (f.wallet === undefined || s.wallet === f.wallet) &&
    (f.knightId === undefined || s.knightId === f.knightId) &&
    (f.status === undefined || s.status === f.status)
  );
}

export class InMemoryChallengeStore implements ChallengeStore {
  private m = new Map<string, Challenge>();
  private revives = new Map<string, ReviveRequestRecord>();
  async get(id: string) {
    return this.m.get(id);
  }
  async save(c: Challenge) {
    this.m.set(c.id, c);
  }
  async list(filter: { wallet?: string } = {}) {
    return [...this.m.values()].filter((c) => filter.wallet === undefined || c.wallet === filter.wallet);
  }
  async summaries(filter: SummaryFilter = {}) {
    return [...this.m.values()].map(summarize).filter((s) => matchesFilter(s, filter));
  }
  async knightNames() {
    return [...this.m.values()].map((c) => c.knight);
  }
  async findReviveRequest(key: string) {
    return this.revives.get(key);
  }
  async tradeRollup(q: TradeRollupQuery): Promise<TradeRollup> {
    const markets = new Map<string, MarketRollupRow>();
    const orders = new Map<string, OrderRollupRow>();
    const daily = new Map<string, DayRollupRow>();
    for (const c of this.m.values()) {
      for (const f of c.account.fills) {
        const mk = `${c.tier}|${c.stage}|${f.symbol}`;
        const m = markets.get(mk) ?? { tier: c.tier, stage: c.stage, symbol: f.symbol, fills: 0, notional: 0, positionsOpened: 0 };
        m.fills += 1;
        m.notional += f.notional;
        if (opensFromFlat(f)) m.positionsOpened += 1;
        markets.set(mk, m);
        if (f.ts >= q.sinceMs) {
          const day = Math.floor((f.ts + q.tzOffsetMs) / 86_400_000);
          const dk = `${c.tier}|${c.stage}|${day}`;
          const d = daily.get(dk) ?? { tier: c.tier, stage: c.stage, day, fills: 0, notional: 0 };
          d.fills += 1;
          d.notional += f.notional;
          daily.set(dk, d);
        }
      }
      let filled = 0;
      for (const o of c.account.orders.values()) if (o.status === "filled") filled += 1;
      if (filled > 0) {
        const ok = `${c.tier}|${c.stage}`;
        const o = orders.get(ok) ?? { tier: c.tier, stage: c.stage, filled: 0 };
        o.filled += filled;
        orders.set(ok, o);
      }
    }
    return { markets: [...markets.values()], orders: [...orders.values()], daily: [...daily.values()] };
  }
  async saveReviveRequest(r: ReviveRequestRecord) {
    this.revives.set(r.idempotencyKey, r);
  }
}
