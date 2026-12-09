import { describe, expect, it } from "vitest";
import { FakeKnights, FakeUsdc } from "@garuda/chain";
import { createTestDb } from "@garuda/db";
import {
  InMemoryOrderStore,
  InMemorySlotStore,
  MAX_ACCOUNTS_PER_WALLET_TIER,
  PaymentRequiredProvider,
  PgOrderStore,
  PgSlotStore,
  PurchaseService,
  ServiceError,
  SquireSale,
  buildApp,
  orderChallengeId,
  unitKey,
  unitKnightName,
  type OrderStore,
  type SaleConfig,
  type SlotStore,
} from "../src/index.js";
import { makeRig } from "./helpers.js";
import { bearer, newWallet, signIn } from "./http-helpers.js";

const W = (i: number) => `Wallet${String(i).padStart(4, "0")}`.padEnd(44, "1");

const err = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof ServiceError) return `${e.status}:${e.code}`;
    throw e;
  }
  return "ok";
};

function shop(o: { cap?: number; displayCap?: number; testWallets?: string[]; knights?: boolean; store?: OrderStore; slots?: SlotStore } = {}) {
  const usdc = new FakeUsdc();
  const knights = o.knights ? new FakeKnights() : undefined;
  const rig = makeRig({ requirePayment: true, payments: new PaymentRequiredProvider(), ...(knights ? { knights, deferKnightMint: true } : {}) });
  const cap = o.cap ?? 100;
  const config: SaleConfig = {
    sale: "squire-launch",
    tier: "squire",
    cap,
    displayCap: o.displayCap ?? cap,
    opensAt: rig.clock.t - 1,
    override: "auto",
    testWallets: new Set(o.testWallets ?? []),
    waitlistTiers: ["knight", "paladin", "ascended"],
  };
  const store = o.store ?? new InMemoryOrderStore();
  const sale = new SquireSale(config, o.slots ?? new InMemorySlotStore(), true, () => rig.clock.t);
  const fulfilled: string[] = [];
  const purchases = new PurchaseService({
    service: rig.svc,
    usdc,
    store,
    now: () => rig.clock.t,
    mainnet: { sale },
    onFulfilled: async (x) => void fulfilled.push(x.id),
    ...(knights ? { bestEffortKnightMint: true } : {}),
  });
  let n = 0;
  const pay = (q: { reference: string; amountBaseUnits: string }, wallet: string, amount?: bigint) =>
    usdc.addPayment({ signature: `sig${++n}`.padEnd(88, "x"), wallet, reference: q.reference, amountBaseUnits: amount ?? BigInt(q.amountBaseUnits), at: rig.clock.t });
  return { ...rig, usdc, knights, store, sale, purchases, pay, fulfilled };
}

describe("multi-account checkout: amount", () => {
  it("prices unit x quantity in base units and returns the quantity", async () => {
    const s = shop();
    const q = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 3 });
    expect(q).toMatchObject({ quantity: 3, unitUsd: 39, amountUsd: 117, amountBaseUnits: "117000000" });
    const one = await s.purchases.quoteChallenge({ wallet: W(2), tier: "squire" });
    expect(one).toMatchObject({ quantity: 1, unitUsd: 39, amountUsd: 39, amountBaseUnits: "39000000" });
    // A single buy keeps the old order shape.
    const o = await s.purchases.get(one.orderId);
    expect(o.quantity).toBeUndefined();
    expect(o.units).toBeUndefined();
  });

  it("rejects quantity outside 1..10 and with a knight asset", async () => {
    const s = shop();
    for (const quantity of [0, 11, 2.5, -1]) expect(await err(s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity }))).toBe("400:bad_quantity");
    expect(await err(s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 2, knightAsset: "A".repeat(44) }))).toBe("400:bad_quantity");
    expect(await err(s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 10 }))).toBe("ok");
  });

  it("paying one unit's price for a 3-account order is rejected and nothing opens", async () => {
    const s = shop();
    const q = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 3 });
    const short = s.pay(q, W(1), 39_000_000n);
    expect(await err(s.purchases.confirm(q.orderId, { signature: short, wallet: W(1) }))).toBe("402:payment_underpaid");
    const almost = s.pay(q, W(1), 116_999_999n);
    expect(await err(s.purchases.confirm(q.orderId, { signature: almost, wallet: W(1) }))).toBe("402:payment_underpaid");
    expect((await s.purchases.get(q.orderId)).status).toBe("pending");
    expect(await s.svc.list({ wallet: W(1) })).toHaveLength(0);
  });

  it("a tampered order total (not unit x quantity) cannot be paid", async () => {
    const s = shop();
    const q = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 3 });
    const o = (await s.store.get(q.orderId))!;
    await s.store.save({ ...o, amountBaseUnits: "39000000" });
    const sig = s.pay({ ...q, amountBaseUnits: "39000000" }, W(1));
    expect(await err(s.purchases.confirm(q.orderId, { signature: sig, wallet: W(1) }))).toBe("402:payment_amount_mismatch");
  });
});

