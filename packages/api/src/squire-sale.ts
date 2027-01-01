import type { Db } from "@garuda/db";
import type { TierId } from "@garuda/risk-engine";

/**
 * Squire launch sale: a hard cap on how many Squire challenges are sold, and the time the sale opens.
 *
 * The cap is enforced by the database, not by a counter in this process: every sold or reserved Squire owns one row in
 * `sale_slots`, and the primary key (sale, slot) with slot in 1..cap means a row past the enforced cap cannot exist.
 * Two buyers racing for the last slot both try to insert the same (sale, slot): one wins, the other gets a unique
 * violation, re-reads and finds no free slot. A quote holds a slot until it expires; an expired or failed order
 * releases it.
 *
 * SQUIRE_SALE_CAP is the enforced sold limit (default 101). SQUIRE_DISPLAY_CAP is what GET /launch reports as `cap`
 * (default 100). The public page shows "X of {display} left" and switches to sold out once sold+held reaches the
 * display cap; one extra slot past that is reserved for wallets on SQUIRE_SALE_TEST_WALLETS so a launch test buy
 * can still complete. GET /launch stays the public view.
 *
 * The public count is one number, with nothing hard-coded: left = max(0, displayCap - paid sold - held checkout slots
 * - free-code accounts opened - free-code claims currently held (a prepared knight mint)). Paid checkout, free claims
 * and the sold_out state all use it, so they close together when it reaches 0. A signed-in test wallet also receives `testSlot` when
 * quoteChallenge would still accept them (see PurchaseService.testSlotFor). The allowlist is never in the response.
 */
export const SQUIRE_SALE = "squire-launch";
/** Pixel Knight launch. Slots live under this id, never under squire-launch. */
export const PIXEL_KNIGHT_SALE = "pixel-knight";
/** Independent sold/held limit and the public cap. No extra test slot past this. */
export const PIXEL_KNIGHT_CAP = 100;
/** Fri 4 Dec 2026 22:00 SGT (UTC+8). */
export const DEFAULT_SQUIRE_OPENS_AT = Date.parse("2026-12-04T22:00:00+08:00");

export interface SaleConfig {
  sale: string;
  tier: TierId;
  /** Enforced sold/held limit (SQUIRE_SALE_CAP). Slot 1..cap may be taken. */
  cap: number;
  /** Public cap shown on /launch and the challenges page (SQUIRE_DISPLAY_CAP). Must be <= cap. */
  displayCap: number;
  opensAt: number;
  /** SQUIRE_SALE_OPEN: "open" opens now, "closed" keeps it closed after opensAt, "auto" follows the clock. */
  override: "auto" | "open" | "closed";
  /** Wallets that may buy before the sale opens (the launch-day test buy). They still take a slot. */
  testWallets: Set<string>;
  /** Paid tiers shown with a waitlist instead of checkout. */
  waitlistTiers: TierId[];
}

const PAID: TierId[] = ["squire", "knight", "paladin", "ascended"];

/** Enforced Squire sold limit when SQUIRE_SALE_CAP is unset. */
export const DEFAULT_SQUIRE_SALE_CAP = 101;
/** Public cap shown in the UI when SQUIRE_DISPLAY_CAP is unset, capped by the enforced cap. */
export const DEFAULT_SQUIRE_DISPLAY_CAP = 100;

function wholeCap(raw: string, name: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 100_000) throw new Error(`${name} must be a whole number, got "${raw}"`);
  return n;
}

export function saleConfigFromEnv(env: Record<string, string | undefined>): SaleConfig {
  const capRaw = (env.SQUIRE_SALE_CAP ?? "").trim();
  const cap = capRaw ? wholeCap(capRaw, "SQUIRE_SALE_CAP") : DEFAULT_SQUIRE_SALE_CAP;
  const displayRaw = (env.SQUIRE_DISPLAY_CAP ?? "").trim();
  const displayCap = displayRaw ? wholeCap(displayRaw, "SQUIRE_DISPLAY_CAP") : Math.min(DEFAULT_SQUIRE_DISPLAY_CAP, cap);
  if (displayCap > cap) throw new Error(`SQUIRE_DISPLAY_CAP (${displayCap}) cannot be above SQUIRE_SALE_CAP (${cap})`);
  const atRaw = (env.SQUIRE_SALE_OPENS_AT ?? "").trim();
  const opensAt = atRaw ? Date.parse(atRaw) : DEFAULT_SQUIRE_OPENS_AT;
  if (!Number.isFinite(opensAt)) throw new Error(`SQUIRE_SALE_OPENS_AT is not a date: "${atRaw}"`);
  const ov = (env.SQUIRE_SALE_OPEN ?? "").trim().toLowerCase();
  const override = ov === "true" ? "open" : ov === "false" ? "closed" : "auto";
  const testWallets = new Set((env.SQUIRE_SALE_TEST_WALLETS ?? "").split(",").map((s) => s.trim()).filter(Boolean));
  const wl = (env.WAITLIST_TIERS ?? "knight,paladin,ascended").split(",").map((s) => s.trim().toLowerCase()).filter((t): t is TierId => (PAID as string[]).includes(t) && t !== "squire");
  return { sale: SQUIRE_SALE, tier: "squire", cap, displayCap, opensAt, override, testWallets, waitlistTiers: wl };
}

