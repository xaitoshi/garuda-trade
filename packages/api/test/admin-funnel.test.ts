import { describe, expect, it } from "vitest";
import { FakeUsdc } from "@garuda/chain";
import {
  AuthService,
  ClaimCodeService,
  InMemoryAuthStore,
  InMemoryClaimStore,
  InMemoryOrderStore,
  InMemoryTrafficStore,
  PurchaseService,
  TrafficService,
  buildAdminFunnel,
  buildApp,
  type PageView,
  type PaymentOrder,
} from "../src/index.js";
import { makeRig } from "./helpers.js";
import { bearer } from "./http-helpers.js";

const ADMIN = "funnel-admin-token-24chars";
const NOW = Date.UTC(2026, 11, 20, 6, 0, 0); // 20 Dec 2026 14:00 SGT
const W1 = "WalletFunnelAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const W2 = "WalletFunnelBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const W3 = "WalletFunnelCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC";

const view = (over: Partial<PageView> & Pick<PageView, "sessionId" | "visitorHash">): PageView => ({
  id: over.id ?? `${over.sessionId}-${over.ts ?? NOW}`,
  ts: over.ts ?? NOW - 3_600_000,
  event: over.event ?? "view",
  path: over.path ?? "/",
  referrerHost: over.referrerHost ?? null,
  utmSource: null,
  utmMedium: null,
  utmCampaign: null,
  device: over.device ?? "desktop",
  sessionId: over.sessionId,
  visitorHash: over.visitorHash,
  wallet: over.wallet ?? null,
});

const order = (over: Partial<PaymentOrder> & Pick<PaymentOrder, "id" | "wallet" | "status">): PaymentOrder => ({
  kind: "challenge",
  tier: "squire",
  listUsd: 39,
  discountPct: 0,
  amountUsd: 39,
  amountBaseUnits: "39000000",
  reference: over.id,
  createdAt: NOW - 2_000,
  updatedAt: NOW - 1_000,
  expiresAt: NOW + 60_000,
  ...over,
});

