import { randomBytes, randomUUID } from "node:crypto";
import type { Db } from "@garuda/db";
import { CHALLENGE_FEES_USD, usdToBaseUnits, type UsdcChain } from "@garuda/chain";
import { TIERS, type TierId } from "@garuda/risk-engine";
import { base58Encode } from "./base58.js";
import { ChallengeService, ServiceError, reviveChallengeId } from "./service.js";
import type { PaymentProvider, PaymentReceipt, PaymentRequest } from "./payments.js";
import type { SquireSale } from "./squire-sale.js";

export type OrderKind = "challenge" | "revive";
/**
 * pending: quoted, waiting for the transfer. paid: transfer verified, fulfilment not finished (a retry or the
 * reconciler finishes it). fulfilled: knight minted / revive account open. refund_pending / refund_failed: money taken
 * but nothing delivered, refund owed. refunded: refund sent. expired: never paid.
 * refund_due (mainnet checkout): money taken but nothing delivered (for example it landed after the sale sold out).
 * Nothing is sent automatically: an admin refunds it by hand from the receiver wallet and marks it refunded.
 */
export type OrderStatus = "pending" | "paid" | "fulfilled" | "refund_pending" | "refund_failed" | "refunded" | "expired" | "refund_due";

/** Mainnet knight mint. Absent on the devnet path. `failed` is retried; it does not refund the order. */
export type KnightMintStatus = "pending" | "minted" | "failed";

export interface PaymentOrder {
  id: string;
  kind: OrderKind;
  wallet: string;
  tier: TierId;
  /** Revive: the wounded challenge being revived. */
  sourceChallengeId?: string;
  /** Challenge: the knight to level into a gated tier (omit to mint a new Squire-line knight). */
  knightAsset?: string;
  /** Challenge: cosmetic name for the knight that is minted. */
  knightName?: string;
  listUsd: number;
  discountPct: number;
  amountUsd: number;
  amountBaseUnits: string;
  /** Unique key the payer must include in the transfer (Solana Pay reference). */
  reference: string;
  status: OrderStatus;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  signature?: string;
  /** Mainnet: a signature the buyer submitted before it finalized. The reconciler re-checks it. */
  submittedSignature?: string;
  payerTokenAccount?: string;
  paidBaseUnits?: string;
  /** Result. */
  challengeId?: string;
  knightId?: string;
  /** Mainnet knight mint. Pending until the asset lands, then minted or failed (retry). Absent when minting is off. */
  knightMint?: KnightMintStatus;
  /** Last mint error. Never a secret key. Cleared once the mint lands. */
  knightMintError?: string;
  /** Why it was refunded / what went wrong last. */
  failure?: string;
  refundSignature?: string;
}

export interface OrderStore {
  get(id: string): Promise<PaymentOrder | undefined>;
  findBySignature(signature: string): Promise<PaymentOrder | undefined>;
  /** Insert or update. Throws `signature_taken` when another order already holds the signature. */
  save(o: PaymentOrder): Promise<void>;
  list(filter?: { wallet?: string; status?: OrderStatus[] }): Promise<PaymentOrder[]>;
}

export class InMemoryOrderStore implements OrderStore {
  private orders = new Map<string, PaymentOrder>();
  async get(id: string) {
    const o = this.orders.get(id);
    return o && structuredClone(o);
  }
  async findBySignature(signature: string) {
    for (const o of this.orders.values()) if (o.signature === signature) return structuredClone(o);
    return undefined;
  }
  async save(o: PaymentOrder) {
    if (o.signature) for (const x of this.orders.values()) if (x.id !== o.id && x.signature === o.signature) throw new Error("signature_taken");
    this.orders.set(o.id, structuredClone(o));
  }
  async list(f: { wallet?: string; status?: OrderStatus[] } = {}) {
    return [...this.orders.values()]
      .filter((o) => (f.wallet === undefined || o.wallet === f.wallet) && (f.status === undefined || f.status.includes(o.status)))
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((o) => structuredClone(o));
  }
}

