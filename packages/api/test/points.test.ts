import { describe, expect, it } from "vitest";
import { CHALLENGE_FEES_USD, FakeUsdc } from "@garuda/chain";
import { createTestDb } from "@garuda/db";
import { buildApp } from "../src/app.js";
import { ClaimCodeService, InMemoryClaimStore } from "../src/claim-codes.js";
import { InMemoryOrderStore, PaymentRequiredProvider, PurchaseService } from "../src/index.js";
import { InMemoryPointsStore, PgPointsStore, PointsService, applyPoints, milestonePoints, pointsCap, purchasePoints, type PointsStore } from "../src/points.js";
import { makeRig, passEvaluation } from "./helpers.js";

const W = (i: number) => ("Wallet" + String(i).padStart(4, "0")).padEnd(44, "1");
const SQ = CHALLENGE_FEES_USD.squire;
const KN = CHALLENGE_FEES_USD.knight;
const tick = () => new Promise((r) => setTimeout(r, 0));

function shop(o: { store?: PointsStore } = {}) {
  const usdc = new FakeUsdc();
  const rig = makeRig({ requirePayment: true, payments: new PaymentRequiredProvider() });
  const now = () => rig.clock.t;
  const codes = new ClaimCodeService(new InMemoryClaimStore(), rig.svc, now);
  const points = new PointsService(o.store ?? new InMemoryPointsStore(), now);
  const orders = new InMemoryOrderStore();
  const purchases = new PurchaseService({ service: rig.svc, usdc, store: orders, now, claimCodes: codes, points });
  const app = buildApp({ service: rig.svc, claimCodes: codes, purchases, points, rateLimits: false, now });
  let n = 0;
  const pay = (q: { reference: string; amountBaseUnits: string }, wallet: string) =>
    usdc.addPayment({ signature: ("sig" + ++n).padEnd(88, "x"), wallet, reference: q.reference, amountBaseUnits: BigInt(q.amountBaseUnits), at: rig.clock.t });
  const quote = async (wallet: string, tier: string, extra: { code?: string; quantity?: number; usePoints?: boolean; points?: number } = {}) =>
    app.inject({ method: "POST", url: "/purchases/challenge", payload: { wallet, tier, ...extra } });
  const buy = async (wallet: string, tier: string, extra: { code?: string; quantity?: number; usePoints?: boolean; points?: number } = {}) => {
    const res = await quote(wallet, tier, extra);
    if (res.statusCode !== 201) throw new Error(res.body);
    const q = res.json();
    const out = await purchases.confirm(q.orderId, { signature: pay(q, wallet), wallet });
    return { q, out };
  };
  const bal = async (w: string) => (await points.balance(w)).balance;
  const gift = (w: string, pts: number, key = "gift:" + w + ":" + pts) => points.credit({ wallet: w, reason: "admin", points: pts, ref: "test", key });
  return { ...rig, usdc, codes, points, orders, purchases, app, pay, quote, buy, bal, gift };
}

describe("points: pure pricing", () => {
  it("earn is 10% of what was paid, in whole points", () => {
    expect(purchasePoints(39)).toBe(390);
    expect(purchasePoints(19)).toBe(190);
    expect(purchasePoints(29.25)).toBe(292);
    expect(purchasePoints(0.01)).toBe(0);
    expect(purchasePoints(0)).toBe(0);
  });

  it("the bonus is 25% of list price at pass and 25% at funded: Squire 975 + 975 = 1,950", () => {
    expect(milestonePoints("squire")).toBe(975);
    expect(milestonePoints("squire") * 2).toBe(1950);
    expect(milestonePoints("knight")).toBe(Math.round(KN * 100 * 0.25));
    expect(milestonePoints("demo")).toBe(0);
    expect(milestonePoints("pixel_knight")).toBe(250);
  });

  it("the cap is 50% of the total and never the whole order", () => {
    expect(pointsCap(39)).toBe(1950);
    expect(pointsCap(0.03)).toBe(1);
    expect(pointsCap(0.01)).toBe(0);
    expect(applyPoints({ totalUsd: 39, balance: 99_999 })).toEqual({ pointsUsed: 1950, pointsUsd: 19.5, totalUsd: 19.5 });
    expect(applyPoints({ totalUsd: 39, balance: 390 })).toEqual({ pointsUsed: 390, pointsUsd: 3.9, totalUsd: 35.1 });
    expect(applyPoints({ totalUsd: 39, balance: 5000, requested: 100 }).pointsUsed).toBe(100);
    expect(applyPoints({ totalUsd: 0.01, balance: 5000 }).totalUsd).toBe(0.01);
    for (const t of [0.01, 0.02, 0.99, 1, 19.5, 39, 117]) expect(applyPoints({ totalUsd: t, balance: 1e9 }).totalUsd).toBeGreaterThan(0);
  });
});