describe("multi-account checkout: supply and wallet caps", () => {
  it("holds one slot per account; /launch left and sold count accounts", async () => {
    const s = shop({ cap: 10 });
    const q = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 4 });
    expect(await s.sale.status()).toMatchObject({ left: 6, sold: 0 });
    const out = await s.purchases.confirm(q.orderId, { signature: s.pay(q, W(1)), wallet: W(1) });
    expect(out.status).toBe("fulfilled");
    expect(await s.sale.status()).toMatchObject({ left: 6, sold: 4, state: "open" });
  });

  it("all or nothing: asking for more than is left fails with `left` and takes no slot", async () => {
    const s = shop({ cap: 5 });
    await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 3 });
    const e = await s.purchases.quoteChallenge({ wallet: W(2), tier: "squire", quantity: 3 }).catch((x: ServiceError) => x);
    expect(e).toBeInstanceOf(ServiceError);
    expect((e as ServiceError).code).toBe("not_enough_left");
    expect((e as ServiceError).detail).toMatchObject({ left: 2 });
    expect(await s.sale.status()).toMatchObject({ left: 2 });
    expect(await err(s.purchases.quoteChallenge({ wallet: W(2), tier: "squire", quantity: 2 }))).toBe("ok");
    expect(await err(s.purchases.quoteChallenge({ wallet: W(3), tier: "squire", quantity: 2 }))).toBe("409:sold_out");
  });

  it("an expired multi quote releases every slot", async () => {
    const s = shop({ cap: 10 });
    await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 7 });
    expect((await s.sale.status()).left).toBe(3);
    s.clock.t += 16 * 60_000;
    expect((await s.purchases.reconcile()).expired).toBe(1);
    expect(await s.sale.status()).toMatchObject({ left: 10, sold: 0 });
  });

  it("caps each wallet at 10 accounts per tier, counting what it already bought and live quotes", async () => {
    const s = shop();
    const a = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 6 });
    await s.purchases.confirm(a.orderId, { signature: s.pay(a, W(1)), wallet: W(1) });
    expect(await s.purchases.accountsHeld(W(1), "squire")).toBe(6);
    const e = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 5 }).catch((x: ServiceError) => x);
    expect((e as ServiceError).code).toBe("wallet_limit");
    expect((e as ServiceError).detail).toMatchObject({ limit: MAX_ACCOUNTS_PER_WALLET_TIER, owned: 6, left: 4 });
    const b = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 4 });
    expect(await s.purchases.accountsHeld(W(1), "squire")).toBe(10); // the live quote counts
    await s.purchases.confirm(b.orderId, { signature: s.pay(b, W(1)), wallet: W(1) });
    expect(await err(s.purchases.quoteChallenge({ wallet: W(1), tier: "squire" }))).toBe("409:wallet_limit");
    expect(await err(s.purchases.quoteChallenge({ wallet: W(2), tier: "squire", quantity: 10 }))).toBe("ok");
  });

  it("an expired or refunded order does not count toward the wallet cap", async () => {
    const s = shop();
    await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 10 });
    s.clock.t += 16 * 60_000;
    await s.purchases.reconcile();
    expect(await s.purchases.accountsHeld(W(1), "squire")).toBe(0);
    expect(await err(s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 10 }))).toBe("ok");
  });

  it("a different quantity replaces the open quote and frees its slots; the same quantity returns it", async () => {
    const s = shop({ cap: 10 });
    const a = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 2 });
    expect((await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 2 })).orderId).toBe(a.orderId);
    const b = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 5 });
    expect(b.orderId).not.toBe(a.orderId);
    expect((await s.purchases.get(a.orderId)).status).toBe("expired");
    expect(await s.sale.status()).toMatchObject({ left: 5 });
  });

  it("a replaced quote still counts toward the wallet cap until its original expiry", async () => {
    const s = shop();
    const a = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 6 });
    await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 2 }); // replaces a
    expect((await s.purchases.get(a.orderId)).status).toBe("expired");
    expect(await s.purchases.accountsHeld(W(1), "squire")).toBe(8);
    expect(await err(s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 5 }))).toBe("409:wallet_limit");
    // A late payment for the replaced quote is still fulfilled: the wallet ends at 8 + ... never above 10.
    expect((await s.purchases.confirm(a.orderId, { signature: s.pay(a, W(1)), wallet: W(1) })).status).toBe("fulfilled");
    const all = (await s.svc.list({ wallet: W(1) })).length;
    expect(all).toBe(6);
    s.clock.t += 16 * 60_000;
    await s.purchases.reconcile();
    expect(await s.purchases.accountsHeld(W(1), "squire")).toBe(6);
  });

  it("a quote with a submitted signature is not replaced", async () => {
    const s = shop();
    const a = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 2 });
    await s.store.save({ ...(await s.store.get(a.orderId))!, submittedSignature: "s".repeat(88) });
    expect(await err(s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 3 }))).toBe("409:order_in_flight");
  });

  it("a test wallet keeps the extra enforced slot past the display cap, still within the wallet cap", async () => {
    const tester = W(500);
    const s = shop({ cap: 11, displayCap: 10, testWallets: [tester] });
    const pub = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 9 });
    await s.purchases.confirm(pub.orderId, { signature: s.pay(pub, W(1)), wallet: W(1) });
    expect(await err(s.purchases.quoteChallenge({ wallet: W(2), tier: "squire", quantity: 2 }))).toBe("409:not_enough_left");
    const t = await s.purchases.quoteChallenge({ wallet: tester, tier: "squire", quantity: 2 });
    expect((await s.purchases.confirm(t.orderId, { signature: s.pay(t, tester), wallet: tester })).status).toBe("fulfilled");
    expect(await s.sale.status()).toMatchObject({ state: "sold_out", cap: 10, left: 0, sold: 10 });
  });

  it("a multi payment that lands after the sale filled is refund_due as a whole, with no account opened", async () => {
    const s = shop({ cap: 4 });
    const q = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 3 });
    s.clock.t += 16 * 60_000;
    await s.purchases.reconcile();
    const other = await s.purchases.quoteChallenge({ wallet: W(2), tier: "squire", quantity: 2 });
    await s.purchases.confirm(other.orderId, { signature: s.pay(other, W(2)), wallet: W(2) });
    const out = await s.purchases.confirm(q.orderId, { signature: s.pay(q, W(1)), wallet: W(1) });
    expect(out.status).toBe("refund_pending");
    expect(out.order.status).toBe("refund_due");
    expect(await s.svc.list({ wallet: W(1) })).toHaveLength(0);
    expect(await s.sale.status()).toMatchObject({ sold: 2, left: 2 });
    expect(s.usdc.refunds.size).toBe(0);
  });
});