/**
 * Pixel Knight's own 100-account sale. It opens on the same clock as Squire and does not count free-Squire claims.
 * `waitlistTiers` stays empty: the waitlist is the Squire sale's list (Knight, Paladin, Ascended).
 */
export function pixelKnightSaleConfig(base: Pick<SaleConfig, "opensAt" | "override" | "testWallets">): SaleConfig {
  return {
    sale: PIXEL_KNIGHT_SALE,
    tier: "pixel_knight",
    cap: PIXEL_KNIGHT_CAP,
    displayCap: PIXEL_KNIGHT_CAP,
    opensAt: base.opensAt,
    override: base.override,
    testWallets: base.testWallets,
    waitlistTiers: [],
  };
}

export interface SlotStore {
  /**
   * Reserve one slot for the order. True when the order holds (or already held) a slot, false when sold out.
   * `outside` is how many of the 1..cap slots are taken by something that owns no row here (free-code accounts and
   * claim holds): a new slot is only given while free slots exceed it. An order that already holds a slot is unaffected.
   */
  hold(sale: string, cap: number, orderId: string, now: number, expiresAt: number | null, outside?: number): Promise<boolean>;
  /** Turn the order's slot into a sale. When it no longer holds one (expired and released), try to take a free one. */
  sell(sale: string, cap: number, orderId: string, now: number): Promise<boolean>;
  /** Give back a slot that was only held (never a sold one). Idempotent. */
  release(orderId: string): Promise<void>;
  /** Give back the order's slot whatever its state (fulfilment failed after payment, the money is owed back). */
  free(orderId: string): Promise<void>;
  /** Drop holds whose quote expired. */
  releaseExpired(sale: string, now: number): Promise<number>;
  counts(sale: string, now: number): Promise<{ sold: number; held: number }>;
}

type Slot = { sale: string; slot: number; orderId: string; status: "held" | "sold"; createdAt: number; expiresAt: number | null };

export class InMemorySlotStore implements SlotStore {
  readonly rows = new Map<string, Slot>(); // key `${sale}:${slot}`
  private byOrder(orderId: string) {
    for (const r of this.rows.values()) if (r.orderId === orderId) return r;
    return undefined;
  }
  private take(sale: string, cap: number, orderId: string, status: Slot["status"], now: number, expiresAt: number | null, outside = 0): boolean {
    let used = 0;
    for (let s = 1; s <= cap; s++) if (this.rows.has(`${sale}:${s}`)) used++;
    if (used + outside >= cap) return false;
    for (let s = 1; s <= cap; s++) {
      const k = `${sale}:${s}`;
      if (!this.rows.has(k)) {
        this.rows.set(k, { sale, slot: s, orderId, status, createdAt: now, expiresAt });
        return true;
      }
    }
    return false;
  }
  async hold(sale: string, cap: number, orderId: string, now: number, expiresAt: number | null, outside = 0) {
    if (this.byOrder(orderId)) return true;
    await this.releaseExpired(sale, now);
    return this.take(sale, cap, orderId, "held", now, expiresAt, outside);
  }
  async sell(sale: string, cap: number, orderId: string, now: number) {
    const mine = this.byOrder(orderId);
    if (mine) {
      mine.status = "sold";
      mine.expiresAt = null;
      return true;
    }
    await this.releaseExpired(sale, now);
    return this.take(sale, cap, orderId, "sold", now, null);
  }
  async release(orderId: string) {
    for (const [k, r] of this.rows) if (r.orderId === orderId && r.status === "held") this.rows.delete(k);
  }
  async free(orderId: string) {
    for (const [k, r] of this.rows) if (r.orderId === orderId) this.rows.delete(k);
  }
  async releaseExpired(sale: string, now: number) {
    let n = 0;
    for (const [k, r] of this.rows) if (r.sale === sale && r.status === "held" && r.expiresAt !== null && r.expiresAt < now) (this.rows.delete(k), n++);
    return n;
  }
  async counts(sale: string, now: number) {
    let sold = 0;
    let held = 0;
    for (const r of this.rows.values()) {
      if (r.sale !== sale) continue;
      if (r.status === "sold") sold++;
      else if (r.expiresAt === null || r.expiresAt >= now) held++;
    }
    return { sold, held };
  }
}