describe("points: earning on checkout", () => {
  it("a paid $39 Squire earns 390 points once it is confirmed, not at quote time", async () => {
    const s = shop();
    const res = await s.quote(W(1), "squire");
    expect(await s.bal(W(1))).toBe(0);
    const q = res.json();
    const out = await s.purchases.confirm(q.orderId, { signature: s.pay(q, W(1)), wallet: W(1) });
    expect(out.status).toBe("fulfilled");
    expect(await s.bal(W(1))).toBe(390);
  });

  it("the credit is idempotent per order: confirming again or reconciling adds nothing", async () => {
    const s = shop();
    const { q } = await s.buy(W(1), "squire");
    const sig = (await s.orders.get(q.orderId))!.signature!;
    await s.purchases.confirm(q.orderId, { signature: sig, wallet: W(1) });
    await s.purchases.reconcile();
    expect(await s.points.creditPurchase((await s.orders.get(q.orderId))!)).toBe(false);
    expect(await s.bal(W(1))).toBe(390);
    expect((await s.points.view(W(1))).history.filter((h) => h.reason === "purchase")).toHaveLength(1);
  });

  it("earns on what was actually paid, after the code", async () => {
    const s = shop();
    const code = (await s.codes.generate({ actor: "ops", kind: "usd_off", value: 9 }))[0]!.code;
    await s.buy(W(1), "squire", { code });
    expect(await s.bal(W(1))).toBe(300); // paid $30
  });

  it("a free Squire claim code earns 0 purchase points", async () => {
    const s = shop();
    const code = (await s.codes.generate({ actor: "ops", kind: "free_squire" }))[0]!.code;
    await s.codes.redeem(code, W(1));
    expect(await s.bal(W(1))).toBe(0);
  });
});

