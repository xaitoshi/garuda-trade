import { createHash, randomUUID } from "node:crypto";
import type { Db } from "@garuda/db";
import type { TierId } from "@garuda/risk-engine";
import { normalizeEmail } from "./early.js";
import { ServiceError } from "./service.js";

/**
 * Waitlist for the paid tiers that are not on sale yet (Knight, Paladin, Ascended at the Squire launch).
 * Same email rules as the /early list (normalizeEmail). One entry per tier and email. Emails and wallets are never
 * returned by a public route and never logged: only counts leave this module, plus the admin export.
 */
export interface WaitlistEntry {
  id: string;
  tier: TierId;
  email: string;
  wallet?: string;
  ipHash?: string;
  createdAt: number;
}

export interface WaitlistStore {
  /** Insert. Returns false when this tier already has that email. */
  add(e: WaitlistEntry): Promise<boolean>;
  counts(): Promise<Partial<Record<TierId, number>>>;
  list(): Promise<WaitlistEntry[]>;
}

export class InMemoryWaitlistStore implements WaitlistStore {
  readonly rows: WaitlistEntry[] = [];
  async add(e: WaitlistEntry) {
    if (this.rows.some((r) => r.tier === e.tier && r.email === e.email)) return false;
    this.rows.push({ ...e });
    return true;
  }
  async counts() {
    const out: Partial<Record<TierId, number>> = {};
    for (const r of this.rows) out[r.tier] = (out[r.tier] ?? 0) + 1;
    return out;
  }
  async list() {
    return this.rows.map((r) => ({ ...r }));
  }
}

export class PgWaitlistStore implements WaitlistStore {
  constructor(private readonly db: Db) {}
  async add(e: WaitlistEntry) {
    try {
      await this.db.query("INSERT INTO tier_waitlist (id, tier, email, wallet, ip_hash, created_at) VALUES ($1, $2, $3, $4, $5, $6)", [e.id, e.tier, e.email, e.wallet ?? null, e.ipHash ?? null, e.createdAt]);
      return true;
    } catch (err) {
      const x = err as { code?: string; message?: string };
      if (x.code === "23505" || /unique|duplicate/i.test(x.message ?? "")) return false;
      throw err;
    }
  }
  async counts() {
    const rows = (await this.db.query<{ tier: string; n: number | string }>("SELECT tier, COUNT(*) AS n FROM tier_waitlist GROUP BY tier")).rows;
    return Object.fromEntries(rows.map((r) => [r.tier, Number(r.n)])) as Partial<Record<TierId, number>>;
  }
  async list() {
    const rows = (await this.db.query<Record<string, unknown>>("SELECT id, tier, email, wallet, ip_hash, created_at FROM tier_waitlist ORDER BY created_at")).rows;
    return rows.map((r) => ({
      id: String(r.id),
      tier: r.tier as TierId,
      email: String(r.email),
      wallet: (r.wallet as string | null) ?? undefined,
      ipHash: (r.ip_hash as string | null) ?? undefined,
      createdAt: Number(r.created_at),
    }));
  }
}

export class TierWaitlist {
  constructor(
    readonly store: WaitlistStore,
    readonly tiers: TierId[],
    private readonly now: () => number = Date.now,
  ) {}

  async join(a: { tier: string; email: string; wallet?: string; ip?: string }): Promise<{ status: "joined" | "already"; tier: TierId }> {
    const tier = a.tier as TierId;
    if (!this.tiers.includes(tier)) throw new ServiceError(400, "not_waitlisted", "That tier has no waitlist");
    const email = normalizeEmail(a.email);
    if (!email) throw new ServiceError(400, "invalid_email", "That is not a valid email address");
    const ipHash = a.ip ? createHash("sha256").update(`garuda-waitlist:${a.ip}`).digest("hex").slice(0, 32) : undefined;
    const added = await this.store.add({ id: randomUUID(), tier, email, wallet: a.wallet, ipHash, createdAt: this.now() });
    return { status: added ? "joined" : "already", tier };
  }

  counts() {
    return this.store.counts();
  }
}
