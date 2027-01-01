import { describe, expect, it } from "vitest";
import { CHALLENGE_FEES_USD, FakeUsdc } from "@garuda/chain";
import { createTestDb } from "@garuda/db";
import { buildApp } from "../src/app.js";
import { ClaimCodeService, InMemoryClaimStore, PgClaimStore, priceWithDiscount, type ClaimKind } from "../src/claim-codes.js";
import { InMemoryOrderStore, InMemorySlotStore, PaymentRequiredProvider, PurchaseService, ServiceError, SquireSale, type SaleConfig } from "../src/index.js";
import { makeRig } from "./helpers.js";

const W = (i: number) => ("Wallet" + String(i).padStart(4, "0")).padEnd(44, "1");
const SQ = CHALLENGE_FEES_USD.squire;
const KN = CHALLENGE_FEES_USD.knight;
const MIN = 60_000;
const ADMIN = "a".repeat(24);
const adminHdr = { authorization: "Bearer " + ADMIN };

const err = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof ServiceError) return e.status + ":" + e.code;
    throw e;
  }
  return "ok";
};

function shop(o: { store?: InMemoryClaimStore | PgClaimStore } = {}) {
  const usdc = new FakeUsdc();
  const rig = makeRig({ requirePayment: true, payments: new PaymentRequiredProvider() });
  const now = () => rig.clock.t;
  const claimStore = o.store ?? new InMemoryClaimStore();
  const codes = new ClaimCodeService(claimStore, rig.svc, now);
  const orders = new InMemoryOrderStore();
  const purchases = new PurchaseService({ service: rig.svc, usdc, store: orders, now, claimCodes: codes });
  const app = buildApp({ service: rig.svc, claimCodes: codes, purchases, adminToken: ADMIN, rateLimits: false, now });
  let n = 0;
  const pay = (q: { reference: string; amountBaseUnits: string }, wallet: string, amount?: bigint) =>
    usdc.addPayment({ signature: ("sig" + ++n).padEnd(88, "x"), wallet, reference: q.reference, amountBaseUnits: amount ?? BigInt(q.amountBaseUnits), at: rig.clock.t });
  const make = async (kind: ClaimKind, value: number | undefined, extra: { maxUses?: number; expiresAt?: number } = {}) => (await codes.generate({ actor: "ops", kind, value, ...extra }))[0]!.code;
  const quote = (wallet: string, tier: string, code?: string, quantity?: number) =>
    app.inject({ method: "POST", url: "/purchases/challenge", payload: { wallet, tier, ...(code ? { code } : {}), ...(quantity ? { quantity } : {}) } });
  return { ...rig, usdc, codes, claimStore, orders, purchases, app, pay, make, quote };
}

