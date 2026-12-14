/**
 * Local API with seeded FAKE visit data for the /admin Traffic screenshots. Nothing here touches a real database, chain or key.
 *
 *   GARUDA_ADMIN_TOKEN=... PORT=3016 pnpm tsx scripts/admin-traffic-demo.ts
 *   TRAFFIC_DEMO_EMPTY=1 seeds no visits (the empty state).
 */
import { randomUUID } from "node:crypto";
import { AuthService, ChallengeService, ClaimCodeService, InMemoryClaimStore, InMemoryAuthStore, InMemoryChallengeStore, InMemoryTrafficStore, TrafficService, buildApp, type PageView } from "@garuda/api";
import { ReplayProvider, loadRecordedMarkets } from "@garuda/market-data";

const DAY = 86_400_000;
const port = Number(process.env.PORT ?? 3016);
const real = Date.now();
const service = new ChallengeService({ market: new ReplayProvider(loadRecordedMarkets()), store: new InMemoryChallengeStore(), now: () => real, enforceGating: false });
const authStore = new InMemoryAuthStore();
const store = new InMemoryTrafficStore();

let seed = 20261215;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]!;
const weighted = <T,>(xs: [T, number][]): T => {
  let r = rnd() * xs.reduce((s, x) => s + x[1], 0);
  for (const [v, w] of xs) if ((r -= w) <= 0) return v;
  return xs[0]![0];
};

if (process.env.TRAFFIC_DEMO_EMPTY !== "1") {
  const pages: [string, number][] = [["/", 10], ["/challenges", 6], ["/terminal", 5], ["/leaderboard", 3], ["/challenges/rules", 3], ["/stats", 2], ["/verify", 2], ["/early", 2], ["/terminal/:id", 3], ["/social", 1]];
  const refs: [string | null, number][] = [[null, 5], ["x.com", 5], ["t.co", 4], ["farcaster.xyz", 2], ["google.com", 2], ["news.ycombinator.com", 1]];
  const utms: [string | null, number][] = [[null, 8], ["x", 4], ["farcaster", 2], ["newsletter", 1]];
  const devices: ["mobile" | "desktop" | "tablet", number][] = [["mobile", 11], ["desktop", 8], ["tablet", 1]];
  for (let day = 29; day >= 0; day--) {
    const base = real - day * DAY;
    const visitors = Math.round((30 + (29 - day) * 2.2) * (0.7 + rnd() * 0.7) * (day < 2 ? 1.4 : 1));
    for (let v = 0; v < visitors; v++) {
      const vh = `fake-${day}-${v}`;
      const nSessions = rnd() < 0.15 ? 2 : 1;
      for (let s = 0; s < nSessions; s++) {
        const sid = `fakesession${day}x${v}x${s}`;
        let ts = base - Math.floor(rnd() * 12 * 3_600_000);
        const device = weighted(devices);
        const ref = weighted(refs);
        const utm = weighted(utms);
        const signsIn = rnd() < 0.13;
        const n = 1 + Math.floor(rnd() * 5);
        for (let k = 0; k < n; k++) {
          const path = k === 0 ? weighted(pages.slice(0, 4)) : weighted(pages);
          const row: PageView = { id: randomUUID(), ts, event: "view", path, referrerHost: k === 0 ? ref : null, utmSource: k === 0 ? utm : null, utmMedium: null, utmCampaign: null, device, sessionId: sid, visitorHash: vh, wallet: signsIn && k >= 2 ? "FakeWalletxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" : null };
          if (signsIn && k === 2) await store.insert({ ...row, id: randomUUID(), event: "connect", ts: ts - 500, wallet: row.wallet ?? "FakeWalletxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" });
          await store.insert(row);
          ts += 4_000 + Math.floor(rnd() * 60_000);
        }
      }
    }
    // first sign-ins: a few new wallets a day
    for (let i = 0; i < 1 + Math.floor(rnd() * 4); i++) await authStore.saveSession({ tokenHash: `t${day}-${i}`, wallet: `FakeNew${day}x${i}`.padEnd(44, "x"), createdAt: base - 3_600_000 * (1 + i), expiresAt: real + 7 * DAY });
  }
}

const app = buildApp({
  service,
  claimCodes: new ClaimCodeService(new InMemoryClaimStore(), service, () => Date.now()),
  traffic: new TrafficService({ store }),
  auth: new AuthService({ store: authStore, domain: "garuda", allowedOrigins: "*" }),
  adminToken: process.env.GARUDA_ADMIN_TOKEN,
  rateLimits: false,
  now: () => Date.now(),
  logger: false,
});
await app.listen({ port, host: "127.0.0.1" });
console.log(`[admin-traffic-demo] http://127.0.0.1:${port} (fake data)`);