describe("points: spending at checkout", () => {
  it("Use points takes points off, capped at 50%, and the server ignores more than the balance", async () => {
    const s = shop();
    await s.gift(W(1), 10_000);
    const res = await s.quote(W(1), "squire", { usePoints: true, points: 99_999 });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ pointsUsed: 1950, pointsUsd: 19.5, amountUsd: 19.5 });
    expect(res.json().amountBaseUnits).toBe(String(19.5 * 1_000_000));
    expect(await s.bal(W(1))).toBe(10_000 - 1950);
  });

  it("uses only what the wallet has", async () => {
    const s = shop();
    await s.gift(W(1), 390);
    expect((await s.quote(W(1), "squire", { usePoints: true })).json()).toMatchObject({ pointsUsed: 390, amountUsd: 35.1 });
  });

  it("no balance, no points: the quote is a plain one", async () => {
    const s = shop();
    const q = (await s.quote(W(1), "squire", { usePoints: true })).json();
    expect(q.pointsUsed).toBeUndefined();
    expect(q.amountUsd).toBe(SQ);
  });

  it("stacks with a code: the code first, then points capped at 50% of what is left", async () => {
    const s = shop();
    await s.gift(W(1), 10_000);
    const code = (await s.codes.generate({ actor: "ops", kind: "usd_off", value: 9 }))[0]!.code;
    const q = (await s.quote(W(1), "squire", { code, usePoints: true })).json();
    expect(q).toMatchObject({ discountCode: code, discountUsd: 9, pointsUsed: 1500, pointsUsd: 15, amountUsd: 15 });
    const out = await s.purchases.confirm(q.orderId, { signature: s.pay(q, W(1)), wallet: W(1) });
    expect(out.status).toBe("fulfilled");
    // spent 1,500, earned 10% of $15
    expect(await s.bal(W(1))).toBe(10_000 - 1500 + 150);
    const pct = (await s.codes.generate({ actor: "ops", kind: "pct_off", value: 99 }))[0]!.code;
    const p = (await s.quote(W(2), "squire", { code: pct, usePoints: true })).json();
    expect(p.amountUsd).toBe(0.39); // W(2) has no points
    await s.gift(W(2), 10_000);
    const p2 = (await s.quote(W(2), "squire", { code: pct, usePoints: true })).json();
    expect(p2.amountUsd).toBeGreaterThan(0);
    expect(p2).toMatchObject({ pointsUsed: 19, amountUsd: 0.2 });
  });

  it("never reaches $0, on any tier and quantity", async () => {
    const s = shop();
    await s.gift(W(1), 10_000_000);
    for (const tier of ["pixel_knight", "squire", "knight", "paladin", "ascended"]) {
      for (const quantity of [1, 2]) {
        const q = (await s.quote(W(1), tier, { usePoints: true, quantity })).json();
        expect(q.amountUsd, tier).toBeGreaterThan(0);
        expect(q.amountUsd * 2, tier).toBeGreaterThanOrEqual(CHALLENGE_FEES_USD[tier as "squire"] * quantity - 0.01);
      }
    }
  });

  it("a hold is released when the quote expires and consumed when it is paid", async () => {
    const s = shop();
    await s.gift(W(1), 1000);
    const q = (await s.quote(W(1), "squire", { usePoints: true })).json();
    expect(await s.points.balance(W(1))).toMatchObject({ balance: 0, held: 1000 });
    s.clock.t = q.expiresAt + 1;
    await s.purchases.reconcile();
    expect(await s.points.balance(W(1))).toMatchObject({ balance: 1000, held: 0 });
    const q2 = (await s.quote(W(1), "squire", { usePoints: true })).json();
    await s.purchases.confirm(q2.orderId, { signature: s.pay(q2, W(1)), wallet: W(1) });
    expect(await s.points.balance(W(1))).toMatchObject({ balance: 0 + purchasePoints(SQ - 10), held: 0 });
  });

  it("a newer points quote replaces the older one, so the same points are never held twice", async () => {
    const s = shop();
    await s.gift(W(1), 1000);
    const a = (await s.quote(W(1), "squire", { usePoints: true })).json();
    const b = (await s.quote(W(1), "knight", { usePoints: true })).json();
    expect(b.pointsUsed).toBe(1000);
    expect((await s.orders.get(a.orderId))!.status).toBe("expired");
    expect(await s.points.balance(W(1))).toMatchObject({ balance: 0, held: 1000 });
  });

  it("a refund gives the points back", async () => {
    const s = shop();
    await s.gift(W(1), 1000);
    const q = (await s.quote(W(1), "squire", { usePoints: true })).json();
    await s.points.consume(q.orderId, W(1), 1000);
    await s.points.release(q.orderId, W(1), { refund: true });
    expect(await s.bal(W(1))).toBe(1000);
    await s.points.release(q.orderId, W(1), { refund: true });
    expect(await s.bal(W(1))).toBe(1000);
  });

  it("a tampered stored points amount cannot be paid", async () => {
    const s = shop();
    await s.gift(W(1), 1000);
    const q = (await s.quote(W(1), "squire", { usePoints: true })).json();
    const o = (await s.orders.get(q.orderId))!;
    await s.orders.save({ ...o, pointsUsed: 1950 });
    const res = await s.app.inject({ method: "POST", url: "/purchases/" + q.orderId + "/confirm", payload: { signature: s.pay(q, W(1)) } });
    expect(res.json().error).toBe("payment_amount_mismatch");
  });

  it("GET /points returns the balance and history", async () => {
    const s = shop();
    await s.buy(W(1), "squire");
    const res = await s.app.inject({ method: "GET", url: "/points?wallet=" + W(1) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ balance: 390, held: 0, lifetimeEarned: 390, pointUsd: 0.01, capPct: 50 });
    expect(res.json().history[0]).toMatchObject({ kind: "earn", reason: "purchase", points: 390 });
  });
});

