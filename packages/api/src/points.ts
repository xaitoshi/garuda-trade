import { randomUUID } from "node:crypto";
import type { Db } from "@garuda/db";
import { CHALLENGE_FEES_USD } from "@garuda/chain";

/** Garuda Points (docs/prd/points.md). 1 point = $0.01, so points and cents are the same number. */
export const POINT_USD = 0.01;
/** A paid challenge order earns this share of what was actually paid. */
export const EARN_RATE = 0.1;
/** Points cover at most this share of the order total (after any code). */
export const POINTS_CAP_PCT = 50;
/** Performance bonus: this share of the tier's list price at each step (pass, then funded). 25% + 25% = 50%. */
export const BONUS_STEP_RATE = 0.25;

export type PointsKind = "earn" | "spend" | "adjust";
export type PointsReason = "purchase" | "pass" | "funded" | "checkout" | "admin";
export type PointsStatus = "posted" | "held" | "released";

export interface PointsEntry {
  id: string;
  wallet: string;
  kind: PointsKind;
  reason: PointsReason;
  /** Signed: earns are positive, spends negative. */
  points: number;
  status: PointsStatus;
  /** Order id (purchase, checkout) or challenge id (pass, funded). */
  ref?: string;
  idemKey: string;
  createdAt: number;
  updatedAt: number;
}

const counts = (e: PointsEntry) => e.status === "posted" || e.status === "held";

/** Points earned by a paid order: 10% of the USD paid, in whole points (rounded down). $39 -> 390. */
export function purchasePoints(paidUsd: number): number {
  if (!Number.isFinite(paidUsd) || paidUsd <= 0) return 0;
  const cents = Math.round(paidUsd * 100);
  return Math.floor(cents * EARN_RATE + 1e-9);
}

/** Bonus at one step (pass or funded): 25% of the tier's list price in points. Squire $39 -> 975. Demo and unknown tiers: 0. */
export function milestonePoints(tier: string): number {
  const fee = (CHALLENGE_FEES_USD as Record<string, number>)[tier];
  if (tier === "demo" || !fee) return 0;
  return Math.round(fee * 100 * BONUS_STEP_RATE);
}

/** Most points an order total (after the code) can take: half, rounded down, and never the whole order. */
export function pointsCap(totalUsd: number): number {
  const cents = Math.round(totalUsd * 100);
  if (cents <= 1) return 0;
  return Math.min(Math.floor((cents * POINTS_CAP_PCT) / 100), cents - 1);
}

/**
 * Apply points to an order total that already has its code taken off. The server clamps to min(requested, balance, cap).
 * The total that is left is always at least half the order and at least one cent.
 */
export function applyPoints(a: { totalUsd: number; balance: number; requested?: number }): { pointsUsed: number; pointsUsd: number; totalUsd: number } {
  const cents = Math.round(a.totalUsd * 100);
  const want = a.requested === undefined ? Infinity : Math.max(0, Math.floor(a.requested));
  const used = Math.max(0, Math.min(want, Math.floor(a.balance), pointsCap(a.totalUsd)));
  return { pointsUsed: used, pointsUsd: used / 100, totalUsd: (cents - used) / 100 };
}

export interface PointsStore {
  /** Insert unless a row with the same idemKey exists. Returns the stored row (the existing one on a replay). */
  insert(e: PointsEntry): Promise<{ entry: PointsEntry; created: boolean }>;
  byKey(idemKey: string): Promise<PointsEntry | undefined>;
  list(wallet: string): Promise<PointsEntry[]>;
  setStatus(id: string, status: PointsStatus, at: number): Promise<void>;
}

export class InMemoryPointsStore implements PointsStore {
  private rows = new Map<string, PointsEntry>();
  async insert(e: PointsEntry) {
    const have = this.rows.get(e.idemKey);
    if (have) return { entry: { ...have }, created: false };
    this.rows.set(e.idemKey, { ...e });
    return { entry: { ...e }, created: true };
  }
  async byKey(k: string) {
    const r = this.rows.get(k);
    return r ? { ...r } : undefined;
  }
  async list(wallet: string) {
    return [...this.rows.values()].filter((r) => r.wallet === wallet).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)).map((r) => ({ ...r }));
  }
  async setStatus(id: string, status: PointsStatus, at: number) {
    for (const r of this.rows.values()) if (r.id === id) { r.status = status; r.updatedAt = at; }
  }
}