const isUnique = (e: unknown) => {
  const x = e as { code?: string; message?: string };
  return x?.code === "23505" || /unique|duplicate/i.test(x?.message ?? "");
};

export class PgSlotStore implements SlotStore {
  constructor(private readonly db: Db) {}

  private async heldBy(orderId: string): Promise<{ status: string } | undefined> {
    return (await this.db.query<{ status: string }>("SELECT status FROM sale_slots WHERE order_id = $1", [orderId])).rows[0];
  }

  /** Insert a row into the lowest free slot. The (sale, slot) primary key is the oversell guard; a lost race retries. */
  private async take(sale: string, cap: number, orderId: string, status: "held" | "sold", now: number, expiresAt: number | null, outside = 0): Promise<boolean> {
    for (let attempt = 0; attempt < cap * 2 + 20; attempt++) {
      const used = new Set((await this.db.query<{ slot: number }>("SELECT slot FROM sale_slots WHERE sale = $1", [sale])).rows.map((r) => Number(r.slot)));
      const open: number[] = [];
      for (let s = 1; s <= cap; s++) if (!used.has(s)) open.push(s);
      if (open.length <= outside) return false;
      // A random free slot, so buyers arriving together rarely collide on the same row (a collision just retries).
      const free = open[Math.floor(Math.random() * open.length)]!;
      try {
        await this.db.query("INSERT INTO sale_slots (sale, slot, order_id, status, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6)", [sale, free, orderId, status, now, expiresAt]);
        return true;
      } catch (e) {
        if (!isUnique(e)) throw e;
        // Either someone took this slot first (retry) or this order already holds one.
        const mine = await this.heldBy(orderId);
        if (mine) {
          if (status === "sold" && mine.status !== "sold") await this.db.query("UPDATE sale_slots SET status = 'sold', expires_at = NULL WHERE order_id = $1", [orderId]);
          return true;
        }
      }
    }
    throw new Error("sale_slots: too much contention, try again");
  }

  async hold(sale: string, cap: number, orderId: string, now: number, expiresAt: number | null, outside = 0) {
    if (await this.heldBy(orderId)) return true;
    await this.releaseExpired(sale, now);
    return this.take(sale, cap, orderId, "held", now, expiresAt, outside);
  }

  async sell(sale: string, cap: number, orderId: string, now: number) {
    const r = await this.db.query("UPDATE sale_slots SET status = 'sold', expires_at = NULL WHERE order_id = $1", [orderId]);
    if ((r.rowCount ?? 0) > 0) return true;
    await this.releaseExpired(sale, now);
    return this.take(sale, cap, orderId, "sold", now, null);
  }

  async release(orderId: string) {
    await this.db.query("DELETE FROM sale_slots WHERE order_id = $1 AND status = 'held'", [orderId]);
  }

  async free(orderId: string) {
    await this.db.query("DELETE FROM sale_slots WHERE order_id = $1", [orderId]);
  }

  async releaseExpired(sale: string, now: number) {
    const r = await this.db.query("DELETE FROM sale_slots WHERE sale = $1 AND status = 'held' AND expires_at IS NOT NULL AND expires_at < $2", [sale, now]);
    return r.rowCount ?? 0;
  }

  async counts(sale: string, now: number) {
    const rows = (await this.db.query<{ status: string; expires_at: number | null }>("SELECT status, expires_at FROM sale_slots WHERE sale = $1", [sale])).rows;
    let sold = 0;
    let held = 0;
    for (const r of rows) {
      if (r.status === "sold") sold++;
      else if (r.expires_at === null || Number(r.expires_at) >= now) held++;
    }
    return { sold, held };
  }
}

export type SaleState = "prelaunch" | "open" | "sold_out" | "closed";

export interface SaleStatus {
  tier: TierId;
  state: SaleState;
  opensAt: number;
  cap: number;
  left: number;
  sold: number;
  /** Free-code Squires that took a slot: accounts opened plus claims being minted right now. Not part of `sold`. */
  claimed: number;
  /** Mainnet USDC checkout is configured on this server. */
  checkout: boolean;
}

/** Free-code Squires: accounts opened (`used`) and claims whose knight mint is prepared but not confirmed (`held`). */
export interface FreeClaimUsage {
  freeSquireUsage(now: number): Promise<{ used: number; held: number }>;
}

export class SquireSale {
  private claims: FreeClaimUsage | undefined;
  constructor(
    readonly config: SaleConfig,
    readonly slots: SlotStore,
    /** True when mainnet checkout is configured (CHECKOUT_MAINNET=true and a receiver). */
    readonly checkoutOn: boolean,
    private readonly now: () => number = Date.now,
  ) {}

  /** Count free-code Squires against the cap. Set once at startup, after the claim service exists. */
  useClaims(claims: FreeClaimUsage): void {
    this.claims = claims;
  }