describe("GET /admin/funnel", () => {
  it("requires admin auth and never returns wallets, emails or payouts", async () => {
    const rig = makeRig();
    const app = buildApp({ service: rig.svc, adminToken: ADMIN, rateLimits: false, now: () => NOW });
    expect((await app.inject({ method: "GET", url: "/admin/funnel" })).statusCode).toBe(401);
    const res = await app.inject({ method: "GET", url: "/admin/funnel?range=30d", headers: bearer(ADMIN) });
    expect(res.statusCode).toBe(200);
    const body = res.body;
    expect(body).not.toMatch(/WalletFunnel|@|payouts/i);
    const json = res.json();
    expect(json.stages.map((s: { id: string }) => s.id)).toEqual(["traffic", "wallet", "demo", "free", "paid"]);
    expect(json.stages[0]).toMatchObject({ tracked: false, count: null });
    expect(json.stages[3]).toMatchObject({ tracked: false, count: null });
    expect(json.stages[4]).toMatchObject({ tracked: false, count: null });
  });

  it("counts each stage from its real store and keeps wallets off the document", async () => {
    const rig = makeRig();
    rig.clock.t = NOW;
    await rig.svc.create({ tier: "demo", wallet: W1, knight: "D1" });
    await rig.svc.create({ tier: "demo", wallet: W2, knight: "D2" });

    const trafficStore = new InMemoryTrafficStore();
    await trafficStore.insert(view({ sessionId: "s1", visitorHash: "v1", device: "desktop", referrerHost: "x.com" }));
    await trafficStore.insert(view({ sessionId: "s1", visitorHash: "v1", device: "desktop", wallet: W1, event: "connect", ts: NOW - 3_500_000 }));
    await trafficStore.insert(view({ sessionId: "s2", visitorHash: "v2", device: "mobile", referrerHost: null }));
    await trafficStore.insert(view({ sessionId: "s3", visitorHash: "v3", device: "desktop", wallet: W3 }));

    const claims = new InMemoryClaimStore();
    await claims.insert([{
      code: "SQTESTCODE1", kind: "free_squire", maxUses: 1, uses: 1, createdAt: NOW - 10_000, createdBy: "ops",
      redemptions: [{ id: "rdm1", wallet: W2, challengeId: "ch_free", createdAt: NOW - 5_000, status: "used" }],
    }]);
    const claimCodes = new ClaimCodeService(claims, rig.svc, () => NOW);

    const orders = new InMemoryOrderStore();
    await orders.save(order({ id: "ord_paid", wallet: W3, status: "fulfilled", amountUsd: 39, tier: "pixel_knight" }));
    await orders.save(order({ id: "ord_ref", wallet: W1, status: "refunded", amountUsd: 10, updatedAt: NOW - 800 }));
    await orders.save(order({ id: "ord_pend", wallet: W1, status: "pending", amountUsd: 79 }));
    const purchases = new PurchaseService({ service: rig.svc, usdc: new FakeUsdc(), store: orders, now: () => NOW });

    const authStore = new InMemoryAuthStore();
    await authStore.saveSession({ tokenHash: "h1", wallet: W1, createdAt: NOW - 4_000, expiresAt: NOW + 86_400_000 });

    const app = buildApp({
      service: rig.svc,
      adminToken: ADMIN,
      rateLimits: false,
      now: () => NOW,
      traffic: new TrafficService({ store: trafficStore, now: () => NOW, secret: "funnel" }),
      claimCodes,
      purchases,
      auth: new AuthService({ store: authStore, domain: "garuda", allowedOrigins: "*" }),
    });

    const res = await app.inject({ method: "GET", url: "/admin/funnel?range=7d&device=all", headers: bearer(ADMIN) });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(W1);
    expect(res.body).not.toContain(W2);
    expect(res.body).not.toContain(W3);
    expect(res.body.toLowerCase()).not.toContain("payouts");
    const s = res.json();
    expect(s.stages[0]).toMatchObject({ id: "traffic", count: 3, tracked: true, unit: "visitors" });
    expect(s.stages[1]).toMatchObject({ id: "wallet", count: 3, tracked: true, unit: "wallets" });
    expect(s.stages[2]).toMatchObject({ id: "demo", count: 2, tracked: true, unit: "accounts" });
    expect(s.stages[1].count).toBeGreaterThanOrEqual(s.stages[2].count);
    expect(s.stages[3]).toMatchObject({ id: "free", count: 1, tracked: true });
    expect(s.stages[4]).toMatchObject({ id: "paid", count: 1, tracked: true });
    expect(s.finishPct).toBeCloseTo(33.3, 1);
    expect(s.revenue.netUsd).toBe(29);
    expect(s.revenue.goalUsd).toBe(100_000);
    expect(s.sources.some((r: { host: string }) => r.host === "x.com")).toBe(true);
    expect(s.newWallets).toBe(1);

    const phone = (await app.inject({ method: "GET", url: "/admin/funnel?range=7d&device=phone", headers: bearer(ADMIN) })).json();
    expect(phone.stages[0].count).toBe(1);
    expect(phone.stages[1].count).toBe(0);
  });

  it("counts a demo wallet as connected even when the beacon never recorded the sign-in", () => {
    const built = buildAdminFunnel({
      now: NOW,
      range: "7d",
      device: "all",
      views: [view({ sessionId: "anon", visitorHash: "anon" })],
      summaries: [
        { tier: "demo", wallet: W1, createdAt: NOW - 1_000 },
        { tier: "demo", wallet: W2, createdAt: NOW - 2_000 },
      ],
      freeClaims: [],
      orders: [],
      sessions: [],
    });
    expect(built.stages[1]?.count).toBe(2);
    expect(built.stages[2]?.count).toBe(2);
    expect(built.stages[1]!.count!).toBeGreaterThanOrEqual(built.stages[2]!.count!);
  });

  it("buildAdminFunnel marks missing sources untracked and treats a configured empty source as zero", () => {
    const empty = buildAdminFunnel({
      now: NOW, range: "7d", device: "all", views: [], summaries: [], freeClaims: [], orders: [], sessions: [],
    });
    expect(empty.stages.map((s) => s.count)).toEqual([0, 0, 0, 0, 0]);
    const missing = buildAdminFunnel({
      now: NOW, range: "7d", device: "all", views: null, summaries: [], freeClaims: null, orders: null, sessions: null,
    });
    expect(missing.stages[0]).toMatchObject({ tracked: false, count: null });
    expect(missing.stages[2]).toMatchObject({ tracked: true, count: 0 });
    expect(missing.revenue.tracked).toBe(false);
  });

  it("adds server-log estimates only for days before page_views, and skips them on device filters", () => {
    const views = [view({ sessionId: "s1", visitorHash: "v1", ts: Date.UTC(2026, 11, 15, 4, 0, 0) })];
    const estimates = [
      { day: "2026-12-13", appVisitors: 40, pageLoads: 90, pageLoadIps: 38, source: "nginx-log", note: null },
      { day: "2026-12-14", appVisitors: 55, pageLoads: 120, pageLoadIps: 50, source: "nginx-log", note: null },
      { day: "2026-12-15", appVisitors: 99, pageLoads: 10, pageLoadIps: 9, source: "nginx-log", note: "must not double count" },
    ];
    const all = buildAdminFunnel({
      now: NOW, range: "30d", device: "all", views, summaries: [], freeClaims: [], orders: [], sessions: [], estimates,
    });
    expect(all.stages[0]?.count).toBe(1 + 40 + 55);
    expect(all.estimatedVisitors).toBe(95);
    expect(all.daily.find((d) => d.date === "2026-12-13")).toMatchObject({ visitors: 40, estimated: true });
    expect(all.daily.find((d) => d.date === "2026-12-15")).toMatchObject({ visitors: 1, estimated: false });
    expect(all.activity.find((d) => d.date === "2026-12-14")).toMatchObject({ views: 120, visitors: 55, estimated: true });
    expect(all.notes.some((n) => n.includes("est. visitors from server logs"))).toBe(true);
    expect(all.stages[1]?.count).toBe(0);

    const phone = buildAdminFunnel({
      now: NOW, range: "30d", device: "phone", views, summaries: [], freeClaims: [], orders: [], sessions: [], estimates,
    });
    expect(phone.stages[0]?.count).toBe(0);
    expect(phone.estimatedVisitors).toBe(0);
    expect(phone.notes.some((n) => n.includes("no device split"))).toBe(true);
  });
});