describe("multi-account checkout: fulfilment", () => {
  it("opens N challenges with fixed ids, idempotently across confirm and reconcile", async () => {
    const s = shop();
    const q = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 3, knightName: "Sir Gawain" });
    const sig = s.pay(q, W(1));
    const a = await s.purchases.confirm(q.orderId, { signature: sig, wallet: W(1) });
    expect(a.status).toBe("fulfilled");
    expect(a.order.units?.map((u) => u.challengeId)).toEqual([0, 1, 2].map((i) => orderChallengeId(unitKey(q.orderId, i))));
    expect(a.order.challengeId).toBe(orderChallengeId(q.orderId));
    const b = await s.purchases.confirm(q.orderId, { signature: sig, wallet: W(1) });
    expect(b.order.units).toEqual(a.order.units);
    await s.purchases.reconcile();
    const list = await s.svc.list({ wallet: W(1) });
    expect(list).toHaveLength(3);
    expect(list.map((c) => c.knight).sort()).toEqual(["Sir Gawain", "Sir Gawain #2", "Sir Gawain #3"]);
    expect(s.fulfilled).toEqual([q.orderId]);
    expect((await s.sale.status()).sold).toBe(3);
  });

  it("a crash after some accounts opened finishes on the next reconcile without opening duplicates", async () => {
    const s = shop();
    const q = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 4 });
    const create = s.svc.create.bind(s.svc);
    let calls = 0;
    s.svc.create = async (...args) => {
      if (++calls === 3) throw new Error("db down");
      return create(...args);
    };
    const out = await s.purchases.confirm(q.orderId, { signature: s.pay(q, W(1)), wallet: W(1) });
    expect(out.status).toBe("pending");
    expect(out.order.status).toBe("paid");
    expect(out.order.failure).toMatch(/^partial: /);
    expect(await s.svc.list({ wallet: W(1) })).toHaveLength(2);
    expect(s.usdc.refunds.size).toBe(0);
    s.svc.create = create;
    const r = await s.purchases.reconcile();
    expect(r.fulfilled).toBe(1);
    const o = await s.purchases.get(q.orderId);
    expect(o.status).toBe("fulfilled");
    expect(o.failure).toBeUndefined();
    expect(await s.svc.list({ wallet: W(1) })).toHaveLength(4);
    await s.purchases.reconcile();
    expect(await s.svc.list({ wallet: W(1) })).toHaveLength(4);
    expect((await s.sale.status()).sold).toBe(4);
  });

  it("a failure before any account opened frees every slot and flags the order for refund", async () => {
    const s = shop({ cap: 10 });
    const q = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 3 });
    s.svc.create = async () => {
      throw new Error("db down");
    };
    const out = await s.purchases.confirm(q.orderId, { signature: s.pay(q, W(1)), wallet: W(1) });
    expect(out.order.status).toBe("refund_due");
    expect(await s.sale.status()).toMatchObject({ sold: 0, left: 10 });
  });

  it("mints one knight per account; a partial mint failure is retried per unit and never mints twice", async () => {
    const s = shop({ knights: true });
    const q = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 3 });
    s.knights!.failMints = 1; // the first unit's mint fails
    const out = await s.purchases.confirm(q.orderId, { signature: s.pay(q, W(1)), wallet: W(1) });
    expect(out.status).toBe("fulfilled");
    expect(out.order.knightMint).toBe("failed");
    expect(out.order.units!.map((u) => u.knightMint)).toEqual(["failed", "minted", "minted"]);
    expect(out.order.units!.map((u) => u.knightId)).toEqual([0, 1, 2].map((i) => s.knights!.assetAddress(unitKey(q.orderId, i))));
    const before = s.knights!.mintCalls;
    expect(await s.purchases.retryKnightMints()).toMatchObject({ minted: 1, failed: 0 });
    expect(s.knights!.mintCalls).toBe(before + 1);
    const o = await s.purchases.get(q.orderId);
    expect(o.knightMint).toBe("minted");
    expect(o.knightId).toBe(s.knights!.assetAddress(q.orderId));
    for (const u of o.units!) {
      expect(await s.knights!.get(u.knightId!)).toMatchObject({ owner: W(1), frozen: true, tier: "squire" });
      expect((await s.svc.getState(u.challengeId!, { refresh: false })).knightId).toBe(u.knightId);
    }
    // Nothing left to mint: another pass mints nothing.
    const calls = s.knights!.mintCalls;
    await s.purchases.retryKnightMints();
    expect(s.knights!.mintCalls).toBe(calls);
    expect(s.knights!.assets.size).toBe(3);
  });

  it("knight names stay within 24 characters", () => {
    expect(unitKnightName("Sir Abcdefghijklmnopqrstu", 9)).toHaveLength(24);
    expect(unitKnightName("Sir Abcdefghijklmnopqrstu", 9)).toMatch(/ #10$/);
    expect(unitKnightName("Ann", 0)).toBe("Ann");
    expect(unitKnightName(undefined, 3)).toBeUndefined();
  });

  it("Postgres stores: a multi order holds, sells and expires one slot row per account", async () => {
    const t = await createTestDb();
    try {
      const s = shop({ cap: 6, slots: new PgSlotStore(t.db), store: new PgOrderStore(t.db) });
      const a = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", quantity: 4 });
      expect(await err(s.purchases.quoteChallenge({ wallet: W(2), tier: "squire", quantity: 3 }))).toBe("409:not_enough_left");
      const rows = (await t.db.query<{ n: number | string }>("SELECT COUNT(*) AS n FROM sale_slots")).rows[0]!;
      expect(Number(rows.n)).toBe(4);
      expect((await s.purchases.confirm(a.orderId, { signature: s.pay(a, W(1)), wallet: W(1) })).status).toBe("fulfilled");
      expect(await s.sale.status()).toMatchObject({ sold: 4, left: 2 });
      const b = await s.purchases.quoteChallenge({ wallet: W(2), tier: "squire", quantity: 2 });
      expect((await s.purchases.get(b.orderId)).quantity).toBe(2);
      s.clock.t += 16 * 60_000;
      await s.purchases.reconcile();
      expect(await s.sale.status()).toMatchObject({ sold: 4, left: 2 });
    } finally {
      await t.close();
    }
  }, 60_000);
});

