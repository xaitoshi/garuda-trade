import { afterAll, describe, expect, it } from "vitest";
import { createTestDb, stopEmbeddedPostgres } from "@garuda/db";
import {
  AuthService,
  ChallengeService,
  ClaimCodeService,
  InMemoryAuthStore,
  InMemoryClaimStore,
  InMemorySlotStore,
  PgChallengeStore,
  SquireSale,
  TierWaitlist,
  InMemoryWaitlistStore,
  buildAdminStats,
  buildApp,
  dailySince,
  SGT_OFFSET_MS,
  type SaleConfig,
} from "../src/index.js";
import { HOUR, makeRig, passEvaluation, breach } from "./helpers.js";
import { bearer, newWallet, signIn } from "./http-helpers.js";

afterAll(() => stopEmbeddedPostgres());

const ADMIN = "share-stats-admin-token-24ch";
const admin = bearer(ADMIN);
// 2026-11-04 15:59 UTC = 23:59 SGT on 4 Nov; two minutes later it is 5 Nov SGT.
const BEFORE_MIDNIGHT = Date.UTC(2026, 10, 4, 15, 59, 0);

const SALE: SaleConfig = {
  sale: "squire-launch",
  tier: "squire",
  cap: 100,
  displayCap: 100,
  opensAt: 0,
  override: "open",
  testWallets: new Set(),
  waitlistTiers: ["knight", "paladin", "ascended"],
};

const market = async (rig: ReturnType<typeof makeRig>, id: string, symbol: string, size: number, side: "buy" | "sell" = "buy", reduceOnly = false) => {
  const r = await rig.svc.placeOrder(id, { symbol, side, size, type: "market", ...(reduceOnly ? { reduceOnly: true } : {}) });
  if (!r.accepted) throw new Error("setup order rejected: " + r.reason);
  return r;
};

/** Paid squire: a SOL buy, an add, a partial reduce, a close, then a BTC open. Demo: one SOL buy. Funded: one SOL buy. */
async function trade(rig: ReturnType<typeof makeRig>) {
  const paid = await rig.svc.create({ tier: "squire", wallet: "wallet-paid", knight: "P" });
  const demo = await rig.svc.create({ tier: "demo", wallet: "wallet-demo", knight: "D" });
  const funded = await rig.svc.create({ tier: "squire", stage: "funded", wallet: "wallet-funded", knight: "F" });
  await market(rig, paid.id, "SOL", 10); // opens from flat
  await market(rig, paid.id, "SOL", 5); // adds
  await market(rig, paid.id, "SOL", 5, "sell", true); // reduces
  await market(rig, paid.id, "SOL", 10, "sell", true); // closes
  await market(rig, paid.id, "BTC", 0.01); // opens from flat
  await market(rig, demo.id, "SOL", 4); // opens from flat
  await market(rig, funded.id, "SOL", 2); // opens from flat
  return { paid, demo, funded };
}

const fillsOf = async (rig: ReturnType<typeof makeRig>, id: string) => (await rig.svc.store.get(id))!.account.fills;
const notional = (fs: { notional: number }[]) => Math.round(fs.reduce((s, f) => s + f.notional, 0) * 100) / 100;

