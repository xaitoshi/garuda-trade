/**
 * Local API with seeded FAKE funnel data for /admin screenshots. Nothing here touches a real database, chain or key.
 *
 *   GARUDA_ADMIN_TOKEN=funnel-demo-admin-token-24 PORT=3017 pnpm tsx scripts/admin-funnel-demo.ts
 */
import { randomUUID } from "node:crypto";
import { FakeUsdc } from "@garuda/chain";
import {
  AuthService,
  ChallengeService,
  ClaimCodeService,
  InMemoryAuthStore,
  InMemoryChallengeStore,
  InMemoryClaimStore,
  InMemoryOrderStore,
  InMemoryTrafficStore,
  PurchaseService,
  TrafficService,
  buildApp,
  type PageView,
  type PaymentOrder,
} from "@garuda/api";
import { ReplayProvider, loadRecordedMarkets } from "@garuda/market-data";

const DAY = 86_400_000;
const port = Number(process.env.PORT ?? 3017);
const now = Date.now();
const service = new ChallengeService({ market: new ReplayProvider(loadRecordedMarkets()), store: new InMemoryChallengeStore(), now: () => clock.t, enforceGating: false });
const clock = { t: now };
const authStore = new InMemoryAuthStore();
const trafficStore = new InMemoryTrafficStore();
const claimStore = new InMemoryClaimStore();
const orderStore = new InMemoryOrderStore();
const claimCodes = new ClaimCodeService(claimStore, service, () => clock.t);
const purchases = new PurchaseService({ service, usdc: new FakeUsdc(), store: orderStore, now: () => clock.t });

let seed = 20261231;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const fakeWallet = (n: number) => `FakeFunnel${String(n).padStart(4, "0")}`.padEnd(44, "x");
const devices: PageView["device"][] = ["desktop", "mobile", "desktop", "mobile", "tablet"];
const refs: (string | null)[] = [null, "x.com", "t.co", "google.com", "farcaster.xyz"];