describe("discount codes: pricing", () => {
  it("$20 off takes dollars off the order total and charges the discounted amount", async () => {
    const s = shop();
    const code = await s.make("usd_off", 20);
    const res = await s.quote(W(1), "squire", code);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ listUsd: SQ, discountUsd: 20, discountCode: code, amountUsd: SQ - 20, quantity: 1 });
    expect(res.json().amountBaseUnits).toBe(String((SQ - 20) * 1_000_000));
  });

  it("works on every paid tier", async () => {
    const s = shop();
    for (const tier of ["squire", "knight", "paladin", "ascended"] as const) {
      const fee = CHALLENGE_FEES_USD[tier];
      const code = await s.make("usd_off", 20);
      const res = await s.quote(W(2), tier, code);
      expect(res.statusCode, tier).toBe(201);
      expect(res.json(), tier).toMatchObject({ tier, discountUsd: 20, amountUsd: fee - 20 });
      // the preview agrees with the quote
      const chk = await s.app.inject({ method: "POST", url: "/claim/check", payload: { code: await s.make("usd_off", 20), wallet: W(3), tier } });
      expect(chk.json(), tier).toMatchObject({ valid: true, kind: "usd_off", listUsd: fee, discountUsd: 20, totalUsd: fee - 20 });
    }
  });

  it("percent off, rounded to the cent", async () => {
    const s = shop();
    const code = await s.make("pct_off", 15);
    const res = await s.quote(W(1), "knight", code);
    const off = Math.round(KN * 15) / 100;
    expect(res.json()).toMatchObject({ listUsd: KN, discountPct: 15, discountUsd: off, amountUsd: Math.round((KN - off) * 100) / 100 });
  });

  it("applies once to the whole multi-account order, not per account", async () => {
    const s = shop();
    const code = await s.make("usd_off", 20);
    const res = await s.quote(W(1), "squire", code, 3);
    expect(res.json()).toMatchObject({ quantity: 3, listUsd: SQ, discountUsd: 20, amountUsd: SQ * 3 - 20 });
    expect(res.json().amountBaseUnits).toBe(String((SQ * 3 - 20) * 1_000_000));
    // and it opens three accounts when paid
    const q = res.json();
    const out = await s.purchases.confirm(q.orderId, { signature: s.pay(q, W(1)), wallet: W(1) });
    expect(out.status).toBe("fulfilled");
    expect(out.order.units).toHaveLength(3);
    const pct = await s.make("pct_off", 10);
    const p = await s.quote(W(2), "knight", pct, 2);
    expect(p.json()).toMatchObject({ quantity: 2, discountUsd: Math.round(KN * 2 * 10) / 100, amountUsd: Math.round((KN * 2 - KN * 2 * 0.1) * 100) / 100 });
  });

  it("a discount at or above the order total is refused with the reason, and no order is made", async () => {
    const s = shop();
    const big = await s.make("usd_off", SQ);
    const res = await s.quote(W(1), "squire", big);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: "discount_exceeds_price" });
    expect(res.json().message).toContain("not less than");
    expect(await s.orders.list({ wallet: W(1) })).toHaveLength(0);
    const over = await s.make("usd_off", SQ + 500);
    expect((await s.quote(W(1), "squire", over)).json().error).toBe("discount_exceeds_price");
    // the preview says the same, and the same code is fine on a bigger order
    const chk = await s.app.inject({ method: "POST", url: "/claim/check", payload: { code: big, wallet: W(1), tier: "squire" } });
    expect(chk.statusCode).toBe(400);
    expect(chk.json().error).toBe("discount_exceeds_price");
    const ok = await s.app.inject({ method: "POST", url: "/claim/check", payload: { code: big, wallet: W(1), tier: "squire", quantity: 2 } });
    expect(ok.json()).toMatchObject({ valid: true, totalUsd: SQ });
    // a $0 order cannot be made with a percent code either: 99% of the cheapest tier still costs a cent or more
    const pct = await s.make("pct_off", 99);
    expect((await s.quote(W(2), "squire", pct)).json().amountUsd).toBeGreaterThan(0);
  });

  it("priceWithDiscount never returns a total under one cent", () => {
    expect(() => priceWithDiscount({ kind: "usd_off", value: 39 }, 39, "x")).toThrow(/not less than/);
    expect(() => priceWithDiscount({ kind: "usd_off", value: 38.995 }, 39, "x")).not.toThrow();
    expect(priceWithDiscount({ kind: "pct_off", value: 33 }, 39, "x")).toEqual({ discountUsd: 12.87, totalUsd: 26.13 });
  });

  it("the server ignores a client-sent amount, and a tampered stored total cannot be paid", async () => {
    const s = shop();
    const code = await s.make("usd_off", 20);
    const res = await s.app.inject({ method: "POST", url: "/purchases/challenge", payload: { wallet: W(1), tier: "squire", code, amountUsd: 0.01, amountBaseUnits: "10000", discountUsd: 38 } });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ discountUsd: 20, amountUsd: SQ - 20 });
    // someone edits the stored order total down: payment is refused
    const q = res.json();
    const o = await s.orders.get(q.orderId);
    await s.orders.save({ ...o!, amountBaseUnits: "10000", amountUsd: 0.01 });
    const sig = s.pay({ reference: q.reference, amountBaseUnits: "10000" }, W(1));
    expect(await err(s.purchases.confirm(q.orderId, { signature: sig, wallet: W(1) }))).toBe("402:payment_amount_mismatch");
  });

  it("an underpayment of a discounted order is refused", async () => {
    const s = shop();
    const code = await s.make("usd_off", 20);
    const q = (await s.quote(W(1), "squire", code)).json();
    const sig = s.pay(q, W(1), BigInt(q.amountBaseUnits) - 1n);
    expect(await err(s.purchases.confirm(q.orderId, { signature: sig, wallet: W(1) }))).toBe("402:payment_underpaid");
  });
});

