/**
 * Local API with seeded FAKE data for the /admin share stats card screenshots. Nothing here touches a real database,
 * chain or key: the real API and risk engine on an in-memory store, replay market, fake wallets, a moving fake clock.
 *
 *   GARUDA_ADMIN_TOKEN=... PORT=3015 pnpm tsx scripts/admin-stats-demo.ts
 *   STATS_DEMO_FUNDED=1 adds a few funded accounts with fills (the card then shows its labelled funded line).
 *   STATS_DEMO_EMPTY=1 seeds nothing (the empty state).
 */
import {
  AuthService,
  ChallengeService,
  ClaimCodeService,
  InMemoryAuthStore,
  InMemoryChallengeStore,
  InMemoryClaimStore,
  InMemorySlotStore,
  InMemoryWaitlistStore,
  SquireSale,
  TierWaitlist,
  buildApp,
  type SaleConfig,
} from "@garuda/api";
import { ReplayProvider, loadRecordedMarkets } from "@garuda/market-data";

const DAY = 86_400_000;
const port = Number(process.env.PORT ?? 3015);
const real = Date.now();
const clock = { t: real - 30 * DAY };
const market = new ReplayProvider(loadRecordedMarkets());
const service = new ChallengeService({ market, store: new InMemoryChallengeStore(), now: () => clock.t, enforceGating: false });
const authStore = new InMemoryAuthStore();
const claimCodes = new ClaimCodeService(new InMemoryClaimStore(), service, () => clock.t);

let seed = 20261214;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]!;
const fakeWallet = (n: number) => `FakeWallet${String(n).padStart(4, "0")}`.padEnd(44, "x");

async function trade(id: string, symbol: string, size: number, side: "buy" | "sell", reduceOnly = false) {
  await service.placeOrder(id, { symbol, side, size, type: "market", ...(reduceOnly ? { reduceOnly: true } : {}) });
}