describe("admin share stats: trades", () => {
  it("splits volume into paid, demo and funded; funded is never part of the challenge total", async () => {
    const rig = makeRig();
    const { paid, demo, funded } = await trade(rig);
    const app = buildApp({ service: rig.svc, adminToken: ADMIN, rateLimits: false, now: () => rig.clock.t });
    const res = await app.inject({ method: "GET", url: "/admin/stats", headers: admin });
    expect(res.statusCode).toBe(200);
    const s = res.json();
    const [pf, df, ff] = [await fillsOf(rig, paid.id), await fillsOf(rig, demo.id), await fillsOf(rig, funded.id)];
    expect(pf).toHaveLength(5);
    expect(s.volume.paid).toMatchObject({ volumeUsd: notional(pf), fills: 5, ordersFilled: 5 });
    expect(s.volume.demo).toMatchObject({ volumeUsd: notional(df), fills: 1, ordersFilled: 1 });
    expect(s.volume.funded).toMatchObject({ volumeUsd: notional(ff), fills: 1, ordersFilled: 1 });
    expect(s.volume.challenge.volumeUsd).toBeCloseTo(notional(pf) + notional(df), 2);
    expect(s.volume.challenge.fills).toBe(6);
    expect(s.volume.challenge.volumeUsd).not.toBeCloseTo(notional(pf) + notional(df) + notional(ff), 2);
    expect(s.volume.paid.volumeUsd).toBeGreaterThan(0);
  });

  it("positions opened counts only fills that start from flat (not adds, reduces or closes)", async () => {
    const rig = makeRig();
    await trade(rig);
    const s = (await buildApp({ service: rig.svc, adminToken: ADMIN, rateLimits: false, now: () => rig.clock.t }).inject({ method: "GET", url: "/admin/stats", headers: admin })).json();
    expect(s.volume.paid.positionsOpened).toBe(2); // SOL open, BTC open
    expect(s.volume.demo.positionsOpened).toBe(1);
    expect(s.volume.funded.positionsOpened).toBe(1);
    expect(s.volume.challenge.positionsOpened).toBe(3);
  });

  it("orders filled ignores resting, cancelled and rejected orders; fills still count what executed", async () => {
    const rig = makeRig();
    const a = await rig.svc.create({ tier: "squire", wallet: "w", knight: "A" });
    await market(rig, a.id, "SOL", 1);
    const rest = await rig.svc.placeOrder(a.id, { symbol: "SOL", side: "buy", size: 1, type: "limit", limitPrice: 1 });
    expect(rest.accepted).toBe(true);
    const bad = await rig.svc.placeOrder(a.id, { symbol: "SOL", side: "buy", size: 1e9, type: "market" });
    expect(bad.accepted).toBe(false);
    const s = (await buildApp({ service: rig.svc, adminToken: ADMIN, rateLimits: false, now: () => rig.clock.t }).inject({ method: "GET", url: "/admin/stats", headers: admin })).json();
    expect(s.volume.paid.ordersFilled).toBe(1);
    expect(s.volume.paid.fills).toBe(1);
  });

  it("top markets are ranked by challenge volume with shares of it, funded excluded", async () => {
    const rig = makeRig();
    const { paid, demo } = await trade(rig);
    const s = (await buildApp({ service: rig.svc, adminToken: ADMIN, rateLimits: false, now: () => rig.clock.t }).inject({ method: "GET", url: "/admin/stats", headers: admin })).json();
    const solPaid = (await fillsOf(rig, paid.id)).filter((f) => f.symbol === "SOL");
    const sol = notional(solPaid) + notional(await fillsOf(rig, demo.id));
    const btc = notional((await fillsOf(rig, paid.id)).filter((f) => f.symbol === "BTC"));
    const ranked = [["SOL", sol], ["BTC", btc]].sort((a, b) => (b[1] as number) - (a[1] as number));
    expect(s.topMarkets.map((m: { symbol: string }) => m.symbol)).toEqual(ranked.map((r) => r[0]));
    expect(s.topMarkets[0].volumeUsd).toBeCloseTo(ranked[0]![1] as number, 2);
    const total = s.topMarkets.reduce((n: number, m: { sharePct: number }) => n + m.sharePct, 0);
    expect(total).toBeGreaterThan(99.8);
    expect(total).toBeLessThan(100.2);
  });

  it("daily is always 30 SGT days with zero days included, cut at SGT midnight, and covers only paid and demo", async () => {
    const rig = makeRig();
    rig.clock.t = BEFORE_MIDNIGHT;
    const a = await rig.svc.create({ tier: "squire", wallet: "w", knight: "A" });
    const f = await rig.svc.create({ tier: "squire", stage: "funded", wallet: "wf", knight: "F" });
    await market(rig, a.id, "SOL", 1); // 4 Nov 23:59 SGT
    rig.clock.t = BEFORE_MIDNIGHT + 2 * 60_000;
    await market(rig, a.id, "SOL", 1, "sell", true); // 5 Nov 00:01 SGT
    await market(rig, f.id, "SOL", 3); // funded: not in the series
    const s = (await buildApp({ service: rig.svc, adminToken: ADMIN, rateLimits: false, now: () => rig.clock.t }).inject({ method: "GET", url: "/admin/stats", headers: admin })).json();
    expect(s.daily).toHaveLength(30);
    expect(s.daily[29].date).toBe("2026-11-05");
    expect(s.daily[28].date).toBe("2026-11-04");
    expect(s.daily[0].date).toBe("2026-10-07");
    const fills = await fillsOf(rig, a.id);
    expect(s.daily[28]).toMatchObject({ fills: 1, volumeUsd: notional([fills[0]!]) });
    expect(s.daily[29]).toMatchObject({ fills: 1, volumeUsd: notional([fills[1]!]) });
    expect(s.daily.slice(0, 28).every((d: { volumeUsd: number; fills: number }) => d.volumeUsd === 0 && d.fills === 0)).toBe(true);
    expect(s.volume.funded.fills).toBe(1);
  });

  it("dailySince is the SGT midnight 29 days before today", () => {
    const now = Date.UTC(2026, 10, 5, 3, 0, 0);
    const since = dailySince(now);
    expect(new Date(since + SGT_OFFSET_MS).toISOString()).toBe("2026-10-07T00:00:00.000Z");
  });

  it("is empty-safe: a fresh server reports zeros, not nulls, for trades", async () => {
    const rig = makeRig();
    const s = (await buildApp({ service: rig.svc, adminToken: ADMIN, rateLimits: false, now: () => rig.clock.t }).inject({ method: "GET", url: "/admin/stats", headers: admin })).json();
    expect(s.volume.challenge).toEqual({ volumeUsd: 0, fills: 0, ordersFilled: 0, positionsOpened: 0 });
    expect(s.topMarkets).toEqual([]);
    expect(s.accounts.total).toBe(0);
    expect(s.wallets).toBeNull();
    expect(s.squires).toEqual({ sold: null, claimed: null });
  });
});