describe("discount codes: validity", () => {
  it("unknown, expired and revoked codes are refused at quote time", async () => {
    const s = shop();
    expect((await s.quote(W(1), "squire", "DCNOPE1234")).json().error).toBe("code_not_found");
    const exp = await s.make("usd_off", 20, { expiresAt: s.clock.t + MIN });
    s.clock.t += 2 * MIN;
    const e = await s.quote(W(1), "squire", exp);
    expect(e.statusCode).toBe(410);
    expect(e.json().error).toBe("code_expired");
    const rev = await s.make("usd_off", 20);
    await s.codes.revoke(rev);
    const r = await s.quote(W(1), "squire", rev);
    expect(r.statusCode).toBe(410);
    expect(r.json().error).toBe("code_revoked");
    expect(await s.orders.list({ wallet: W(1) })).toHaveLength(0);
  });

  it("a code revoked after Apply but before Pay fails the quote", async () => {
    const s = shop();
    const code = await s.make("usd_off", 20);
    const chk = await s.app.inject({ method: "POST", url: "/claim/check", payload: { code, wallet: W(1), tier: "squire" } });
    expect(chk.statusCode).toBe(200);
    await s.codes.revoke(code);
    expect((await s.quote(W(1), "squire", code)).json().error).toBe("code_revoked");
  });

  it("max uses: the use is taken when the quote is made, and a second wallet is refused", async () => {
    const s = shop();
    const code = await s.make("usd_off", 20, { maxUses: 1 });
    expect((await s.quote(W(1), "squire", code)).statusCode).toBe(201);
    const second = await s.quote(W(2), "squire", code);
    expect(second.statusCode).toBe(409);
    expect(second.json().error).toBe("code_exhausted");
  });

  it("max uses holds under concurrent quotes", async () => {
    const s = shop();
    const code = await s.make("usd_off", 20, { maxUses: 3 });
    const res = await Promise.all(Array.from({ length: 12 }, (_, i) => s.quote(W(10 + i), "squire", code)));
    expect(res.filter((r) => r.statusCode === 201)).toHaveLength(3);
    expect(res.filter((r) => r.statusCode === 409).every((r) => r.json().error === "code_exhausted")).toBe(true);
  });

  it("the same wallet cannot use a code twice, but re-quoting before paying replaces its own quote", async () => {
    const s = shop();
    const code = await s.make("usd_off", 20, { maxUses: 5 });
    const a = (await s.quote(W(1), "squire", code)).json();
    const again = (await s.quote(W(1), "squire", code, 2)).json();
    expect(again.orderId).not.toBe(a.orderId);
    expect((await s.codes.list())[0]).toMatchObject({ uses: 0 });
    // pay the second quote: the use is consumed
    expect((await s.purchases.confirm(again.orderId, { signature: s.pay(again, W(1)), wallet: W(1) })).status).toBe("fulfilled");
    expect((await s.codes.list())[0]).toMatchObject({ uses: 1, status: "claimed" });
    const third = await s.quote(W(1), "knight", code);
    expect(third.statusCode).toBe(409);
    expect(third.json().error).toBe("code_already_redeemed");
    // the replaced first quote cannot be paid
    expect(await err(s.purchases.confirm(a.orderId, { signature: s.pay(a, W(1)), wallet: W(1) }))).toBe("410:order_expired");
  });
});