type Row = Record<string, unknown>;
const fromRow = (r: Row): PointsEntry => ({
  id: String(r.id),
  wallet: String(r.wallet),
  kind: String(r.kind) as PointsKind,
  reason: String(r.reason) as PointsReason,
  points: Number(r.points),
  status: String(r.status) as PointsStatus,
  ...(r.ref ? { ref: String(r.ref) } : {}),
  idemKey: String(r.idem_key),
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
});

/** Postgres / pg-mem. The unique idem_key is the once-only guard. */
export class PgPointsStore implements PointsStore {
  constructor(private readonly db: Db) {}
  async insert(e: PointsEntry) {
    await this.db.query(
      `INSERT INTO points_ledger (id, wallet, kind, reason, points, status, ref, idem_key, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (idem_key) DO NOTHING RETURNING id`,
      [e.id, e.wallet, e.kind, e.reason, e.points, e.status, e.ref ?? null, e.idemKey, e.createdAt, e.updatedAt],
    );
    // The stored row decides: on a replay the existing row (another id) is returned and nothing was created.
    const stored = (await this.byKey(e.idemKey))!;
    return { entry: stored, created: stored.id === e.id };
  }
  async byKey(k: string) {
    const r = (await this.db.query<Row>("SELECT * FROM points_ledger WHERE idem_key = $1", [k])).rows[0];
    return r ? fromRow(r) : undefined;
  }
  async list(wallet: string) {
    return (await this.db.query<Row>("SELECT * FROM points_ledger WHERE wallet = $1 ORDER BY created_at, id", [wallet])).rows.map(fromRow);
  }
  async setStatus(id: string, status: PointsStatus, at: number) {
    await this.db.query("UPDATE points_ledger SET status = $2, updated_at = $3 WHERE id = $1", [id, status, at]);
  }
}

export interface PointsBalance {
  /** Spendable now: posted plus held (holds are negative). */
  balance: number;
  /** Points on hold for unpaid checkout quotes. */
  held: number;
  lifetimeEarned: number;
}

export interface PointsView extends PointsBalance {
  pointUsd: number;
  earnRate: number;
  capPct: number;
  bonusStepRate: number;
  history: { id: string; kind: PointsKind; reason: PointsReason; points: number; status: PointsStatus; ref?: string; createdAt: number }[];
}

/** A pass or funded step on an evaluation, from ChallengeService. */
export interface Milestone {
  kind: "pass" | "funded";
  /** The evaluation that passed. */
  challengeId: string;
  wallet?: string;
  tier: string;
}

export class PointsService {
  private chains = new Map<string, Promise<unknown>>();
  constructor(
    private readonly store: PointsStore,
    private readonly now: () => number = Date.now,
  ) {}

  /** One wallet's writes run one at a time, so two quotes cannot hold the same points. */
  private locked<T>(wallet: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(wallet) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    this.chains.set(wallet, run.then(() => undefined, () => undefined));
    return run;
  }

  async balance(wallet: string): Promise<PointsBalance> {
    const rows = await this.store.list(wallet);
    let balance = 0;
    let held = 0;
    let lifetimeEarned = 0;
    for (const r of rows) {
      if (counts(r)) balance += r.points;
      if (r.status === "held") held += -r.points;
      if (r.kind === "earn" && r.status === "posted") lifetimeEarned += r.points;
    }
    return { balance, held, lifetimeEarned };
  }

  async view(wallet: string, limit = 50): Promise<PointsView> {
    const rows = await this.store.list(wallet);
    const b = await this.balance(wallet);
    return {
      ...b,
      pointUsd: POINT_USD,
      earnRate: EARN_RATE,
      capPct: POINTS_CAP_PCT,
      bonusStepRate: BONUS_STEP_RATE,
      history: rows
        .slice()
        .reverse()
        .slice(0, limit)
        .map((r) => ({ id: r.id, kind: r.kind, reason: r.reason, points: r.points, status: r.status, ...(r.ref ? { ref: r.ref } : {}), createdAt: r.createdAt })),
    };
  }