async function seedAll() {
  let walletN = 0;
  const wallets: string[] = [];
  // First-party views start on 15 Dec so 90d includes the pre-tracking estimate days.
  const trackedDays = Math.max(0, Math.floor((now - Date.UTC(2026, 11, 14, 16, 0, 0)) / DAY));
  for (let day = trackedDays; day >= 0; day--) {
    const base = now - day * DAY - 4 * 3_600_000;
    clock.t = base;
    const visitors = 18 + Math.floor((89 - day) / 6) + Math.floor(rnd() * 10);
    for (let v = 0; v < visitors; v++) {
      const sid = `fs${day}x${v}`;
      const vh = `fv${day}x${v}`;
      const device = devices[Math.floor(rnd() * devices.length)]!;
      const ref = refs[Math.floor(rnd() * refs.length)]!;
      const connect = rnd() < 0.28;
      const wallet = connect ? fakeWallet(++walletN) : null;
      if (wallet) {
        wallets.push(wallet);
        await authStore.saveSession({ tokenHash: `h${day}-${v}`, wallet, createdAt: base, expiresAt: now + 7 * DAY });
      }
      const row = (event: PageView["event"], ts: number, w: string | null): PageView => ({
        id: randomUUID(), ts, event, path: "/", referrerHost: event === "view" ? ref : null, utmSource: null, utmMedium: null, utmCampaign: null, device, sessionId: sid, visitorHash: vh, wallet: w,
      });
      await trafficStore.insert(row("view", base + v * 1000, null));
      if (wallet) await trafficStore.insert(row("connect", base + v * 1000 + 400, wallet));
    }
    const demos = 1 + Math.floor(rnd() * 4);
    for (let i = 0; i < demos; i++) {
      const wallet = fakeWallet(++walletN);
      wallets.push(wallet);
      await trafficStore.insert({
        id: randomUUID(), ts: base + 50_000 + i, event: "view", path: "/challenges", referrerHost: null, utmSource: null, utmMedium: null, utmCampaign: null,
        device: devices[Math.floor(rnd() * devices.length)]!, sessionId: `fd${day}x${i}`, visitorHash: `fdv${day}x${i}`, wallet,
      });
      await service.create({ tier: "demo", wallet, knight: `Demo ${day}-${i}` });
    }
  }

  const freeRows = [];
  for (let i = 0; i < 16; i++) {
    const wallet = wallets[i] ?? fakeWallet(++walletN);
    const at = now - (20 - i) * DAY;
    freeRows.push({
      code: `SQFAKE${String(i).padStart(4, "0")}`,
      kind: "free_squire" as const,
      maxUses: 1,
      uses: 1,
      createdAt: at - 1000,
      createdBy: "demo",
      redemptions: [{ id: `rdm${i}`, wallet, challengeId: `ch_free_${i}`, createdAt: at, status: "used" as const }],
    });
  }
  await claimStore.insert(freeRows);

  const tiers: PaymentOrder["tier"][] = ["squire", "pixel_knight", "squire", "knight"];
  for (let i = 0; i < 22; i++) {
    const at = Math.max(Date.UTC(2026, 11, 1, 2, 0, 0), now - (40 - i) * DAY);
    const amount = [39, 79, 39, 119][i % 4]!;
    const o: PaymentOrder = {
      id: `ord_fake_${i}`,
      kind: i % 7 === 0 ? "revive" : "challenge",
      wallet: wallets[i + 3] ?? fakeWallet(++walletN),
      tier: tiers[i % 4]!,
      listUsd: amount,
      discountPct: 0,
      amountUsd: amount,
      amountBaseUnits: String(amount * 1_000_000),
      reference: `ref_fake_${i}`,
      status: i === 4 ? "refunded" : "fulfilled",
      createdAt: at - 60_000,
      updatedAt: at,
      expiresAt: at + 60_000,
    };
    await orderStore.save(o);
  }
  // A few fake challenge fills so the Share stats card is not empty in local screenshots.
  const paid = await service.create({ tier: "squire", wallet: fakeWallet(++walletN), knight: "Fake paid" });
  const demo = await service.create({ tier: "demo", wallet: fakeWallet(++walletN), knight: "Fake demo" });
  for (const id of [paid.id, demo.id]) {
    await service.placeOrder(id, { symbol: "SOL", side: "buy", size: 8, type: "market" });
    await service.placeOrder(id, { symbol: "BTC", side: "buy", size: 0.02, type: "market" });
  }
  const fakeEstimates: [string, number, number, number][] = [
    ["2026-11-30", 18, 40, 16], ["2026-12-01", 22, 48, 20], ["2026-12-02", 19, 44, 18], ["2026-12-03", 25, 51, 22],
    ["2026-12-04", 28, 60, 24], ["2026-12-05", 21, 42, 19], ["2026-12-06", 17, 36, 15], ["2026-12-07", 30, 66, 27],
    ["2026-12-08", 24, 50, 21], ["2026-12-09", 16, 33, 14], ["2026-12-10", 27, 58, 23], ["2026-12-11", 20, 41, 18],
    ["2026-12-12", 15, 31, 13], ["2026-12-13", 40, 90, 38], ["2026-12-14", 55, 120, 50],
  ];
  for (const [day, appVisitors, pageLoads, pageLoadIps] of fakeEstimates) {
    trafficStore.estimates.push({ day, appVisitors, pageLoads, pageLoadIps, source: "nginx-log", note: "fake seed" });
  }
  clock.t = now;
}

await seedAll();

const app = buildApp({
  service,
  claimCodes,
  purchases,
  traffic: new TrafficService({ store: trafficStore, secret: "funnel-demo" }),
  auth: new AuthService({ store: authStore, domain: "garuda", allowedOrigins: "*" }),
  adminToken: process.env.GARUDA_ADMIN_TOKEN,
  rateLimits: false,
  now: () => Date.now(),
  logger: false,
});
await app.listen({ port, host: "127.0.0.1" });
console.log(`[admin-funnel-demo] http://127.0.0.1:${port} (fake data)`);