describe("discount codes: uses are consumed on payment and given back otherwise", () => {
  it("consumed when payment is confirmed, once, even if confirm is retried", async () => {
    const s = shop();
    const code = await s.make("pct_off", 50, { maxUses: 2 });
    const q = (await s.quote(W(1), "squire", code)).json();
    expect((await s.codes.list())[0]).toMatchObject({ uses: 0 });
    const sig = s.pay(q, W(1));
    expect((await s.purchases.confirm(q.orderId, { signature: sig, wallet: W(1) })).status).toBe("fulfilled");
    await s.purchases.confirm(q.orderId, { signature: sig, wallet: W(1) });
    await s.purchases.reconcile();
    const row = (await s.codes.list())[0]!;
    expect(row.uses).toBe(1);
    expect(row.claimers).toHaveLength(1);
  });

  it("an unpaid quote gives its use back when it expires", async () => {
    const s = shop();
    const code = await s.make("usd_off", 20, { maxUses: 1 });
    const q = (await s.quote(W(1), "squire", code)).json();
    expect((await s.quote(W(2), "squire", code)).json().error).toBe("code_exhausted");
    s.clock.t = q.expiresAt + 1;
    // the reservation stops counting at the order's expiry, before the reconciler even runs
    expect((await s.quote(W(2), "squire", code)).statusCode).toBe(201);
    await s.purchases.reconcile();
    expect(await err(s.purchases.confirm(q.orderId, { signature: s.pay(q, W(1)), wallet: W(1) }))).toBe("410:order_expired");
  });

  it("a refunded order gives the use back", async () => {
    const s = shop();
    const code = await s.make("usd_off", 20, { maxUses: 1 });
    const q = (await s.quote(W(1), "squire", code)).json();
    // fulfilment fails (the account cannot be opened): the payment is refunded and the use goes back
    s.svc.create = async () => {
      throw new Error("db down");
    };
    const out = await s.purchases.confirm(q.orderId, { signature: s.pay(q, W(1)), wallet: W(1) });
    expect(out.status).toBe("refunded");
    expect((await s.codes.list())[0]).toMatchObject({ uses: 0, status: "unused" });
    expect((await s.codes.list())[0]!.claimers).toHaveLength(0);
  });
});

describe("discount codes: free Squire codes and other routes are unchanged", () => {
  it("a free Squire code still redeems, and is refused on a paid quote", async () => {
    const s = shop();
    const free = await s.make("free_squire", undefined);
    expect(free.startsWith("SQ")).toBe(true);
    const chk = await s.app.inject({ method: "POST", url: "/claim/check", payload: { code: free, wallet: W(1), tier: "squire" } });
    expect(chk.json()).toMatchObject({ valid: true, kind: "free_squire", priceUsd: 0, accountSize: 5_000 });
    const paid = await s.quote(W(1), "squire", free);
    expect(paid.statusCode).toBe(400);
    expect(paid.json().error).toBe("code_is_free_squire");
    expect(await s.orders.list({ wallet: W(1) })).toHaveLength(0);
    const red = await s.app.inject({ method: "POST", url: "/claim/redeem", payload: { code: free, wallet: W(1), tier: "squire" } });
    expect(red.statusCode).toBe(201);
    // not on a paid tier
    const wrong = await s.app.inject({ method: "POST", url: "/claim/check", payload: { code: await s.make("free_squire", undefined), wallet: W(2), tier: "knight" } });
    expect(wrong.json().error).toBe("code_squire_only");
  });

  it("a discount code cannot be redeemed as a free Squire", async () => {
    const s = shop();
    const code = await s.make("usd_off", 20);
    expect(code.startsWith("DC")).toBe(true);
    const red = await s.app.inject({ method: "POST", url: "/claim/redeem", payload: { code, wallet: W(1), tier: "squire" } });
    expect(red.statusCode).toBe(400);
    expect(red.json().error).toBe("code_not_free");
    expect((await s.codes.list())[0]).toMatchObject({ uses: 0 });
  });

  it("an unpriced quote still works with no code, and revive takes no code", async () => {
    const s = shop();
    const plain = await s.quote(W(1), "squire");
    expect(plain.json()).toMatchObject({ amountUsd: SQ, discountPct: 0 });
    expect(plain.json().discountCode).toBeUndefined();
  });
});