describe("points: pass and funded bonus", () => {
  function rig() {
    const points = new PointsService(new InMemoryPointsStore());
    const r = makeRig({ onMilestone: (m) => points.creditMilestone(m).then(() => undefined) });
    return { ...r, points };
  }

  it("pass earns 25% of list (975 for Squire), funded the other 25% (1,950 total), each once", async () => {
    const r = rig();
    const ch = await r.svc.create({ tier: "squire", wallet: W(1), knight: "K" });
    await passEvaluation(r, ch.id);
    await tick();
    expect((await r.points.balance(W(1))).balance).toBe(975);
    await r.svc.claimFunded(ch.id, { actorWallet: W(1) });
    await r.svc.setReviewSettings({ minReviewHours: 0 });
    await r.svc.reviewClaim(ch.id, { decision: "approve", actor: "ops" });
    await tick();
    expect((await r.points.balance(W(1))).balance).toBe(1950);
    // a second claim, and the reconcile scan, add nothing
    await r.svc.claimFunded(ch.id, { actorWallet: W(1) });
    expect(await r.points.reconcileMilestones(await r.svc.milestones())).toBe(0);
    expect((await r.points.balance(W(1))).balance).toBe(1950);
  });

  it("reconcile credits a bonus the hook missed", async () => {
    const r = makeRig();
    const points = new PointsService(new InMemoryPointsStore());
    const ch = await r.svc.create({ tier: "squire", wallet: W(2), knight: "K" });
    await passEvaluation(r, ch.id);
    expect(await points.reconcileMilestones(await r.svc.milestones())).toBe(1);
    expect((await points.balance(W(2))).balance).toBe(975);
  });

  it("a free-claimed Squire earns 0 on purchase but does earn the pass and funded bonus", async () => {
    const r = rig();
    const codes = new ClaimCodeService(new InMemoryClaimStore(), r.svc, () => r.clock.t);
    const code = (await codes.generate({ actor: "ops", kind: "free_squire" }))[0]!.code;
    const { state } = await codes.redeem(code, W(3));
    expect((await r.points.balance(W(3))).balance).toBe(0);
    await passEvaluation(r, state.id);
    await r.svc.claimFunded(state.id, { actorWallet: W(3) });
    await r.svc.setReviewSettings({ minReviewHours: 0 });
    await r.svc.reviewClaim(state.id, { decision: "approve", actor: "ops" });
    await tick();
    expect((await r.points.balance(W(3))).balance).toBe(1950);
  });

  it("a throwing listener never breaks the risk path", async () => {
    const r = makeRig({ onMilestone: () => { throw new Error("boom"); } });
    const ch = await r.svc.create({ tier: "squire", wallet: W(4), knight: "K" });
    const st = await passEvaluation(r, ch.id);
    expect(st.status).toBe("passed");
  });
});

describe("points: Postgres store", () => {
  it("idempotent credit and hold/release through the unique idem_key", async () => {
    const t = await createTestDb();
    try {
      const s = shop({ store: new PgPointsStore(t.db) });
      await s.buy(W(1), "squire");
      expect(await s.bal(W(1))).toBe(390);
      expect(await s.gift(W(1), 610, "same")).toBe(true);
      expect(await s.gift(W(1), 610, "same")).toBe(false);
      const q = (await s.quote(W(1), "squire", { usePoints: true })).json();
      expect(q.pointsUsed).toBe(1000);
      s.clock.t = q.expiresAt + 1;
      await s.purchases.reconcile();
      expect(await s.points.balance(W(1))).toMatchObject({ balance: 1000, held: 0 });
    } finally {
      await t.close();
    }
  });
});