export class PgOrderStore implements OrderStore {
  constructor(private readonly db: Db) {}
  private static parse(r: Record<string, any>): PaymentOrder {
    return JSON.parse(String(r.data)) as PaymentOrder;
  }
  async get(id: string) {
    const r = (await this.db.query<Record<string, any>>("SELECT data FROM payment_orders WHERE id = $1", [id])).rows[0];
    return r ? PgOrderStore.parse(r) : undefined;
  }
  async findBySignature(signature: string) {
    const r = (await this.db.query<Record<string, any>>("SELECT data FROM payment_orders WHERE signature = $1", [signature])).rows[0];
    return r ? PgOrderStore.parse(r) : undefined;
  }
  async save(o: PaymentOrder) {
    const params = [o.id, o.wallet, o.kind, o.status, o.reference, o.signature ?? null, JSON.stringify(o), o.createdAt, o.updatedAt];
    try {
      await this.db.query(
        `INSERT INTO payment_orders (id, wallet, kind, status, reference, signature, data, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (id) DO UPDATE SET status = $4, signature = $6, data = $7, updated_at = $9`,
        params,
      );
    } catch (e) {
      if (/signature/i.test((e as Error).message) && /unique|duplicate/i.test((e as Error).message)) throw new Error("signature_taken");
      throw e;
    }
  }
  async list(f: { wallet?: string; status?: OrderStatus[] } = {}) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (f.wallet !== undefined) where.push(`wallet = $${params.push(f.wallet)}`);
    if (f.status?.length) where.push(`status IN (${f.status.map((s) => `$${params.push(s)}`).join(", ")})`);
    const rows = (await this.db.query<Record<string, any>>(`SELECT data FROM payment_orders${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at`, params)).rows;
    return rows.map(PgOrderStore.parse);
  }
}

/**
 * For real-money mode: any code path that would use the old stub to take payment (revive via the legacy route) is told
 * to go through /purchases instead.
 */
export class PaymentRequiredProvider implements PaymentProvider {
  async charge(_req: PaymentRequest): Promise<PaymentReceipt> {
    return { ok: false, error: "payment_required" };
  }
}

/** What the client needs to pay: send `amountBaseUnits` of `mint` to `treasury`'s token account, include `reference` as a read-only account. */
export interface PaymentInstructions {
  orderId: string;
  kind: OrderKind;
  tier: TierId;
  listUsd: number;
  discountPct: number;
  amountUsd: number;
  amountBaseUnits: string;
  decimals: number;
  mint: string;
  /** Treasury wallet (the transfer goes to its associated token account for `mint`). */
  treasury: string;
  reference: string;
  expiresAt: number;
  cluster: "devnet" | "mainnet-beta";
}

export type ConfirmOutcome =
  | { status: "pending"; order: PaymentOrder }
  | { status: "fulfilled"; order: PaymentOrder }
  | { status: "refunded"; order: PaymentOrder }
  | { status: "refund_pending"; order: PaymentOrder };

export interface PurchaseOptions {
  service: ChallengeService;
  usdc: UsdcChain;
  store?: OrderStore;
  now?: () => number;
  /** Quote validity. Default 30 minutes (15 in mainnet mode). */
  quoteTtlMs?: number;
  /**
   * Called once a checkout order is fulfilled (account opened or revive applied).
   * Used for referral commission. Must not move money. A throw does not roll the order back;
   * callers that need the purchase to succeed even if the hook fails should catch.
   */
  onFulfilled?: (order: PaymentOrder) => Promise<void>;
  /**
   * Squire launch on Solana MAINNET: only the sale's tier can be bought, a quote must win a slot of the capped sale,
   * revives are closed, and nothing is ever sent back automatically (refunds become `refund_due` for an admin).
   */
  mainnet?: { sale: SquireSale };
  /**
   * Mainnet knight mint. The account is opened first; the mint runs after and a failure stays fulfilled for retry.
   * Off by default: devnet still mints inside create and refunds when that mint fails.
   */
  bestEffortKnightMint?: boolean;
}

/** Mainnet receivers can look up a payment by the order's reference key (Solana Pay), without the buyer's signature. */
interface FindsSignatures {
  findSignatures(reference: string): Promise<string[]>;
}
const canFind = (u: unknown): u is FindsSignatures => typeof (u as FindsSignatures)?.findSignatures === "function";
const LATE_PAYMENT_LOOKBACK_MS = 24 * 60 * 60_000;