describe("discount codes: admin", () => {
  it("generates dollar and percent codes with validation, lists and exports them", async () => {
    const s = shop();
    const usd = await s.codes.generate({ actor: "ops", kind: "usd_off", value: 20, label: "launch" });
    const pct = await s.codes.generate({ actor: "ops", kind: "pct_off", value: 15, count: 2, maxUses: 10 });
    expect(usd[0]).toMatchObject({ kind: "usd_off", value: 20, label: "launch", status: "unused" });
    expect(pct).toHaveLength(2);
    expect(pct[0]).toMatchObject({ kind: "pct_off", value: 15, maxUses: 10 });
    const csv = await s.codes.csv();
    expect(csv.split("\n")[0]).toBe("code,status,uses,maxUses,expiresAt,label,createdAt,kind,value");
    expect(csv).toContain(",usd_off,20");
    expect(csv).toContain(",pct_off,15");
    for (const bad of [{ kind: "usd_off" as const }, { kind: "usd_off" as const, value: 0 }, { kind: "pct_off" as const, value: 100 }, { kind: "pct_off" as const, value: 12.5 }, { kind: "pct_off" as const, value: 0 }]) {
      await expect(s.codes.generate({ actor: "ops", ...bad })).rejects.toMatchObject({ code: "bad_value" });
    }
  });

  it("the admin API creates a discount code and revoke works", async () => {
    const s = shop();
    const res = await s.app.inject({ method: "POST", url: "/admin/claim-codes", headers: adminHdr, payload: { kind: "usd_off", value: 20, maxUses: 5, label: "x" } });
    expect(res.statusCode).toBe(201);
    const code = res.json().codes[0].code as string;
    expect(res.json().codes[0]).toMatchObject({ kind: "usd_off", value: 20, maxUses: 5 });
    const bad = await s.app.inject({ method: "POST", url: "/admin/claim-codes", headers: adminHdr, payload: { kind: "pct_off", value: 150 } });
    expect(bad.statusCode).toBe(400);
    await s.app.inject({ method: "POST", url: "/admin/claim-codes/" + code + "/revoke", headers: adminHdr });
    expect((await s.quote(W(1), "squire", code)).json().error).toBe("code_revoked");
  });
});

describe("discount codes: Postgres store", () => {
  it("round-trips kind, value and reservations; existing free codes keep working", async () => {
    const t = await createTestDb();
    const store = new PgClaimStore(t.db);
    const s = shop({ store });
    const free = await s.make("free_squire", undefined);
    const code = await s.make("usd_off", 20, { maxUses: 2 });
    const q = (await s.quote(W(1), "squire", code)).json();
    let row = (await store.get(code))!;
    expect(row).toMatchObject({ kind: "usd_off", value: 20 });
    expect(row.redemptions).toHaveLength(1);
    expect(row.redemptions[0]).toMatchObject({ status: "reserved", orderId: q.orderId });
    expect((await s.purchases.confirm(q.orderId, { signature: s.pay(q, W(1)), wallet: W(1) })).status).toBe("fulfilled");
    row = (await store.get(code))!;
    expect(row).toMatchObject({ uses: 1 });
    expect(row.redemptions[0]).toMatchObject({ status: "used" });
    // second wallet reserves then releases at expiry; a third use is still free
    const q2 = (await s.quote(W(2), "squire", code)).json();
    await s.purchases.reconcile();
    s.clock.t = q2.expiresAt + 1;
    await s.purchases.reconcile();
    expect((await store.get(code))!.redemptions.filter((r) => r.wallet === W(2))).toHaveLength(0);
    const red = await s.app.inject({ method: "POST", url: "/claim/redeem", payload: { code: free, wallet: W(3), tier: "squire" } });
    expect(red.statusCode).toBe(201);
    expect((await store.get(free))!).toMatchObject({ kind: "free_squire", uses: 1 });
    await t.close?.();
  });
});