describe("multi-account checkout: HTTP", () => {
  async function app() {
    const s = shop({ cap: 20 });
    const { AuthService, InMemoryAuthStore } = await import("../src/index.js");
    const auth = new AuthService({ store: new InMemoryAuthStore(), domain: "garuda" });
    const a = buildApp({ service: s.svc, purchases: s.purchases, auth, rateLimits: false });
    const w = newWallet();
    const tok = await signIn(a, w);
    return { s, a, w, tok };
  }

  it("POST /purchases/challenge takes quantity 1..10 and defaults to 1", async () => {
    const { a, tok } = await app();
    const bad = await a.inject({ method: "POST", url: "/purchases/challenge", headers: bearer(tok), payload: { tier: "squire", quantity: 11 } });
    expect(bad.statusCode).toBe(400);
    const zero = await a.inject({ method: "POST", url: "/purchases/challenge", headers: bearer(tok), payload: { tier: "squire", quantity: 0 } });
    expect(zero.statusCode).toBe(400);
    const one = await a.inject({ method: "POST", url: "/purchases/challenge", headers: bearer(tok), payload: { tier: "squire" } });
    expect(one.json()).toMatchObject({ quantity: 1, amountBaseUnits: "39000000" });
    const three = await a.inject({ method: "POST", url: "/purchases/challenge", headers: bearer(tok), payload: { tier: "squire", quantity: 3 } });
    expect(three.statusCode).toBe(201);
    expect(three.json()).toMatchObject({ quantity: 3, amountUsd: 117, amountBaseUnits: "117000000" });
  });

  it("GET /purchases/allowance reports what the wallet can still buy", async () => {
    const { s, a, w, tok } = await app();
    expect((await a.inject({ method: "GET", url: "/purchases/allowance?tier=squire", headers: bearer(tok) })).json()).toEqual({ tier: "squire", maxPerCheckout: 10, perWallet: 10, held: 0, left: 10 });
    const q = await s.purchases.quoteChallenge({ wallet: w.address, tier: "squire", quantity: 7 });
    await s.purchases.confirm(q.orderId, { signature: s.pay(q, w.address), wallet: w.address });
    expect((await a.inject({ method: "GET", url: "/purchases/allowance?tier=squire", headers: bearer(tok) })).json()).toMatchObject({ held: 7, left: 3 });
    expect((await a.inject({ method: "GET", url: "/purchases/allowance?tier=squire" })).statusCode).toBe(401);
  });
});