const QUOTE_TTL_MS = 30 * 60_000;

/** Mint errors can echo a transaction. Drop anything that looks like a secret byte array. */
function knightMintErrorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return msg.replace(/\[[\d,\s]{8,}\]/g, "[redacted]").slice(0, 240);
}

export const orderChallengeId = (orderId: string) => reviveChallengeId(orderId);

export class PurchaseService {
  private readonly svc: ChallengeService;
  readonly usdc: UsdcChain;
  private readonly store: OrderStore;
  private readonly now: () => number;
  private readonly ttl: number;
  private chains = new Map<string, Promise<unknown>>();
  readonly sale?: SquireSale;
  private readonly onFulfilled?: (order: PaymentOrder) => Promise<void>;
  private readonly bestEffortKnightMint: boolean;

  constructor(o: PurchaseOptions) {
    this.svc = o.service;
    this.usdc = o.usdc;
    this.store = o.store ?? new InMemoryOrderStore();
    this.now = o.now ?? Date.now;
    this.sale = o.mainnet?.sale;
    this.ttl = o.quoteTtlMs ?? (this.sale ? 15 * 60_000 : QUOTE_TTL_MS);
    this.onFulfilled = o.onFulfilled;
    this.bestEffortKnightMint = o.bestEffortKnightMint ?? false;
  }

  get cluster(): "devnet" | "mainnet-beta" {
    return this.sale ? "mainnet-beta" : "devnet";
  }

