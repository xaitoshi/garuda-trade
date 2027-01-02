import { randomBytes, randomUUID } from "node:crypto";
import type { Db } from "@garuda/db";
import { CHALLENGE_FEES_USD, usdToBaseUnits, type UsdcChain } from "@garuda/chain";
import { TIERS, type TierId } from "@garuda/risk-engine";
import { base58Encode } from "./base58.js";
import { ChallengeService, ServiceError, reviveChallengeId } from "./service.js";
import type { PaymentProvider, PaymentReceipt, PaymentRequest } from "./payments.js";
import type { SquireSale } from "./squire-sale.js";
import { ClaimError, claimServiceError, normaliseClaimCode, type ClaimCodeService, type DiscountQuote } from "./claim-codes.js";
import type { PointsService } from "./points.js";
import type { KnightNameService } from "./knight-names.js";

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

/** Multi-account checkout: one account of a `quantity > 1` order. Unit 1 is mirrored in the order's top-level fields. */
export interface OrderUnit {
  /** `<orderId>` for unit 1, `<orderId>_<n>` after. Fixes the challenge id, the sale slot and the knight asset. */
  key: string;
  challengeId?: string;
  knightId?: string;
  knightMint?: KnightMintStatus;
  knightMintError?: string;
}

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
  /** Accounts bought by this order (1..MAX_ACCOUNTS_PER_CHECKOUT). Absent (old orders and single buys) = 1. */
  quantity?: number;
  /** Fee per account when quantity > 1. amountBaseUnits = usdToBaseUnits(unitUsd) * quantity. */
  unitUsd?: number;
  /** quantity > 1: one entry per account, in order. Top-level challengeId / knightId mirror units[0]; knightMint is the aggregate. */
  units?: OrderUnit[];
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
  /** Discount code applied to this order (normalised). amountUsd is already net of it; listUsd is the per-account list fee. */
  discountCode?: string;
  discountKind?: "usd_off" | "pct_off";
  /** Dollars the code took off the whole order. */
  discountUsd?: number;
  /** Garuda Points taken off after the code (docs/prd/points.md). 1 point = $0.01. amountUsd is already net of it. */
  pointsUsed?: number;
  pointsUsd?: number;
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
  /** Accounts this payment buys. */
  quantity: number;
  /** Fee per account (amountUsd = unitUsd * quantity). */
  unitUsd: number;
  /** Discount code on this order: amountUsd is already net of discountUsd (the whole-order discount). */
  discountCode?: string;
  discountUsd?: number;
  /** Points on this order (held until payment): amountUsd is already net of pointsUsd. */
  pointsUsed?: number;
  pointsUsd?: number;
}

/** Most accounts one checkout can buy. */
export const MAX_ACCOUNTS_PER_CHECKOUT = 10;
/** Most accounts of one tier a wallet can hold through checkout (paid, fulfilled, and live quotes, by quantity). */
export const MAX_ACCOUNTS_PER_WALLET_TIER = 10;