describe("admin share stats: users and accounts", () => {
  it("needs the admin token", async () => {
    const rig = makeRig();
    const app = buildApp({ service: rig.svc, adminToken: ADMIN, rateLimits: false });
    expect((await app.inject({ method: "GET", url: "/admin/stats" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/admin/stats", headers: bearer("nope") })).statusCode).toBe(401);
  });

  it("wallet windows: new and active are rolling 24h / 7d from the sign-in times", async () => {
    const rig = makeRig();
    const auth = new AuthService({ store: new InMemoryAuthStore(), domain: "garuda", now: () => rig.clock.t });
    const app = buildApp({ service: rig.svc, auth, adminToken: ADMIN, rateLimits: false, now: () => rig.clock.t });
    const [old, week, fresh] = [newWallet(), newWallet(), newWallet()];
    const t0 = rig.clock.t;
    await signIn(app, old); // 10 days before the check
    rig.clock.t = t0 + 3 * 24 * HOUR;
    await signIn(app, week); // 7 days before
    rig.clock.t = t0 + 9 * 24 * HOUR;
    await signIn(app, old); // returns 1 day before
    rig.clock.t = t0 + 10 * 24 * HOUR - HOUR;
    await signIn(app, fresh); // 1h before
    rig.clock.t = t0 + 10 * 24 * HOUR;
    const s = (await app.inject({ method: "GET", url: "/admin/stats", headers: admin })).json();
    expect(s.wallets).toEqual({ total: 3, new24h: 1, new7d: 2, active24h: 2, active7d: 3 });
  });

  it("account counts match /admin/overview challenges and split demo, paid and funded", async () => {
    const rig = makeRig();
    await rig.svc.create({ tier: "squire", wallet: "a", knight: "A" });
    await rig.svc.create({ tier: "knight", wallet: "b", knight: "B" });
    await rig.svc.create({ tier: "demo", knight: "D" });
    await rig.svc.create({ tier: "squire", stage: "funded", wallet: "f", knight: "F" });
    const failed = await rig.svc.create({ tier: "squire", wallet: "c", knight: "C" });
    await breach(rig, failed.id);
    const passed = await rig.svc.create({ tier: "squire", wallet: "d", knight: "E" });
    await passEvaluation(rig, passed.id);
    const app = buildApp({ service: rig.svc, adminToken: ADMIN, rateLimits: false, now: () => rig.clock.t });
    const s = (await app.inject({ method: "GET", url: "/admin/stats", headers: admin })).json();
    const ov = (await app.inject({ method: "GET", url: "/admin/overview", headers: admin })).json();
    expect(s.accounts.total).toBe(6);
    expect(s.accounts.demo).toEqual({ total: 1, active: ov.challenges.demoActive });
    expect(s.accounts.paid).toEqual({ total: 4, active: ov.challenges.active, passed: ov.challenges.passed, failed: ov.challenges.failed });
    expect(s.accounts.funded).toEqual({ total: 1, active: ov.challenges.fundedActive });
    expect(s.accounts.paid).toMatchObject({ active: 2, passed: 1, failed: 1 });
  });

  it("squires: sold comes from the sale slots, claimed from free Squire code redemptions only", async () => {
    const rig = makeRig({ requirePayment: true });
    const codes = new ClaimCodeService(new InMemoryClaimStore(), rig.svc, () => rig.clock.t);
    const slots = new InMemorySlotStore();
    const sale = new SquireSale(SALE, slots, true, () => rig.clock.t);
    for (const id of ["o1", "o2", "o3"]) {
      expect(await slots.hold(SALE.sale, SALE.cap, id, rig.clock.t, rig.clock.t + 60_000)).toBe(true);
      expect(await slots.sell(SALE.sale, SALE.cap, id, rig.clock.t)).toBe(true);
    }
    await slots.hold(SALE.sale, SALE.cap, "o4", rig.clock.t, rig.clock.t + 60_000); // held, not sold
    const [c1, c2] = await codes.generate({ actor: "ops", count: 2 });
    await codes.redeem(c1!.code, "So11111111111111111111111111111111111111112");
    await codes.redeem(c2!.code, "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
    await codes.generate({ actor: "ops", count: 3 }); // unused
    const waitlist = new TierWaitlist(new InMemoryWaitlistStore(), SALE.waitlistTiers, () => rig.clock.t);
    const app = buildApp({ service: rig.svc, claimCodes: codes, launch: { sale, waitlist }, adminToken: ADMIN, rateLimits: false, now: () => rig.clock.t });
    const s = (await app.inject({ method: "GET", url: "/admin/stats", headers: admin })).json();
    expect(s.squires).toEqual({ sold: 3, claimed: 2 });
  });

  it("carries no wallet, email, payout or admin-control strings", async () => {
    const rig = makeRig();
    const auth = new AuthService({ store: new InMemoryAuthStore(), domain: "garuda", now: () => rig.clock.t });
    const app = buildApp({ service: rig.svc, auth, adminToken: ADMIN, rateLimits: false, now: () => rig.clock.t });
    const w = newWallet();
    await signIn(app, w);
    await rig.svc.create({ tier: "squire", wallet: w.address, knight: "Z" });
    const body = (await app.inject({ method: "GET", url: "/admin/stats", headers: admin })).body;
    expect(body).not.toContain(w.address);
    expect(body).not.toMatch(/@|payout|wallet"/i);
  });

  it("buildAdminStats is pure and never invents a number: null sources stay null", () => {
    const s = buildAdminStats({ now: BEFORE_MIDNIGHT, rollup: { markets: [], orders: [], daily: [] }, summaries: [], sessions: null, squiresSold: null, squiresClaimed: null });
    expect(s.wallets).toBeNull();
    expect(s.squires).toEqual({ sold: null, claimed: null });
    expect(s.volume.challenge.volumeUsd).toBe(0);
  });
});

describe("admin share stats: Postgres store agrees with the in-memory store", () => {
  it("returns identical totals for the same trades", async () => {
    const t = await createTestDb();
    const pgStore = new PgChallengeStore(t.db);
    const mem = makeRig();
    const pg = makeRig({ store: pgStore });
    for (const r of [mem, pg]) r.clock.t = BEFORE_MIDNIGHT;
    for (const r of [mem, pg]) {
      await trade(r);
      r.clock.t += 2 * 60_000;
      const ids = (await r.svc.store.summaries()).filter((x) => x.tier === "squire" && x.stage === "evaluation").map((x) => x.id);
      await market(r, ids[0]!, "SOL", 1);
    }
    const get = async (r: ReturnType<typeof makeRig>) => {
      const res = await buildApp({ service: r.svc, adminToken: ADMIN, rateLimits: false, now: () => r.clock.t }).inject({ method: "GET", url: "/admin/stats", headers: admin });
      if (res.statusCode !== 200) throw new Error(res.statusCode + " " + res.body);
      return res.json();
    };
    const [a, b] = [await get(mem), await get(pg)];
    expect(b.volume.paid.fills).toBeGreaterThan(5);
    expect(b.volume).toEqual(a.volume);
    expect(b.topMarkets).toEqual(a.topMarkets);
    expect(b.daily).toEqual(a.daily);
    expect(b.accounts).toEqual(a.accounts);
    void ChallengeService;
  });
});