async function seedAll() {
  if (process.env.STATS_DEMO_EMPTY === "1") return;
  const sizes: Record<string, number> = { BTC: 0.05, ETH: 1.2, SOL: 40 };
  let w = 0;
  let extra = 1000;
  /** A wallet no account has used yet (Demo is one per wallet), with a sign-in so it counts as connected. */
  const freshWallet = () => {
    const wallet = fakeWallet(++extra);
    void authStore.saveSession({ tokenHash: "x" + extra, wallet, createdAt: clock.t - 60_000, expiresAt: clock.t + 7 * DAY });
    return wallet;
  };
  const accounts: { id: string; tier: string }[] = [];
  for (let day = 29; day >= 0; day--) {
    clock.t = real - day * DAY - 3 * 3_600_000;
    // sign-ins: more wallets as the days go by
    const signIns = 2 + Math.floor(rnd() * 6) + Math.floor((30 - day) / 4);
    for (let i = 0; i < signIns; i++) {
      const wallet = rnd() < 0.55 || w < 6 ? fakeWallet(++w) : fakeWallet(1 + Math.floor(rnd() * w));
      await authStore.saveSession({ tokenHash: `h${day}-${i}`, wallet, createdAt: clock.t + i * 60_000, expiresAt: clock.t + 7 * DAY });
    }
    // new accounts
    const newPaid = Math.floor(rnd() * 3);
    const newDemo = 1 + Math.floor(rnd() * 4);
    for (let i = 0; i < newPaid; i++) {
      const tier = pick(["squire", "squire", "squire", "knight", "paladin"] as const);
      const a = await service.create({ tier, wallet: freshWallet(), knight: `Fake ${day}-${i}` });
      accounts.push({ id: a.id, tier });
    }
    for (let i = 0; i < newDemo; i++) {
      const a = await service.create({ tier: "demo", wallet: freshWallet(), knight: `Demo ${day}-${i}` });
      accounts.push({ id: a.id, tier: "demo" });
    }
    // trades from a handful of live accounts
    for (const acct of accounts.filter(() => rnd() < 0.45)) {
      const state = await service.getState(acct.id, { refresh: false });
      if (state.status !== "active") continue;
      const symbol = pick(["BTC", "BTC", "ETH", "SOL", "SOL"]);
      const scale = acct.tier === "demo" ? 1 : acct.tier === "squire" ? 0.9 : 3;
      const size = Math.round(sizes[symbol]! * (0.4 + rnd()) * scale * 1000) / 1000;
      if (size <= 0) continue;
      await trade(acct.id, symbol, size, rnd() < 0.7 ? "buy" : "sell");
      clock.t += 20 * 60_000;
      const st = await service.getState(acct.id, { refresh: false }).catch(() => undefined);
      const held = st?.positions?.find((p: { symbol: string }) => p.symbol === symbol) as { side: string; size: number } | undefined;
      if (held && rnd() < 0.8) await trade(acct.id, symbol, held.size, held.side === "long" ? "sell" : "buy", true);
    }
  }
  // two breached evaluations
  clock.t = real - 6 * DAY;
  for (let i = 0; i < 2; i++) {
    const a = await service.create({ tier: "squire", wallet: fakeWallet(40 + i), knight: `Wounded ${i}` });
    await trade(a.id, "SOL", 20 * 25, "buy");
    market.setMove("SOL", -0.1);
    await service.tick(a.id);
    market.setMove("SOL", 0);
  }
  // one passed evaluation: three days, one winning round trip each
  const p = await service.create({ tier: "squire", wallet: fakeWallet(44), knight: "Passed" });
  for (let d = 0; d < 3; d++) {
    clock.t = real - (5 - d) * DAY;
    await trade(p.id, "SOL", 2400 / 25_000 * 5000 | 0 || 480, "buy");
    market.setMove("SOL", 0.0065);
    await trade(p.id, "SOL", 2400 / 25_000 * 5000 | 0 || 480, "sell", true);
    market.setMove("SOL", 0);
  }
  if (process.env.STATS_DEMO_FUNDED === "1") {
    clock.t = real - 2 * DAY;
    for (let i = 0; i < 2; i++) {
      const f = await service.create({ tier: "squire", stage: "funded", wallet: fakeWallet(50 + i), knight: `Funded ${i}` });
      await trade(f.id, "BTC", 0.04, "buy");
      await trade(f.id, "BTC", 0.04, "sell", true);
    }
  }
  clock.t = real;
}

await seedAll();

const SALE: SaleConfig = { sale: "squire-launch", tier: "squire", cap: 100, displayCap: 100, opensAt: 0, override: "open", testWallets: new Set(), waitlistTiers: ["knight", "paladin", "ascended"] };
const slots = new InMemorySlotStore();
if (process.env.STATS_DEMO_EMPTY !== "1") {
  for (let i = 0; i < 14; i++) {
    await slots.hold(SALE.sale, SALE.cap, `demo-order-${i}`, real, real + 60_000);
    await slots.sell(SALE.sale, SALE.cap, `demo-order-${i}`, real);
  }
  const codes = await claimCodes.generate({ actor: "demo", count: 9 });
  for (const [i, c] of codes.entries()) await claimCodes.redeem(c.code, fakeWallet(70 + i), `Claimed ${i}`);
}

const app = buildApp({
  service,
  claimCodes,
  launch: { sale: new SquireSale(SALE, slots, false, () => Date.now()), waitlist: new TierWaitlist(new InMemoryWaitlistStore(), SALE.waitlistTiers) },
  auth: new AuthService({ store: authStore, domain: "garuda", allowedOrigins: "*" }),
  adminToken: process.env.GARUDA_ADMIN_TOKEN,
  rateLimits: false,
  now: () => Date.now(),
  logger: false,
});
await app.listen({ port, host: "127.0.0.1" });
console.log(`[admin-stats-demo] http://127.0.0.1:${port} (fake data)`);