  /** Credit points once per key. Returns whether this call created the credit. */
  async credit(a: { wallet: string; reason: Exclude<PointsReason, "checkout">; points: number; ref: string; key: string }): Promise<boolean> {
    const pts = Math.floor(a.points);
    if (!a.wallet || pts <= 0) return false;
    const t = this.now();
    const out = await this.store.insert({ id: "pts_" + randomUUID().replace(/-/g, "").slice(0, 16), wallet: a.wallet, kind: a.reason === "admin" ? "adjust" : "earn", reason: a.reason, points: pts, status: "posted", ref: a.ref, idemKey: a.key, createdAt: t, updatedAt: t });
    return out.created;
  }

  /** A fulfilled paid challenge order: 10% of what was paid. Idempotent per order. */
  creditPurchase(o: { id: string; wallet: string; kind: string; amountUsd: number }): Promise<boolean> {
    if (o.kind !== "challenge") return Promise.resolve(false);
    return this.credit({ wallet: o.wallet, reason: "purchase", points: purchasePoints(o.amountUsd), ref: o.id, key: "purchase:" + o.id });
  }

  /** Pass or funded bonus. Idempotent per evaluation and step. */
  creditMilestone(m: Milestone): Promise<boolean> {
    if (!m.wallet) return Promise.resolve(false);
    return this.credit({ wallet: m.wallet, reason: m.kind, points: milestonePoints(m.tier), ref: m.challengeId, key: m.kind + ":" + m.challengeId });
  }

  /** Credit every milestone not credited yet (the worker runs this on start and on an interval). Returns how many were new. */
  async reconcileMilestones(list: Milestone[]): Promise<number> {
    let n = 0;
    for (const m of list) if (await this.creditMilestone(m)) n++;
    return n;
  }

  /**
   * Hold points for a checkout order. Clamped on the server to min(requested, available, cap of the total). Returns the
   * points held (0 means none) and the total left to pay. Replaying the same order returns the same hold.
   */
  reserve(a: { wallet: string; orderId: string; totalUsd: number; requested?: number }): Promise<{ pointsUsed: number; pointsUsd: number; totalUsd: number }> {
    return this.locked(a.wallet, async () => {
      const key = "spend:" + a.orderId;
      const have = await this.store.byKey(key);
      if (have && have.status === "held") {
        const used = -have.points;
        return { pointsUsed: used, pointsUsd: used / 100, totalUsd: Math.round(a.totalUsd * 100 - used) / 100 };
      }
      const { balance } = await this.balance(a.wallet);
      const q = applyPoints({ totalUsd: a.totalUsd, balance, requested: a.requested });
      if (q.pointsUsed <= 0) return { pointsUsed: 0, pointsUsd: 0, totalUsd: a.totalUsd };
      const t = this.now();
      await this.store.insert({ id: "pts_" + randomUUID().replace(/-/g, "").slice(0, 16), wallet: a.wallet, kind: "spend", reason: "checkout", points: -q.pointsUsed, status: "held", ref: a.orderId, idemKey: key, createdAt: t, updatedAt: t });
      return q;
    });
  }

  /** Payment confirmed: the hold becomes a spend. Idempotent. A hold released by a lapsed quote is posted again (the buyer paid the points price). */
  async consume(orderId: string, wallet: string, points: number): Promise<void> {
    await this.locked(wallet, async () => {
      const have = await this.store.byKey("spend:" + orderId);
      const t = this.now();
      if (!have) {
        if (points > 0) await this.store.insert({ id: "pts_" + randomUUID().replace(/-/g, "").slice(0, 16), wallet, kind: "spend", reason: "checkout", points: -Math.floor(points), status: "posted", ref: orderId, idemKey: "spend:" + orderId, createdAt: t, updatedAt: t });
        return;
      }
      if (have.status !== "posted") await this.store.setStatus(have.id, "posted", t);
    });
  }

  /** The order expired, was replaced or refunded: give the held points back. Idempotent. A posted spend stays posted unless force (refund). */
  async release(orderId: string, wallet: string, o: { refund?: boolean } = {}): Promise<void> {
    await this.locked(wallet, async () => {
      const have = await this.store.byKey("spend:" + orderId);
      if (!have || have.status === "released") return;
      if (have.status === "posted" && !o.refund) return;
      await this.store.setStatus(have.id, "released", this.now());
    });
  }
}