  /** Slots taken by free-code Squires right now (0 when claims are not wired). */
  private async claimTaken(t: number): Promise<{ used: number; held: number }> {
    return this.claims ? this.claims.freeSquireUsage(t) : { used: 0, held: 0 };
  }

  /** The clock and the override say the sale is open (ignores the cap). */
  windowOpen(t = this.now()): boolean {
    if (this.config.override === "open") return true;
    if (this.config.override === "closed") return false;
    return t >= this.config.opensAt;
  }

  /** Public buyers stop at the display cap; test wallets may use the extra enforced slots. */
  slotLimit(wallet: string): number {
    return this.config.testWallets.has(wallet) ? this.config.cap : this.config.displayCap;
  }

  /** Public sale state from one slot count. `cap` and `left` are the display figures; `sold` never exceeds them. */
  private view(t: number, sold: number, held: number, claimed: number): SaleStatus {
    const left = Math.max(0, this.config.displayCap - sold - held - claimed);
    let state: SaleState;
    if (!this.windowOpen(t)) state = this.config.override === "closed" && t >= this.config.opensAt ? "closed" : "prelaunch";
    else if (!this.checkoutOn) state = "closed";
    else if (left <= 0) state = "sold_out";
    else state = "open";
    return { tier: this.config.tier, state, opensAt: this.config.opensAt, cap: this.config.displayCap, left, sold: Math.min(sold, this.config.displayCap), claimed, checkout: this.checkoutOn };
  }

  async status(): Promise<SaleStatus> {
    const t = this.now();
    const { sold, held } = await this.slots.counts(this.config.sale, t);
    const c = await this.claimTaken(t);
    return this.view(t, sold, held, c.used + c.held);
  }

  /**
   * May the challenges page offer this wallet the Pay button while the public state is not `open`?
   * True only for an allowlisted test wallet, and only when checkout is on, gate() allows them, and either a slot
   * remains under their limit or they already hold a live quote (`hasLiveQuote`). Everyone else gets false, so the
   * public page can stay sold out without the server sending the allowlist.
   */
  async testSlotEligible(wallet: string, hasLiveQuote = false): Promise<boolean> {
    if (!this.checkoutOn || !this.config.testWallets.has(wallet)) return false;
    if (!this.gate(wallet).ok) return false;
    const t = this.now();
    const { sold, held } = await this.slots.counts(this.config.sale, t);
    const c = await this.claimTaken(t);
    const claimed = c.used + c.held;
    if (this.view(t, sold, held, claimed).state === "open") return false;
    return sold + held + claimed < this.slotLimit(wallet) || hasLiveQuote;
  }

  /** May this wallet start a checkout right now? Returns the reason it may not. */
  gate(wallet: string, t = this.now()): { ok: true } | { ok: false; reason: "sale_not_open" | "sale_closed" } {
    if (this.config.testWallets.has(wallet)) return { ok: true };
    if (this.windowOpen(t)) return { ok: true };
    return { ok: false, reason: this.config.override === "closed" && t >= this.config.opensAt ? "sale_closed" : "sale_not_open" };
  }

  async hold(orderId: string, expiresAt: number, wallet: string) {
    const t = this.now();
    const c = await this.claimTaken(t);
    return this.slots.hold(this.config.sale, this.slotLimit(wallet), orderId, t, expiresAt, c.used + c.held);
  }
  sell(orderId: string, wallet: string) {
    return this.slots.sell(this.config.sale, this.slotLimit(wallet), orderId, this.now());
  }
  release(orderId: string) {
    return this.slots.release(orderId);
  }
  free(orderId: string) {
    return this.slots.free(orderId);
  }
  releaseExpired() {
    return this.slots.releaseExpired(this.config.sale, this.now());
  }

  /**
   * Multi-account checkout: one slot per unit key (`<orderId>`, `<orderId>_2`, ...). All or nothing: when any unit
   * cannot get a slot, every hold taken here is released and the result is false. Each hold is idempotent per key.
   */
  async holdAll(keys: readonly string[], expiresAt: number, wallet: string): Promise<boolean> {
    for (const k of keys) {
      if (!(await this.hold(k, expiresAt, wallet))) {
        await this.releaseAll(keys);
        return false;
      }
    }
    return true;
  }
  /** Turn every unit's slot into a sale. All or nothing: when one cannot be sold, every unit slot is freed. */
  async sellAll(keys: readonly string[], wallet: string): Promise<boolean> {
    for (const k of keys) {
      if (!(await this.sell(k, wallet))) {
        await this.freeAll(keys);
        return false;
      }
    }
    return true;
  }
  async releaseAll(keys: readonly string[]): Promise<void> {
    for (const k of keys) await this.release(k);
  }
  async freeAll(keys: readonly string[]): Promise<void> {
    for (const k of keys) await this.free(k);
  }
}