  private serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => undefined);
    this.chains.set(key, tail);
    void tail.then(() => {
      if (this.chains.get(key) === tail) this.chains.delete(key);
    });
    return run;
  }

  private instructions(o: PaymentOrder): PaymentInstructions {
    return {
      orderId: o.id,
      kind: o.kind,
      tier: o.tier,
      listUsd: o.listUsd,
      discountPct: o.discountPct,
      amountUsd: o.amountUsd,
      amountBaseUnits: o.amountBaseUnits,
      decimals: this.usdc.decimals,
      mint: this.usdc.mint,
      treasury: this.usdc.treasury,
      reference: o.reference,
      expiresAt: o.expiresAt,
      cluster: this.cluster,
    };
  }

  private async newOrder(a: Pick<PaymentOrder, "kind" | "wallet" | "tier" | "sourceChallengeId" | "knightAsset" | "knightName" | "listUsd" | "discountPct" | "amountUsd">): Promise<PaymentOrder> {
    const t = this.now();
    const o: PaymentOrder = {
      ...a,
      id: `ord_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
      amountBaseUnits: usdToBaseUnits(a.amountUsd, this.usdc.decimals).toString(),
      reference: base58Encode(randomBytes(32)),
      status: "pending",
      createdAt: t,
      updatedAt: t,
      expiresAt: t + this.ttl,
    };
    if (this.sale && o.kind === "challenge") {
      // The slot is taken before the order exists, so a sold-out sale never leaves a payable quote behind.
      if (!(await this.sale.hold(o.id, o.expiresAt, o.wallet))) throw new ServiceError(409, "sold_out", "Squire is sold out");
      try {
        await this.store.save(o);
      } catch (e) {
        await this.sale.release(o.id);
        throw e;
      }
      return o;
    }
    await this.store.save(o);
    return o;
  }

  /** Unexpired Squire quote this wallet can still pay. Asking again returns that order instead of taking another slot. */
  private async liveSquireQuote(wallet: string): Promise<boolean> {
    const tier = this.sale?.config.tier;
    if (!tier) return false;
    const rows = await this.list(wallet);
    return rows.some((o) => o.kind === "challenge" && o.tier === tier && o.status === "pending" && o.expiresAt > this.now());
  }

  /**
   * GET /launch sets `squire.testSlot` from this. It is true only for an allowlisted wallet when the public state is
   * not open and quoteChallenge would still accept them (a free slot under their limit, or a quote they already hold).
   * A public wallet, including one that is signed in, always gets false. The allowlist itself is not returned.
   */
  async testSlotFor(wallet: string): Promise<boolean> {
    const sale = this.sale;
    if (!sale?.checkoutOn || !sale.config.testWallets.has(wallet)) return false;
    if (await sale.testSlotEligible(wallet)) return true;
    // The last slot can be this wallet's own unexpired quote. Check that only after the cheap answer was no.
    if ((await sale.status()).state === "open") return false;
    if (!(await this.liveSquireQuote(wallet))) return false;
    return sale.testSlotEligible(wallet, true);
  }

  /** Quote a challenge purchase. Fails now (before anyone pays) when the account could not be opened: caps, tier gating, knight ownership. */
  async quoteChallenge(a: { wallet: string; tier: TierId; knightAsset?: string; knightName?: string }): Promise<PaymentInstructions> {
    if (a.tier === "demo" || !(a.tier in CHALLENGE_FEES_USD)) throw new ServiceError(400, "unknown_tier", "Only paid tiers are bought");
    if (this.sale) {
      if (a.tier !== this.sale.config.tier) throw new ServiceError(409, "waitlist_only", "Only Squire is on sale. Join the waitlist for this tier.");
      const g = this.sale.gate(a.wallet, this.now());
      if (!g.ok) throw new ServiceError(403, g.reason, g.reason === "sale_not_open" ? "Squire is not on sale yet" : "Squire checkout is closed", { opensAt: this.sale.config.opensAt });
      // One open quote per wallet: asking again returns the same quote instead of taking another slot.
      const open = (await this.store.list({ wallet: a.wallet, status: ["pending"] })).find((x) => x.kind === "challenge" && x.tier === a.tier && x.expiresAt > this.now());
      if (open) return this.instructions(open);
    }
    await this.svc.assertCanCreate({ tier: a.tier, wallet: a.wallet, knightAsset: a.knightAsset });
    const fee = CHALLENGE_FEES_USD[a.tier];
    const o = await this.newOrder({ kind: "challenge", wallet: a.wallet, tier: a.tier, knightAsset: a.knightAsset, knightName: a.knightName?.trim().slice(0, 24) || undefined, listUsd: fee, discountPct: 0, amountUsd: fee });
    return this.instructions(o);
  }

  /** Quote a revive: 20% off the tier fee (rulebook section 17). Only the current holder of a Wounded knight can buy it. */
  async quoteRevive(a: { wallet: string; challengeId: string }): Promise<PaymentInstructions> {
    if (this.sale) throw new ServiceError(409, "revive_closed", "Revives are not on sale yet");
    if (!(await this.svc.canAct(a.challengeId, a.wallet))) throw new ServiceError(403, "not_owner", "This knight is not yours");
    const info = await this.svc.reviveInfo(a.challengeId);
    if (!info.eligible) throw new ServiceError(info.reason === "revive_cooldown" ? 429 : 409, info.reason!, `Revive unavailable: ${info.reason}`, info);
    const list = TIERS[info.tier].fee;
    const o = await this.newOrder({
      kind: "revive",
      wallet: a.wallet,
      tier: info.tier,
      sourceChallengeId: a.challengeId,
      listUsd: list,
      discountPct: 20,
      amountUsd: info.fee,
    });
    return this.instructions(o);
  }

  async get(id: string, wallet?: string): Promise<PaymentOrder> {
    const o = await this.store.get(id);
    if (!o) throw new ServiceError(404, "order_not_found", "Unknown order");
    if (wallet !== undefined && o.wallet !== wallet) throw new ServiceError(403, "not_owner", "This order belongs to another wallet");
    return o;
  }

  list(wallet: string) {
    return this.store.list({ wallet });
  }

  /**
   * The payer submits the transfer signature. We verify it ON CHAIN (mint, destination, amount, payer, reference, age),
   * then fulfil. Safe to call repeatedly: a fulfilled order returns its result, a paid-but-unfinished order resumes.
   */
  confirm(orderId: string, a: { signature: string; wallet?: string }): Promise<ConfirmOutcome> {
    return this.serial(orderId, async () => {
      let o = await this.get(orderId, a.wallet);
      if (o.signature && o.signature !== a.signature) throw new ServiceError(409, "order_already_paid", "This order is already settled by a different transfer");
      if (o.status === "fulfilled" || o.status === "refunded") {
        if (o.status === "fulfilled" && this.bestEffortKnightMint && o.kind === "challenge" && o.knightMint !== "minted") {
          return { status: "fulfilled", order: await this.mintKnightBestEffort(o) };
        }
        return { status: o.status, order: o };
      }
      if (o.status === "refund_due") return { status: "refund_pending", order: o };
      // Mainnet: a payment that lands after the quote expired is still verified (it gets a slot if one is free,
      // otherwise it is flagged for a manual refund). Devnet keeps the old rule: an expired quote is refused.
      const late = Boolean(this.sale) && o.status === "expired";
      if (o.status === "expired" && !late) throw new ServiceError(410, "order_expired", "This quote has expired: request a new one");
      if (o.status === "pending" || late) {
        if (!this.sale && this.now() > o.expiresAt) {
          o = await this.update(o, { status: "expired" });
          throw new ServiceError(410, "order_expired", "This quote has expired: request a new one (a late payment can be refunded: contact support with the signature)");
        }
        const r = await this.tryPay(o, a.signature);
        if (r.kind === "pending") {
          if (this.sale && o.submittedSignature !== a.signature) o = await this.update(o, { submittedSignature: a.signature });
          return { status: "pending", order: o };
        }
        if (r.kind === "invalid") throw new ServiceError(402, `payment_${r.reason}`, `Payment rejected: ${r.reason}`, r.detail);
        o = r.order;
      }
      if (o.status === "paid") return this.fulfil(o);
      return this.refund(o);
    });
  }

  /** Verify one signature against the order on chain; on success the order becomes `paid` (the signature is claimed once, ever). */
  private async tryPay(
    o: PaymentOrder,
    signature: string,
  ): Promise<{ kind: "paid"; order: PaymentOrder } | { kind: "pending" } | { kind: "invalid"; reason: string; detail?: Record<string, unknown> }> {
    const other = await this.store.findBySignature(signature);
    if (other && other.id !== o.id) throw new ServiceError(409, "signature_reused", "That transfer already paid for another order");
    const v = await this.usdc.verifyPayment({
      signature,
      wallet: o.wallet,
      reference: o.reference,
      amountBaseUnits: BigInt(o.amountBaseUnits),
      notBeforeMs: o.createdAt,
    });
    if (v.status === "pending") return { kind: "pending" };
    if (v.status === "invalid") return { kind: "invalid", reason: v.reason, detail: v.detail };
    try {
      const order = await this.update(o, { status: "paid", signature, payerTokenAccount: v.payerTokenAccount, paidBaseUnits: v.paidBaseUnits.toString() });
      return { kind: "paid", order };
    } catch (e) {
      if ((e as Error).message === "signature_taken") throw new ServiceError(409, "signature_reused", "That transfer already paid for another order");
      throw e;
    }
  }

  private async update(o: PaymentOrder, patch: Partial<PaymentOrder>): Promise<PaymentOrder> {
    const next = { ...o, ...patch, updatedAt: this.now() };
    await this.store.save(next);
    return next;
  }

  /**
   * Mint after the account is open. A chain error records `failed` and leaves the order fulfilled.
   * The asset address is deterministic, so a later retry cannot mint a second knight.
   */
  private async mintKnightBestEffort(o: PaymentOrder): Promise<PaymentOrder> {
    if (o.knightMint === "minted" || !o.challengeId) return o;
    const asset = this.svc.knightAssetForOrder(o.id);
    try {
      const res = await this.svc.mintKnightForChallenge(o.challengeId, o.id);
      return this.update(o, { knightMint: "minted", knightId: res.asset, knightMintError: undefined });
    } catch (e) {
      return this.update(o, { knightMint: "failed", ...(asset ? { knightId: asset } : {}), knightMintError: knightMintErrorText(e) });
    }
  }

  /**
   * Retry fulfilled orders whose knight has not landed, and relink a challenge whose id was written by the backfill
   * CLI while this process still had the old row. No-op when mainnet knight mint is off.
   */
  async retryKnightMints(): Promise<{ minted: number; failed: number; pending: number; linked: number }> {
    const out = { minted: 0, failed: 0, pending: 0, linked: 0 };
    if (!this.bestEffortKnightMint) return out;
    const rows = await this.store.list({ status: ["fulfilled"] });
    for (const o of rows) {
      if (o.kind !== "challenge") continue;
      await this.serial(o.id, async () => {
        const cur = await this.store.get(o.id);
        if (!cur) return;
        if (cur.knightMint === "minted" && cur.knightId && cur.challengeId) {
          if (await this.svc.ensureKnightLinked(cur.challengeId, cur.knightId)) out.linked++;
          return;
        }
        if (cur.knightMint !== "pending" && cur.knightMint !== "failed") return;
        const next = await this.mintKnightBestEffort(cur);
        if (next.knightMint === "minted") out.minted++;
        else if (next.knightMint === "failed") out.failed++;
        else out.pending++;
      });
    }
    return out;
  }

  /** Open the account, then (mainnet knight mint only) mint without ever turning a mint error into a refund. */
  private async fulfil(o: PaymentOrder): Promise<ConfirmOutcome> {
    const outcome = await this.openPaidAccount(o);
    if (outcome.status !== "fulfilled" || !this.bestEffortKnightMint || outcome.order.kind !== "challenge" || outcome.order.knightMint === "minted") return outcome;
    return { status: "fulfilled", order: await this.mintKnightBestEffort(outcome.order) };
  }

  /** Mint / open the account. Any failure after the money is taken goes to refund; success is fulfilled. Idempotent by order id. */
  private async openPaidAccount(o: PaymentOrder): Promise<ConfirmOutcome> {
    if (this.sale && o.kind === "challenge" && !o.challengeId) {
      // The money is in. Turn the held slot into a sale, or take a free one if the hold lapsed. None left: the
      // buyer paid after the sale sold out, so the order is flagged for a manual refund (never sent automatically).
      if (!(await this.sale.sell(o.id, o.wallet))) {
        o = await this.update(o, { status: "refund_due", failure: "sold_out_after_payment" });
        return { status: "refund_pending", order: o };
      }
    }
    try {
      if (o.kind === "challenge") {
        const st = await this.svc.create(
          { tier: o.tier, wallet: o.wallet, knightAsset: o.knightAsset, knight: o.knightName, stage: "evaluation" },
          { id: orderChallengeId(o.id), paid: { orderId: o.id, ref: o.signature!, amountUsd: o.amountUsd } },
        );
        const patch: Partial<PaymentOrder> = { status: "fulfilled", challengeId: st.id, knightId: st.knightId, failure: undefined };
        if (this.bestEffortKnightMint) {
          patch.knightMint = "pending";
          const predicted = this.svc.knightAssetForOrder(o.id);
          if (predicted) patch.knightId = predicted;
        }
        o = await this.update(o, patch);
      } else {
        const res = await this.svc.revive(o.sourceChallengeId!, {
          actorWallet: o.wallet,
          prepaid: { orderId: o.id, ref: o.signature!, amountUsd: o.amountUsd },
        });
        o = await this.update(o, { status: "fulfilled", challengeId: res.state.id, knightId: res.state.knightId, failure: undefined });
      }
      if (this.onFulfilled) await this.onFulfilled(o);
      return { status: "fulfilled", order: o };
    } catch (e) {
      const msg = e instanceof ServiceError ? `${e.code}: ${e.message}` : (e as Error).message;
      if (this.sale) await this.sale.free(o.id);
      o = await this.update(o, { status: "refund_pending", failure: msg });
      return this.refund(o);
    }
  }

  /** Send the money back to the payer's token account. Idempotent per order. A failed send keeps the order in refund_failed for a retry. */
  private async refund(o: PaymentOrder): Promise<ConfirmOutcome> {
    if (this.sale) {
      // Receive-only mainnet checkout: never send money from here. An admin refunds by hand and marks it refunded.
      if (o.status !== "refund_due") o = await this.update(o, { status: "refund_due" });
      return { status: "refund_pending", order: o };
    }
    try {
      const r = await this.usdc.refund({ orderId: o.id, toTokenAccount: o.payerTokenAccount!, amountBaseUnits: BigInt(o.paidBaseUnits ?? o.amountBaseUnits) });
      o = await this.update(o, { status: "refunded", refundSignature: r.signature });
      return { status: "refunded", order: o };
    } catch (e) {
      o = await this.update(o, { status: "refund_failed", failure: `${o.failure ?? "refund"} | refund send failed: ${(e as Error).message}` });
      return { status: "refund_pending", order: o };
    }
  }

  /**
   * Finish what a crash or an RPC outage left half done: paid orders are fulfilled (or refunded), owed refunds are
   * retried, stale quotes expire. The worker calls this on an interval.
   */
  async reconcile(): Promise<{ fulfilled: number; refunded: number; expired: number; stillOwed: number; late?: number }> {
    const out = { fulfilled: 0, refunded: 0, expired: 0, stillOwed: 0, late: 0 };
    const open = await this.store.list({ status: ["pending", "paid", "refund_pending", "refund_failed"] });
    for (const o of open) {
      await this.serial(o.id, async () => {
        const cur = await this.store.get(o.id);
        if (!cur) return;
        if (cur.status === "pending") {
          if (this.sale) {
            const paid = await this.findPayment(cur);
            if (paid) {
              const r = await this.fulfil(paid);
              if (r.status === "fulfilled") out.fulfilled++;
              else out.stillOwed++;
              return;
            }
          }
          if (this.now() > cur.expiresAt) {
            await this.update(cur, { status: "expired" });
            if (this.sale) await this.sale.release(cur.id);
            out.expired++;
          }
          return;
        }
        const r = cur.status === "paid" ? await this.fulfil(cur) : await this.refund(cur);
        if (r.status === "fulfilled") out.fulfilled++;
        else if (r.status === "refunded") out.refunded++;
        else out.stillOwed++;
      });
    }
    if (this.sale) {
      // Late payments: a buyer who paid after the quote expired (and closed the tab) is still picked up.
      const since = this.now() - LATE_PAYMENT_LOOKBACK_MS;
      const expired = (await this.store.list({ status: ["expired"] })).filter((o) => o.createdAt >= since);
      for (const o of expired) {
        await this.serial(o.id, async () => {
          const cur = await this.store.get(o.id);
          if (!cur || cur.status !== "expired") return;
          const paid = await this.findPayment(cur);
          if (!paid) return;
          out.late++;
          const r = await this.fulfil(paid);
          if (r.status === "fulfilled") out.fulfilled++;
          else out.stillOwed++;
        });
      }
      await this.sale.releaseExpired();
    }
    return out;
  }

  /** Mainnet: look for a finalized payment for this order (the submitted signature, then the reference key). */
  private async findPayment(o: PaymentOrder): Promise<PaymentOrder | undefined> {
    const sigs = new Set<string>();
    if (o.submittedSignature) sigs.add(o.submittedSignature);
    if (canFind(this.usdc)) {
      try {
        for (const s of await this.usdc.findSignatures(o.reference)) sigs.add(s);
      } catch {
        /* RPC hiccup: the next run tries again */
      }
    }
    for (const sig of sigs) {
      try {
        const r = await this.tryPay(o, sig);
        if (r.kind === "paid") return r.order;
      } catch {
        /* reused or RPC error: try the next one */
      }
    }
    return undefined;
  }

  /** Admin: orders that need a manual refund (mainnet), oldest first. */
  refundsDue(): Promise<PaymentOrder[]> {
    return this.store.list({ status: ["refund_due"] });
  }

  /** Admin: record a refund that was sent by hand from the receiver wallet. */
  markRefunded(orderId: string, refundSignature: string): Promise<PaymentOrder> {
    return this.serial(orderId, async () => {
      const o = await this.get(orderId);
      if (o.status === "refunded") return o;
      if (o.status !== "refund_due") throw new ServiceError(409, "not_refund_due", `Order is ${o.status}, not refund_due`);
      return this.update(o, { status: "refunded", refundSignature });
    });
  }
}