export const orderQuantity = (o: Pick<PaymentOrder, "quantity">): number => o.quantity ?? 1;
/** Unit key: the order id for unit 1 (so a single buy keeps its old ids), `<orderId>_<n>` for unit n >= 2. */
export const unitKey = (orderId: string, index: number): string => (index === 0 ? orderId : `${orderId}_${index + 1}`);
export const orderUnitKeys = (o: Pick<PaymentOrder, "id" | "quantity">): string[] => Array.from({ length: orderQuantity(o) }, (_, i) => unitKey(o.id, i));
/** Knight names for a multi order: "Name", "Name #2", ... within the 24-character limit. */
export function unitKnightName(name: string | undefined, index: number): string | undefined {
  if (!name || index === 0) return name;
  const suffix = ` #${index + 1}`;
  return `${name.slice(0, 24 - suffix.length).trimEnd()}${suffix}`;
}
const aggregateMint = (units: OrderUnit[]): KnightMintStatus =>
  units.every((u) => u.knightMint === "minted") ? "minted" : units.some((u) => u.knightMint === "failed") ? "failed" : "pending";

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
   * Solana MAINNET checkout. Squire and, when set, Pixel Knight can be bought. Each holds a slot on its own sale.
   * Knight, Paladin and Ascended stay on the waitlist. Revives are closed, and nothing is ever sent back
   * automatically (refunds become `refund_due` for an admin).
   */
  mainnet?: { sale: SquireSale; pixelKnight?: SquireSale };
  /**
   * Mainnet knight mint. The account is opened first; the mint runs after and a failure stays fulfilled for retry.
   * Off by default: devnet still mints inside create and refunds when that mint fails.
   */
  bestEffortKnightMint?: boolean;
  /** Discount codes (usd_off / pct_off) on checkout. Without it a quote that carries a code is refused. */
  claimCodes?: ClaimCodeService;
  /** Garuda Points: earn on fulfilled challenge orders, spend at checkout. Without it usePoints is ignored. */
  points?: PointsService;
  /** Unique knight names. When set, a taken custom name is refused at quote and re-rolled at fulfillment. */
  knightNames?: KnightNameService;
}

/** Mainnet receivers can look up a payment by the order's reference key (Solana Pay), without the buyer's signature. */
interface FindsSignatures {
  findSignatures(reference: string): Promise<string[]>;
}
const canFind = (u: unknown): u is FindsSignatures => typeof (u as FindsSignatures)?.findSignatures === "function";
const LATE_PAYMENT_LOOKBACK_MS = 24 * 60 * 60_000;
/** `failure` written on a pending quote that a newer quote of another quantity replaced. */
const REPLACED_QUOTE = "replaced_by_new_quote";

const QUOTE_TTL_MS = 30 * 60_000;

/** Mint errors can echo a transaction. Drop anything that looks like a secret byte array. */
function knightMintErrorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return msg.replace(/\[[\d,\s]{8,}\]/g, "[redacted]").slice(0, 240);
}

const newOrderId = () => `ord_${randomUUID().replace(/-/g, "").slice(0, 16)}`;