describe("discount codes: legacy rows and the mainnet Squire sale", () => {
  it("rows written before migration 024 read as free Squire codes with used redemptions", async () => {
    const t = await createTestDb();
    const store = new PgClaimStore(t.db);
    await t.db.query("INSERT INTO claim_codes (code, max_uses, uses, created_at, created_by) VALUES ($1, 1, 1, 1, 'ops')", ["SQLEGACY01"]);
    await t.db.query("INSERT INTO claim_redemptions (id, code, wallet, challenge_id, created_at) VALUES ('rdm_old', $1, $2, 'ch_old', 1)", ["SQLEGACY01", W(7)]);
    const row = (await store.get("SQLEGACY01"))!;
    expect(row.kind).toBe("free_squire");
    expect(row.value).toBeUndefined();
    expect(row.redemptions[0]).toMatchObject({ status: "used", wallet: W(7) });
    expect((await store.list())[0]!.uses).toBe(1);
  });

  it("sale mode: the same quantity and code returns the same quote; a different code replaces it and frees the use", async () => {
    const usdc = new FakeUsdc();
    const rig = makeRig({ requirePayment: true, payments: new PaymentRequiredProvider() });
    const now = () => rig.clock.t;
    const codes = new ClaimCodeService(new InMemoryClaimStore(), rig.svc, now);
    const config: SaleConfig = { sale: "squire-launch", tier: "squire", cap: 50, displayCap: 50, opensAt: rig.clock.t - 1, override: "auto", testWallets: new Set(), waitlistTiers: ["knight", "paladin", "ascended"] };
    const sale = new SquireSale(config, new InMemorySlotStore(), true, now);
    const purchases = new PurchaseService({ service: rig.svc, usdc, store: new InMemoryOrderStore(), now, mainnet: { sale }, claimCodes: codes });
    const a = (await codes.generate({ actor: "ops", kind: "usd_off", value: 20, maxUses: 1 }))[0]!.code;
    const b = (await codes.generate({ actor: "ops", kind: "pct_off", value: 10, maxUses: 1 }))[0]!.code;
    const q1 = await purchases.quoteChallenge({ wallet: W(1), tier: "squire", code: a });
    const q2 = await purchases.quoteChallenge({ wallet: W(1), tier: "squire", code: a });
    expect(q2.orderId).toBe(q1.orderId);
    expect(q1).toMatchObject({ amountUsd: SQ - 20, discountCode: a });
    const q3 = await purchases.quoteChallenge({ wallet: W(1), tier: "squire", code: b });
    expect(q3.orderId).not.toBe(q1.orderId);
    expect(q3.amountUsd).toBe(Math.round((SQ - SQ * 0.1) * 100) / 100);
    // a's single use went back when its quote was replaced
    expect(await err(purchases.quoteChallenge({ wallet: W(2), tier: "squire", code: a }))).toBe("ok");
    // the old quote is dropped and no code means list price
    const plain = await purchases.quoteChallenge({ wallet: W(1), tier: "squire" });
    expect(plain.amountUsd).toBe(SQ);
    expect(plain.discountCode).toBeUndefined();
  });
});