/** A code failure at quote time reads the same as any other checkout refusal. */
function asServiceError(e: unknown): unknown {
  return e instanceof ClaimError ? claimServiceError(e) : e;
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
  /** Pixel Knight's own cap. Absent on older mainnet wiring: that tier stays on the waitlist. */
  readonly pixelKnight?: SquireSale;
  private readonly onFulfilled?: (order: PaymentOrder) => Promise<void>;
  private readonly bestEffortKnightMint: boolean;
  private readonly codes?: ClaimCodeService;
  private readonly points?: PointsService;
  knightNameService?: KnightNameService;

  constructor(o: PurchaseOptions) {
    this.codes = o.claimCodes;
    this.points = o.points;
    this.knightNameService = o.knightNames;
    this.svc = o.service;
    this.usdc = o.usdc;
    this.store = o.store ?? new InMemoryOrderStore();
    this.now = o.now ?? Date.now;
    this.sale = o.mainnet?.sale;
    this.pixelKnight = o.mainnet?.pixelKnight;
    this.ttl = o.quoteTtlMs ?? (this.sale ? 15 * 60_000 : QUOTE_TTL_MS);
    this.onFulfilled = o.onFulfilled;
    this.bestEffortKnightMint = o.bestEffortKnightMint ?? false;
  }

  get cluster(): "devnet" | "mainnet-beta" {
    return this.sale ? "mainnet-beta" : "devnet";
  }

  useKnightNames(names: KnightNameService): void {
    this.knightNameService = names;
  }

  /** Names held by live checkout quotes, so a suggestion cannot collide with a name already on an unpaid order. */
  async reservedKnightNames(exceptWallet?: string): Promise<string[]> {
    const out: string[] = [];
    for (const o of await this.store.list({ status: ["pending", "paid"] })) {
      if (exceptWallet && o.wallet === exceptWallet) continue;
      if (!o.knightName) continue;
      const q = orderQuantity(o);
      for (let i = 0; i < q; i++) {
        const n = unitKnightName(o.knightName, i);
        if (n) out.push(n);
      }
    }
    return out;
  }

  /** Quote name: keep a free custom name, refuse a taken one, or assign a unique suggestion when none was sent. */
  private async resolveQuoteName(wallet: string, raw: string | undefined, quantity: number): Promise<string | undefined> {
    const trimmed = raw?.trim().slice(0, 24) || undefined;
    if (!this.knightNameService) return trimmed;
    if (!trimmed) return (await this.knightNameService.suggest(wallet)).name;
    for (let i = 0; i < quantity; i++) {
      const unit = unitKnightName(trimmed, i)!;
      const check = await this.knightNameService.check(unit, wallet);
      if (!check.available) {
        throw new ServiceError(409, "knight_name_taken", `The name ${unit} is taken`, { alternative: check.alternative, name: unit });
      }
    }
    await this.knightNameService.reserve(trimmed, wallet);
    for (let i = 1; i < quantity; i++) await this.knightNameService.reserve(unitKnightName(trimmed, i)!, wallet);
    return trimmed;
  }

  /** After payment: keep the quoted name when it is still free, otherwise pick a new unique name. */
  private async resolveOpenName(wallet: string, raw: string | undefined, index: number): Promise<string | undefined> {
    const unit = unitKnightName(raw, index);
    if (!this.knightNameService) return unit;
    return this.knightNameService.allocateForOpen(unit, wallet, true);
  }

  /** The capped sale this challenge order draws a slot from. Undefined off mainnet, and for a waitlisted tier. */
  private slotSale(o: { kind: OrderKind; tier: TierId }): SquireSale | undefined {
    if (!this.sale || o.kind !== "challenge") return undefined;
    if (o.tier === "pixel_knight") return this.pixelKnight;
    if (o.tier === this.sale.config.tier) return this.sale;
    return undefined;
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
      quantity: orderQuantity(o),
      unitUsd: o.unitUsd ?? o.amountUsd,
      ...(o.discountCode ? { discountCode: o.discountCode, discountUsd: o.discountUsd } : {}),
      ...(o.pointsUsed ? { pointsUsed: o.pointsUsed, pointsUsd: o.pointsUsd } : {}),
    };
  }

  /** Give back what the order held: the code use and the points. With refund (the money goes back) a posted points spend is returned too. */
  private async releaseDiscount(o: Pick<PaymentOrder, "id" | "discountCode" | "wallet" | "pointsUsed">, opts: { refund?: boolean } = {}): Promise<void> {
    if (o.discountCode && this.codes) await this.codes.releaseDiscount(o.discountCode, o.id);
    if (o.pointsUsed && this.points) await this.points.release(o.id, o.wallet, opts);
  }

  private async consumeDiscount(o: Pick<PaymentOrder, "id" | "discountCode" | "wallet" | "pointsUsed">): Promise<void> {
    if (o.discountCode && this.codes) await this.codes.consumeDiscount(o.discountCode, o.id, o.wallet);
    if (o.pointsUsed && this.points) await this.points.consume(o.id, o.wallet, o.pointsUsed);
  }

  /** After an order is fulfilled: referral commission (onFulfilled) and the 10% points credit. Neither can undo the order. */
  private async afterFulfilled(o: PaymentOrder): Promise<void> {
    if (this.onFulfilled) await this.onFulfilled(o as PaymentOrder);
    if (this.points && o.kind === "challenge") {
      try {
        await this.points.creditPurchase(o);
      } catch (e) {
        console.error("[garuda-points] purchase credit failed for " + o.id + ": " + (e instanceof Error ? e.message : e));
      }
    }
  }

  /**
   * Accounts of `tier` this wallet holds or is buying through checkout, by quantity: paid and fulfilled orders,
   * unexpired quotes, and quotes replaced by a newer one while their original expiry has not passed (a payment already
   * signed for the old quote can still land and be fulfilled by the late-payment path).
   */
  async accountsHeld(wallet: string, tier: TierId): Promise<number> {
    const rows = await this.store.list({ wallet, status: ["pending", "paid", "fulfilled", "expired"] });
    const t = this.now();
    return rows
      .filter((o) => o.kind === "challenge" && o.tier === tier && (o.status === "paid" || o.status === "fulfilled" || (o.expiresAt > t && (o.status === "pending" || o.failure === REPLACED_QUOTE))))
      .reduce((n, o) => n + orderQuantity(o), 0);
  }

  private async newOrder(
    a: Pick<PaymentOrder, "kind" | "wallet" | "tier" | "sourceChallengeId" | "knightAsset" | "knightName" | "listUsd" | "discountPct" | "amountUsd">,
    quantity = 1,
    extra: { id?: string; expiresAt?: number; discount?: DiscountQuote; points?: { pointsUsed: number; pointsUsd: number; totalUsd: number } } = {},
  ): Promise<PaymentOrder> {
    const t = this.now();
    const pts = extra.points && extra.points.pointsUsed > 0 ? extra.points : undefined;
    // Points come off after the code: the order is then one total, priced like a discounted order.
    const d: { totalUsd: number; code?: string; kind?: DiscountQuote["kind"]; discountUsd?: number } | undefined = pts
      ? { ...(extra.discount ? { code: extra.discount.code, kind: extra.discount.kind, discountUsd: extra.discount.discountUsd } : {}), totalUsd: pts.totalUsd }
      : extra.discount;
    // Multi: price one account in base units and multiply, so the total never drifts with float math.
    // A discounted order is one total: the discount applies once to the whole order, so the total is priced directly.
    const multi = d
      ? quantity > 1 ? { quantity, unitUsd: Math.round((d.totalUsd / quantity) * 100) / 100, amountUsd: d.totalUsd } : undefined
      : quantity > 1 ? { quantity, unitUsd: a.amountUsd, amountUsd: Math.round(a.amountUsd * quantity * 100) / 100 } : undefined;
    const o: PaymentOrder = {
      ...a,
      ...multi,
      ...(d?.code ? { discountCode: d.code, discountKind: d.kind, discountUsd: d.discountUsd } : {}),
      ...(pts ? { pointsUsed: pts.pointsUsed, pointsUsd: pts.pointsUsd, amountUsd: pts.totalUsd } : {}),
      id: extra.id ?? newOrderId(),
      amountBaseUnits: d ? usdToBaseUnits(d.totalUsd, this.usdc.decimals).toString() : (usdToBaseUnits(a.amountUsd, this.usdc.decimals) * BigInt(quantity)).toString(),
      reference: base58Encode(randomBytes(32)),
      status: "pending",
      createdAt: t,
      updatedAt: t,
      expiresAt: extra.expiresAt ?? t + this.ttl,
    };
    const sale = this.slotSale(o);
    if (sale) {
      // The slots are taken before the order exists, so a sold-out sale never leaves a payable quote behind.
      // One slot per account, all or nothing. Pixel Knight slots are not Squire slots.
      const keys = orderUnitKeys(o);
      const name = TIERS[sale.config.tier].name;
      if (!(await sale.holdAll(keys, o.expiresAt, o.wallet))) {
        const left = (await sale.status()).left;
        if (keys.length > 1 && left > 0) throw new ServiceError(409, "not_enough_left", `Only ${left} ${name} left`, { left });
        throw new ServiceError(409, "sold_out", `${name} is sold out`, { left: 0 });
      }
      try {
        await this.store.save(o);
      } catch (e) {
        await sale.releaseAll(keys);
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
  async quoteChallenge(a: { wallet: string; tier: TierId; knightAsset?: string; knightName?: string; quantity?: number; code?: string; usePoints?: boolean; points?: number }): Promise<PaymentInstructions> {
    if (a.tier === "demo" || !(a.tier in CHALLENGE_FEES_USD)) throw new ServiceError(400, "unknown_tier", "Only paid tiers are bought");
    const quantity = a.quantity ?? 1;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ACCOUNTS_PER_CHECKOUT) {
      throw new ServiceError(400, "bad_quantity", `Buy between 1 and ${MAX_ACCOUNTS_PER_CHECKOUT} accounts at a time`, { max: MAX_ACCOUNTS_PER_CHECKOUT });
    }
    if (quantity > 1 && a.knightAsset) throw new ServiceError(400, "bad_quantity", "A knight levels into one account: buy one at a time with knightAsset");
    const wantCode = a.code?.trim() ? normaliseClaimCode(a.code) : undefined;
    if (wantCode && !this.codes) throw new ServiceError(400, "codes_unavailable", "Codes are not available at checkout right now");
    const usePoints = Boolean(a.usePoints) && Boolean(this.points) && a.points !== 0;
    if (this.sale) {
      const sale = this.slotSale({ kind: "challenge", tier: a.tier });
      if (!sale) throw new ServiceError(409, "waitlist_only", "This tier is on the waitlist.");
      const g = sale.gate(a.wallet, this.now());
      const name = TIERS[sale.config.tier].name;
      if (!g.ok) throw new ServiceError(403, g.reason, g.reason === "sale_not_open" ? `${name} is not on sale yet` : `${name} checkout is closed`, { opensAt: sale.config.opensAt });
      // One open quote per wallet: asking again for the same quantity returns the same quote instead of taking more
      // slots. A different quantity replaces it, unless a payment for it was already submitted.
      const open = (await this.store.list({ wallet: a.wallet, status: ["pending"] })).find((x) => x.kind === "challenge" && x.tier === a.tier && x.expiresAt > this.now());
      if (open) {
        const samePoints = usePoints ? Boolean(open.pointsUsed) && (a.points === undefined || open.pointsUsed === a.points) : !open.pointsUsed;
        if (orderQuantity(open) === quantity && open.discountCode === wantCode && samePoints) return this.instructions(open);
        await this.replaceQuote(open.id);
      }
    }
    const held = await this.accountsHeld(a.wallet, a.tier);
    if (held + quantity > MAX_ACCOUNTS_PER_WALLET_TIER) {
      const left = Math.max(0, MAX_ACCOUNTS_PER_WALLET_TIER - held);
      throw new ServiceError(409, "wallet_limit", `Each wallet can hold up to ${MAX_ACCOUNTS_PER_WALLET_TIER} ${TIERS[a.tier].name} accounts${left ? `: you can buy ${left} more` : ""}`, { limit: MAX_ACCOUNTS_PER_WALLET_TIER, owned: held, left });
    }
    await this.svc.assertCanCreate({ tier: a.tier, wallet: a.wallet, knightAsset: a.knightAsset }, quantity);
    const knightName = await this.resolveQuoteName(a.wallet, a.knightName, quantity);
    const fee = CHALLENGE_FEES_USD[a.tier];
    const base = { kind: "challenge" as const, wallet: a.wallet, tier: a.tier, knightAsset: a.knightAsset, knightName, listUsd: fee };
    if (!wantCode && !usePoints) return this.instructions(await this.newOrder({ ...base, discountPct: 0, amountUsd: fee }, quantity));
    // Discount code: one use is reserved for this order (and given back if the quote expires or is replaced). The price
    // comes from the code row on the server, never from the client.
    for (const old of await this.store.list({ wallet: a.wallet, status: ["pending"] })) {
      if (old.kind !== "challenge") continue;
      // One points hold per wallet: a new points quote replaces the older one (its points come back first).
      if ((wantCode && old.discountCode === wantCode) || (usePoints && old.pointsUsed)) await this.replaceQuote(old.id);
    }
    const id = newOrderId();
    const expiresAt = this.now() + this.ttl;
    let dq: DiscountQuote | undefined;
    if (wantCode) {
      try {
        dq = await this.codes!.reserveDiscount({ code: wantCode, wallet: a.wallet, orderId: id, tier: a.tier, quantity, expiresAt });
      } catch (e) {
        throw asServiceError(e);
      }
    }
    const listTotal = Math.round(fee * quantity * 100) / 100;
    // Points (docs/prd/points.md): after the code, clamped on the server to min(requested, balance, 50% of the total).
    let pq: { pointsUsed: number; pointsUsd: number; totalUsd: number } | undefined;
    if (usePoints) {
      try {
        pq = await this.points!.reserve({ wallet: a.wallet, orderId: id, totalUsd: dq ? dq.totalUsd : listTotal, requested: a.points });
      } catch (e) {
        if (dq) await this.codes!.releaseDiscount(dq.code, id);
        throw e;
      }
      if (!pq.pointsUsed) pq = undefined;
    }
    if (!dq && !pq) return this.instructions(await this.newOrder({ ...base, discountPct: 0, amountUsd: fee }, quantity, { id, expiresAt }));
    const total = pq ? pq.totalUsd : dq!.totalUsd;
    const discountPct = dq && !pq && dq.kind === "pct_off" ? dq.value : Math.round(((listTotal - total) / listTotal) * 10_000) / 100;
    try {
      return this.instructions(await this.newOrder({ ...base, discountPct, amountUsd: total }, quantity, { id, expiresAt, discount: dq, points: pq }));
    } catch (e) {
      await this.releaseDiscount({ id, wallet: a.wallet, discountCode: dq?.code, pointsUsed: pq?.pointsUsed });
      throw e;
    }
  }

  /** Drop an unpaid quote so the wallet can quote another quantity. Refused once a signature was submitted for it. */
  private replaceQuote(orderId: string): Promise<void> {
    return this.serial(orderId, async () => {
      const cur = await this.store.get(orderId);
      if (!cur || cur.status === "expired") return;
      if (cur.status !== "pending" || cur.submittedSignature) {
        throw new ServiceError(409, "order_in_flight", "Your last checkout is still confirming. Check Accounts in a minute before buying again.", { orderId });
      }
      await this.update(cur, { status: "expired", failure: REPLACED_QUOTE });
      await this.releaseDiscount(cur);
      const sale = this.slotSale(cur);
      if (sale) await sale.releaseAll(orderUnitKeys(cur));
    });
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

  /** Payment instructions for a still-open quote. Used by the checkout fee sponsor. */
  async openPayment(id: string, wallet: string): Promise<PaymentInstructions> {
    const o = await this.get(id, wallet);
    if (o.status !== "pending") throw new ServiceError(409, "order_not_open", "This quote is no longer waiting for payment");
    if (this.now() > o.expiresAt) throw new ServiceError(410, "order_expired", "This quote has expired: request a new one");
    return this.instructions(o);
  }

  list(wallet: string) {
    return this.store.list({ wallet });
  }

  /** Every order, for admin aggregates. Callers must not send wallets to the browser. */
  listAll() {
    return this.store.list();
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
          await this.releaseDiscount(o);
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
    // Multi: the total must be exactly unit x quantity, so a corrupted row can never be paid short.
    if (o.discountCode || o.pointsUsed) {
      // Discounted: the stored total must equal list x quantity minus the code minus the points, to the cent, and match its base units.
      const expected = usdToBaseUnits(o.amountUsd, this.usdc.decimals);
      const netCents = Math.round((o.listUsd * orderQuantity(o) - (o.discountUsd ?? 0)) * 100) - Math.max(0, Math.floor(o.pointsUsed ?? 0));
      if (netCents < 1 || netCents !== Math.round(o.amountUsd * 100) || BigInt(o.amountBaseUnits) !== expected) return { kind: "invalid", reason: "amount_mismatch", detail: { required: expected.toString() } };
    } else if (orderQuantity(o) > 1) {
      const expected = usdToBaseUnits(o.unitUsd ?? 0, this.usdc.decimals) * BigInt(orderQuantity(o));
      if (!o.unitUsd || BigInt(o.amountBaseUnits) !== expected) return { kind: "invalid", reason: "amount_mismatch", detail: { required: expected.toString() } };
    }
    const v = await this.usdc.verifyPayment({
      signature,
      wallet: o.wallet,
      reference: o.reference,
      amountBaseUnits: BigInt(o.amountBaseUnits),
      notBeforeMs: o.createdAt,
    });
    if (v.status === "pending") return { kind: "pending" };
    if (v.status === "invalid") return { kind: "invalid", reason: v.reason, detail: v.detail };
    if (v.paidBaseUnits < BigInt(o.amountBaseUnits)) return { kind: "invalid", reason: "underpaid", detail: { paid: v.paidBaseUnits.toString(), required: o.amountBaseUnits } };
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
    if (orderQuantity(o) > 1) return this.mintUnitKnights(o);
    const asset = this.svc.knightAssetForOrder(o.id);
    try {
      const res = await this.svc.mintKnightForChallenge(o.challengeId, o.id);
      return this.update(o, { knightMint: "minted", knightId: res.asset, knightMintError: undefined });
    } catch (e) {
      return this.update(o, { knightMint: "failed", ...(asset ? { knightId: asset } : {}), knightMintError: knightMintErrorText(e) });
    }
  }

  /** Multi order: mint every unit whose knight has not landed. Each unit key has its own deterministic asset. */
  private async mintUnitKnights(o: PaymentOrder): Promise<PaymentOrder> {
    const units = (o.units ?? []).map((u) => ({ ...u }));
    for (const u of units) {
      if (u.knightMint === "minted" || !u.challengeId) continue;
      const asset = this.svc.knightAssetForOrder(u.key);
      try {
        const res = await this.svc.mintKnightForChallenge(u.challengeId, u.key);
        u.knightMint = "minted";
        u.knightId = res.asset;
        delete u.knightMintError;
      } catch (e) {
        u.knightMint = "failed";
        if (asset) u.knightId = asset;
        u.knightMintError = knightMintErrorText(e);
      }
    }
    const knightMint = aggregateMint(units);
    return this.update(o, { units, knightMint, knightId: units[0]?.knightId ?? o.knightId, knightMintError: knightMint === "minted" ? undefined : units.find((u) => u.knightMintError)?.knightMintError });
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
          const pairs = cur.units?.length ? cur.units.map((u) => [u.challengeId, u.knightId] as const) : [[cur.challengeId, cur.knightId] as const];
          for (const [ch, kn] of pairs) if (ch && kn && (await this.svc.ensureKnightLinked(ch, kn))) out.linked++;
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
    await this.consumeDiscount(o);
    const outcome = await this.openPaidAccount(o);
    if (outcome.status !== "fulfilled" || !this.bestEffortKnightMint || outcome.order.kind !== "challenge" || outcome.order.knightMint === "minted") return outcome;
    return { status: "fulfilled", order: await this.mintKnightBestEffort(outcome.order) };
  }

  /** Mint / open the account. Any failure after the money is taken goes to refund; success is fulfilled. Idempotent by order id. */
  private async openPaidAccount(o: PaymentOrder): Promise<ConfirmOutcome> {
    if (o.kind === "challenge" && orderQuantity(o) > 1) return this.openPaidAccounts(o);
    const sale = this.slotSale(o);
    if (sale && !o.challengeId) {
      // The money is in. Turn the held slot into a sale, or take a free one if the hold lapsed. None left: the
      // buyer paid after the sale sold out, so the order is flagged for a manual refund (never sent automatically).
      if (!(await sale.sell(o.id, o.wallet))) {
        o = await this.update(o, { status: "refund_due", failure: "sold_out_after_payment" });
        await this.releaseDiscount(o, { refund: true });
        return { status: "refund_pending", order: o };
      }
    }
    try {
      if (o.kind === "challenge") {
        const knight = await this.resolveOpenName(o.wallet, o.knightName, 0);
        const st = await this.svc.create(
          { tier: o.tier, wallet: o.wallet, knightAsset: o.knightAsset, knight, stage: "evaluation" },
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
      await this.afterFulfilled(o);
      return { status: "fulfilled", order: o };
    } catch (e) {
      const msg = e instanceof ServiceError ? `${e.code}: ${e.message}` : (e as Error).message;
      if (sale) await sale.free(o.id);
      o = await this.update(o, { status: "refund_pending", failure: msg });
      return this.refund(o);
    }
  }

  /**
   * Multi order: open one account per unit, each under its fixed id (a retry returns the account that exists, so it
   * never opens a second one). Progress is saved per unit. A failure before any account opened refunds like a single
   * order; a failure after some opened keeps the order `paid` for the reconciler to finish (delivered accounts are
   * never refunded).
   */
  private async openPaidAccounts(o: PaymentOrder): Promise<ConfirmOutcome> {
    const keys = orderUnitKeys(o);
    const units: OrderUnit[] = keys.map((key, i) => ({ ...(o.units?.[i] ?? {}), key }));
    const sale = this.slotSale(o);
    if (sale && units.some((u) => !u.challengeId)) {
      // All N held slots become sales, or none: the whole order is then flagged for a manual refund.
      if (!(await sale.sellAll(keys, o.wallet))) {
        o = await this.update(o, { status: "refund_due", failure: "sold_out_after_payment" });
        await this.releaseDiscount(o, { refund: true });
        return { status: "refund_pending", order: o };
      }
    }
    const unitUsd = o.unitUsd ?? Math.round((o.amountUsd / keys.length) * 100) / 100;
    try {
      for (let i = 0; i < units.length; i++) {
        const u = units[i]!;
        if (u.challengeId) continue;
        const knight = await this.resolveOpenName(o.wallet, o.knightName, i);
        const st = await this.svc.create(
          { tier: o.tier, wallet: o.wallet, knight, stage: "evaluation" },
          { id: orderChallengeId(u.key), paid: { orderId: u.key, ref: o.signature!, amountUsd: unitUsd } },
        );
        u.challengeId = st.id;
        u.knightId = st.knightId;
        if (this.bestEffortKnightMint) {
          u.knightMint = "pending";
          const predicted = this.svc.knightAssetForOrder(u.key);
          if (predicted) u.knightId = predicted;
        }
        o = await this.update(o, { units: units.map((x) => ({ ...x })) });
      }
    } catch (e) {
      const msg = e instanceof ServiceError ? `${e.code}: ${e.message}` : (e as Error).message;
      if (units.some((u) => u.challengeId)) {
        o = await this.update(o, { failure: `partial: ${msg}` });
        return { status: "pending", order: o };
      }
      if (sale) await sale.freeAll(keys);
      o = await this.update(o, { status: "refund_pending", failure: msg });
      return this.refund(o);
    }
    const patch: Partial<PaymentOrder> = { status: "fulfilled", units, challengeId: units[0]!.challengeId, knightId: units[0]!.knightId, failure: undefined };
    if (this.bestEffortKnightMint) patch.knightMint = aggregateMint(units);
    o = await this.update(o, patch);
    await this.afterFulfilled(o);
    return { status: "fulfilled", order: o };
  }

  /** Send the money back to the payer's token account. Idempotent per order. A failed send keeps the order in refund_failed for a retry. */
  private async refund(o: PaymentOrder): Promise<ConfirmOutcome> {
    await this.releaseDiscount(o, { refund: true }); // the money goes back, so the code use and the points do too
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
            await this.releaseDiscount(cur);
            const held = this.slotSale(cur);
            if (held) await held.releaseAll(orderUnitKeys(cur));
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
      if (this.pixelKnight) await this.pixelKnight.releaseExpired();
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
