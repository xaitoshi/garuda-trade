import { createHash } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { createTestDb, loadMigrations, stopEmbeddedPostgres } from "@garuda/db";
import {
  AuthService,
  InMemoryAuthStore,
  InMemoryTrafficStore,
  PgTrafficStore,
  TrafficService,
  buildApp,
  buildTraffic,
  clientIp,
  isBotUserAgent,
  normalizeHost,
  normalizePath,
  parseTrackBody,
  trafficSince,
  visitorHash,
  type PageView,
} from "../src/index.js";
import { makeRig } from "./helpers.js";
import { bearer, newWallet, signIn } from "./http-helpers.js";

afterAll(() => stopEmbeddedPostgres());

const ADMIN = "traffic-admin-token-24chars";
const IP = "203.0.113.77";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15";
// 2026-12-14 06:00 UTC = 14:00 SGT on 14 Dec.
const NOW = Date.UTC(2026, 11, 14, 6, 0, 0);
const WALLET = newWallet().address;

const beacon = (over: Record<string, unknown> = {}) => JSON.stringify({ path: "/", session: "sess-aaaaaaaa", device: "desktop", event: "view", ...over });

function rig(opts: { rateLimits?: false; clock?: { t: number } } = {}) {
  const r = makeRig();
  const store = new InMemoryTrafficStore();
  const clock = opts.clock ?? { t: NOW };
  const traffic = new TrafficService({ store, now: () => clock.t, secret: "test-secret" });
  const app = buildApp({ service: r.svc, adminToken: ADMIN, traffic, now: () => clock.t, ...(opts.rateLimits === false ? { rateLimits: false as const } : {}) });
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method: "POST", url: "/track/pageview", payload: body as string, headers: { "content-type": "text/plain;charset=UTF-8", "user-agent": UA, "x-real-ip": IP, ...headers } });
  return { app, store, traffic, post, clock };
}

describe("visitor hash: no raw IP or user agent is stored", () => {
  it("stores only the hash, never the IP or the UA, and answers 204", async () => {
    const { store, post } = rig({ rateLimits: false });
    const res = await post(beacon({ wallet: WALLET }));
    expect(res.statusCode).toBe(204);
    expect(store.rows).toHaveLength(1);
    const dump = JSON.stringify(store.rows);
    expect(dump).not.toContain(IP);
    expect(dump).not.toContain("Macintosh");
    expect(dump).not.toContain("Safari");
    expect(store.rows[0]!.visitorHash).toMatch(/^[0-9a-f]{32}$/);
  });

  it("is sha256(daily salt | ip | ua): stable within an SGT day, different the next day, per IP and per UA", () => {
    const a = visitorHash("s", NOW, IP, UA);
    expect(visitorHash("s", NOW + 3_600_000, IP, UA)).toBe(a);
    expect(visitorHash("s", NOW + 86_400_000, IP, UA)).not.toBe(a);
    expect(visitorHash("s", NOW, "203.0.113.78", UA)).not.toBe(a);
    expect(visitorHash("s", NOW, IP, UA + "x")).not.toBe(a);
    expect(visitorHash("other", NOW, IP, UA)).not.toBe(a);
    const salt = createHash("sha256").update("s|" + Math.floor((NOW + 8 * 3_600_000) / 86_400_000)).digest("hex");
    expect(a).toBe(createHash("sha256").update(salt + "|" + IP + "|" + UA).digest("hex").slice(0, 32));
  });

  it("rotates at SGT midnight, not UTC midnight", () => {
    const beforeSgtMidnight = Date.UTC(2026, 11, 14, 15, 59, 0); // 23:59 SGT
    const afterSgtMidnight = Date.UTC(2026, 11, 14, 16, 1, 0); // 00:01 SGT next day
    const afterUtcMidnight = Date.UTC(2026, 11, 14, 0, 1, 0); // 08:01 SGT, same SGT day as NOW
    expect(visitorHash("s", beforeSgtMidnight, IP, UA)).not.toBe(visitorHash("s", afterSgtMidnight, IP, UA));
    expect(visitorHash("s", afterUtcMidnight, IP, UA)).toBe(visitorHash("s", NOW, IP, UA));
  });

  it("reads the real client IP: X-Real-IP, then the first X-Forwarded-For hop, then the socket", () => {
    expect(clientIp({ "x-real-ip": "1.1.1.1", "x-forwarded-for": "2.2.2.2" }, "9.9.9.9")).toBe("1.1.1.1");
    expect(clientIp({ "x-forwarded-for": "2.2.2.2, 3.3.3.3" }, "9.9.9.9")).toBe("2.2.2.2");
    expect(clientIp({}, "9.9.9.9")).toBe("9.9.9.9");
  });

  it("two clients behind the same proxy get different hashes", async () => {
    const { store, post } = rig({ rateLimits: false });
    await post(beacon(), { "x-real-ip": "198.51.100.1" });
    await post(beacon(), { "x-real-ip": "198.51.100.2" });
    expect(new Set(store.rows.map((r) => r.visitorHash)).size).toBe(2);
  });
});

describe("bot filter", () => {
  it.each([
    "Googlebot/2.1 (+http://www.google.com/bot.html)",
    "Mozilla/5.0 (compatible; bingbot/2.0)",
    "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/120.0 Safari/537.36",
    "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
    "Twitterbot/1.0",
    "facebookexternalhit/1.1",
    "WhatsApp/2.23.20.0",
    "TelegramBot (like TwitterBot)",
    "Mozilla/5.0 (compatible; Discordbot/2.0)",
    "Mozilla/5.0 (X11; Linux x86_64) Chrome-Lighthouse",
    "curl/8.4.0",
    "python-requests/2.31",
    "Go-http-client/2.0",
    "Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)",
    "Mozilla/5.0 (Windows NT 10.0) Google Web Preview",
    "Mozilla/5.0 (compatible; YandexSpider/3.0)",
    "",
    "x",
  ])("drops %j", (ua) => {
    expect(isBotUserAgent(ua)).toBe(true);
  });

  it.each([
    UA,
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Android 14; Mobile; rv:125.0) Gecko/125.0 Firefox/125.0",
  ])("keeps a real browser: %s", (ua) => {
    expect(isBotUserAgent(ua)).toBe(false);
  });

  it("a bot gets 204 and no row", async () => {
    const { store, post } = rig({ rateLimits: false });
    const res = await post(beacon(), { "user-agent": "Googlebot/2.1" });
    expect(res.statusCode).toBe(204);
    expect(store.rows).toHaveLength(0);
  });
});

describe("rate limit", () => {
  it("allows 60 beacons a minute per IP, then drops silently (still 204), and another IP is unaffected", async () => {
    const { store, post, clock } = rig();
    for (let i = 0; i < 70; i++) expect((await post(beacon())).statusCode).toBe(204);
    expect(store.rows).toHaveLength(60);
    await post(beacon(), { "x-real-ip": "198.51.100.9" });
    expect(store.rows).toHaveLength(61);
    clock.t += 61_000;
    await post(beacon());
    expect(store.rows).toHaveLength(62);
  });

  it("beacons do not use up the visitor's global API budget", async () => {
    const { app, post } = rig();
    for (let i = 0; i < 70; i++) await post(beacon());
    const health = await app.inject({ method: "GET", url: "/rules", headers: { "x-real-ip": IP } });
    expect(health.statusCode).not.toBe(429);
  });
});

describe("validation fails silently", () => {
  it.each([
    ["junk", "not json"],
    ["array", "[]"],
    ["no path", JSON.stringify({ session: "sess-aaaaaaaa" })],
    ["no session", JSON.stringify({ path: "/" })],
    ["short session", JSON.stringify({ path: "/", session: "a" })],
    ["relative path", JSON.stringify({ path: "evil", session: "sess-aaaaaaaa" })],
    ["protocol-relative", JSON.stringify({ path: "//evil.com", session: "sess-aaaaaaaa" })],
    ["admin path", JSON.stringify({ path: "/admin/accounts/abc", session: "sess-aaaaaaaa" })],
    ["oversized", JSON.stringify({ path: "/", session: "sess-aaaaaaaa", pad: "x".repeat(3000) })],
  ])("%s: 204, nothing stored", async (_n, body) => {
    const { store, post } = rig({ rateLimits: false });
    expect((await post(body)).statusCode).toBe(204);
    expect(store.rows).toHaveLength(0);
  });

  it("caps every field, drops the query string and keeps only a valid wallet", () => {
    const t = parseTrackBody(
      beacon({ path: "/challenges/rules?secret=abc&utm_source=x#frag", utm_source: "X".repeat(500), utm_medium: "Social", utm_campaign: "c".repeat(100), referrer: "https://www.Example.com:8443/some/path?q=1", wallet: "not-a-wallet" }),
    )!;
    expect(t.path).toBe("/challenges/rules");
    expect(t.utmSource).toHaveLength(64);
    expect(t.utmMedium).toBe("social");
    expect(t.utmCampaign).toHaveLength(64);
    expect(t.referrerHost).toBe("example.com");
    expect(t.wallet).toBeNull();
    expect(parseTrackBody(beacon({ wallet: WALLET }))!.wallet).toBe(WALLET);
    expect(parseTrackBody(beacon({ device: "toaster" }))!.device).toBe("unknown");
  });

  it("collapses ids in paths so no account id is stored", () => {
    expect(normalizePath("/terminal/ch_123")).toBe("/terminal/:id");
    expect(normalizePath("/a/abc/")).toBe("/a/:id");
    expect(normalizePath("/m/trade/xyz")).toBe("/m/trade/:id");
    expect(normalizePath("/social/u/someone")).toBe("/social/u/:handle");
    expect(normalizePath("/terminal")).toBe("/terminal");
    expect(normalizePath("/")).toBe("/");
    expect(normalizeHost("not a host")).toBeNull();
    expect(normalizeHost("t.co")).toBe("t.co");
  });

  it("a failing store never breaks the beacon", async () => {
    const r = makeRig();
    const traffic = new TrafficService({ store: { insert: async () => { throw new Error("db down"); }, since: async () => [], prune: async () => 0 } });
    const app = buildApp({ service: r.svc, traffic, rateLimits: false });
    const res = await app.inject({ method: "POST", url: "/track/pageview", payload: beacon(), headers: { "content-type": "text/plain", "user-agent": UA } });
    expect(res.statusCode).toBe(204);
  });

  it("also takes a JSON content type", async () => {
    const { app, store } = rig({ rateLimits: false });
    const res = await app.inject({ method: "POST", url: "/track/pageview", payload: { path: "/stats", session: "sess-bbbbbbbb" }, headers: { "user-agent": UA } });
    expect(res.statusCode).toBe(204);
    expect(store.rows[0]!.path).toBe("/stats");
  });
});

describe("GET /admin/traffic auth", () => {
  it("401 without a token or with a wrong one, 200 with the admin token, and the route does not leak data", async () => {
    const { app, post } = rig({ rateLimits: false });
    await post(beacon({ wallet: WALLET }));
    expect((await app.inject({ method: "GET", url: "/admin/traffic" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/admin/traffic", headers: bearer("wrong-token-wrong-token-1") })).statusCode).toBe(401);
    const ok = await app.inject({ method: "GET", url: "/admin/traffic?range=7d", headers: bearer(ADMIN) });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().totals.views).toBe(1);
    expect(ok.body).not.toContain(WALLET);
    expect(ok.body).not.toContain(IP);
  });

  it("is 404 when no admin is configured, and 400 for a bad range", async () => {
    const r = makeRig();
    const traffic = new TrafficService({ store: new InMemoryTrafficStore() });
    const open = buildApp({ service: r.svc, traffic, rateLimits: false });
    expect((await open.inject({ method: "GET", url: "/admin/traffic" })).statusCode).toBe(404);
    const { app } = rig({ rateLimits: false });
    expect((await app.inject({ method: "GET", url: "/admin/traffic?range=90d", headers: bearer(ADMIN) })).statusCode).toBe(400);
  });

  it("a normal wallet session cannot read it", async () => {
    const r = makeRig();
    const auth = new AuthService({ store: new InMemoryAuthStore() });
    const app = buildApp({ service: r.svc, adminToken: ADMIN, auth, traffic: new TrafficService({ store: new InMemoryTrafficStore() }), rateLimits: false });
    const token = await signIn(app, newWallet());
    expect((await app.inject({ method: "GET", url: "/admin/traffic", headers: bearer(token) })).statusCode).toBe(401);
  });

  it("reports new wallets from first sign-in inside the range", async () => {
    const r = makeRig();
    const auth = new AuthService({ store: new InMemoryAuthStore(), now: () => NOW });
    const app = buildApp({ service: r.svc, adminToken: ADMIN, auth, traffic: new TrafficService({ store: new InMemoryTrafficStore(), now: () => NOW }), now: () => NOW, rateLimits: false });
    await signIn(app, newWallet());
    await signIn(app, newWallet());
    const body = (await app.inject({ method: "GET", url: "/admin/traffic", headers: bearer(ADMIN) })).json();
    expect(body.newWallets).toBe(2);
  });
});

// A day in SGT: 14 Dec 2026 is NOW's SGT day.
const D = 86_400_000;
let n = 0;
const row = (o: Partial<PageView> & { ts: number }): PageView => ({
  id: String(n++),
  event: "view",
  path: "/",
  referrerHost: null,
  utmSource: null,
  utmMedium: null,
  utmCampaign: null,
  device: "desktop",
  sessionId: "s0",
  visitorHash: "v0",
  wallet: null,
  ...o,
});

describe("aggregates", () => {
  const rows: PageView[] = [
    // Visitor A, today: lands from x.com (utm x), browses 3 pages, signs in mid-session (connect event) and views one more page signed in.
    row({ ts: NOW - 3000, sessionId: "A1", visitorHash: "A", path: "/", referrerHost: "x.com", utmSource: "x", device: "mobile" }),
    row({ ts: NOW - 2000, sessionId: "A1", visitorHash: "A", path: "/challenges" }),
    row({ ts: NOW - 1500, sessionId: "A1", visitorHash: "A", path: "/terminal" }),
    row({ ts: NOW - 1400, sessionId: "A1", visitorHash: "A", path: "/terminal", event: "connect", wallet: "W1" }),
    row({ ts: NOW - 1000, sessionId: "A1", visitorHash: "A", path: "/terminal", wallet: "W1" }),
    // Visitor B, today: direct, one view, never connects.
    row({ ts: NOW - 900, sessionId: "B1", visitorHash: "B", path: "/", device: "desktop" }),
    // Visitor C, today: returning, already signed in at the first view (left out of the rate).
    row({ ts: NOW - 800, sessionId: "C1", visitorHash: "C", path: "/terminal", wallet: "W2", referrerHost: "t.co" }),
    // Visitor D, yesterday SGT: referrer t.co, utm x, no wallet.
    row({ ts: NOW - D, sessionId: "D1", visitorHash: "D2", path: "/", referrerHost: "t.co", utmSource: "x", device: "mobile" }),
    // Visitor A again 3 days ago: new hash (daily rotation), counts as another visitor-day.
    row({ ts: NOW - 3 * D, sessionId: "A0", visitorHash: "A-3", path: "/stats" }),
    // 10 days ago: only in the 30d range.
    row({ ts: NOW - 10 * D, sessionId: "O1", visitorHash: "O", path: "/verify", device: "tablet" }),
    // In the future relative to NOW: ignored.
    row({ ts: NOW + 5000, sessionId: "F1", visitorHash: "F", path: "/future" }),
  ];

  it("7d: totals, daily series, top pages, referrers, utm, devices", () => {
    const r = buildTraffic({ now: NOW, range: "7d", rows, newWalletFirstSeen: null });
    expect(r.days).toBe(7);
    expect(r.totals).toEqual({ views: 8, visitors: 5, sessions: 5 });
    expect(r.daily).toHaveLength(7);
    expect(r.daily.at(-1)).toEqual({ date: "2026-12-14", views: 6, visitors: 3, sessions: 3 });
    expect(r.daily.at(-2)).toEqual({ date: "2026-12-13", views: 1, visitors: 1, sessions: 1 });
    expect(r.daily.at(-4)).toEqual({ date: "2026-12-11", views: 1, visitors: 1, sessions: 1 });
    expect(r.daily[0]!.date).toBe("2026-12-08");
    expect(r.daily.reduce((s, d) => s + d.views, 0)).toBe(r.totals.views);
    // Ties on views sort by path.
    expect(r.topPages.slice(0, 2)).toEqual([{ path: "/", views: 3, visitors: 3 }, { path: "/terminal", views: 3, visitors: 2 }]);
    expect(r.topPages.find((p) => p.path === "/future")).toBeUndefined();
    expect(r.topReferrers).toEqual([{ host: "t.co", sessions: 2 }, { host: "x.com", sessions: 1 }]);
    expect(r.directSessions).toBe(2);
    expect(r.topUtmSources).toEqual([{ source: "x", sessions: 2 }]);
    expect(r.devices.map((d) => [d.device, d.sessions])).toEqual([["desktop", 3], ["mobile", 2]]);
    expect(r.devices.reduce((s, d) => s + d.sharePct, 0)).toBeCloseTo(100, 0);
  });

  it("conversion: signed-out starters who later signed in, leaving already-signed-in sessions out", () => {
    const r = buildTraffic({ now: NOW, range: "7d", rows, newWalletFirstSeen: null });
    // Anonymous starters: A (A1), B, D2, A-3. Converted: A. Already signed in: C.
    expect(r.conversion).toEqual({ anonVisitors: 4, connectedVisitors: 1, ratePct: 25, alreadySignedInSessions: 1 });
  });

  it("30d widens the window", () => {
    const r = buildTraffic({ now: NOW, range: "30d", rows, newWalletFirstSeen: null });
    expect(r.days).toBe(30);
    expect(r.daily).toHaveLength(30);
    expect(r.totals.views).toBe(9);
    expect(r.totals.sessions).toBe(6);
  });

  it("new wallets count first sign-ins inside the range; null when unknown; rate null with no anonymous visitors", () => {
    const since = trafficSince(NOW, "7d");
    expect(buildTraffic({ now: NOW, range: "7d", rows: [], newWalletFirstSeen: [since - 1, since, NOW, NOW + 1] }).newWallets).toBe(2);
    expect(buildTraffic({ now: NOW, range: "7d", rows: [], newWalletFirstSeen: null }).newWallets).toBeNull();
    const empty = buildTraffic({ now: NOW, range: "7d", rows: [], newWalletFirstSeen: [] });
    expect(empty.conversion.ratePct).toBeNull();
    expect(empty.totals).toEqual({ views: 0, visitors: 0, sessions: 0 });
  });

  it("the report holds aggregates only: no wallet, no hash, no session id", () => {
    const body = JSON.stringify(buildTraffic({ now: NOW, range: "30d", rows, newWalletFirstSeen: [NOW] }));
    for (const secret of ["W1", "W2", "A1", "B1", "\"A-3\"", "visitorHash", "wallet\":"]) expect(body).not.toContain(secret);
  });

  it("end to end: beacons from three people become the report", async () => {
    const { app, post, clock } = rig({ rateLimits: false });
    await post(beacon({ path: "/", session: "sess-person-1", referrer: "https://t.co/abc", utm_source: "X" }), { "x-real-ip": "198.51.100.1" });
    clock.t += 1000;
    await post(beacon({ path: "/terminal/abc123", session: "sess-person-1" }), { "x-real-ip": "198.51.100.1" });
    await post(beacon({ path: "/", session: "sess-person-2", device: "mobile" }), { "x-real-ip": "198.51.100.2" });
    await post(beacon({ path: "/", session: "sess-person-3" }), { "x-real-ip": "198.51.100.3", "user-agent": "Googlebot/2.1" });
    const rep = (await app.inject({ method: "GET", url: "/admin/traffic?range=7d", headers: bearer(ADMIN) })).json();
    expect(rep.totals).toEqual({ views: 3, visitors: 2, sessions: 2 });
    expect(rep.topPages.map((p: { path: string }) => p.path).sort()).toEqual(["/", "/terminal/:id"]);
    expect(rep.topReferrers).toEqual([{ host: "t.co", sessions: 1 }]);
    expect(rep.topUtmSources).toEqual([{ source: "x", sessions: 1 }]);
  });
});

describe("Postgres store", () => {
  it("migration 026 applies; rows round-trip and prune", async () => {
    const t = await createTestDb();
    try {
      const store = new PgTrafficStore(t.db);
      const a = row({ ts: NOW, sessionId: "pg1", visitorHash: "h1", wallet: WALLET, referrerHost: "x.com", utmSource: "x", device: "mobile" });
      const b = row({ ts: NOW - 200 * D, sessionId: "pg2", visitorHash: "h2", event: "connect" });
      await store.insert(a);
      await store.insert(b);
      expect(await store.since(NOW - 1000)).toEqual([a]);
      expect((await store.since(0)).map((r) => r.event)).toEqual(["connect", "view"]);
      expect(await store.prune(NOW - 180 * D)).toBe(1);
      expect(await store.since(0)).toHaveLength(1);
    } finally {
      await t.close();
    }
  });

  it("the service prunes rows past the retention window", async () => {
    const store = new InMemoryTrafficStore();
    await store.insert(row({ ts: NOW - 181 * D }));
    await store.insert(row({ ts: NOW - 10 * D }));
    const traffic = new TrafficService({ store, now: () => NOW });
    expect(await traffic.record(beacon(), IP, UA)).toBe(true);
    await new Promise((r) => setTimeout(r, 10));
    expect(store.rows).toHaveLength(2);
  });
});

describe("GET /admin/traffic history (estimated server-log traffic, migration 027)", () => {
  it("returns the seeded daily estimates from Postgres, oldest first, counts only", async () => {
    const t = await createTestDb();
    try {
      const store = new PgTrafficStore(t.db);
      const app = buildApp({ service: makeRig().svc, adminToken: ADMIN, traffic: new TrafficService({ store, now: () => NOW }), now: () => NOW, rateLimits: false });
      expect((await app.inject({ method: "GET", url: "/admin/traffic" })).statusCode).toBe(401);
      expect((await app.inject({ method: "GET", url: "/admin/traffic", headers: bearer("wrong-token-wrong-token-1") })).statusCode).toBe(401);
      const res = await app.inject({ method: "GET", url: "/admin/traffic?range=30d", headers: bearer(ADMIN) });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.history.from).toBe("2026-11-30");
      expect(body.history.to).toBe("2026-12-14");
      expect(body.history.source).toBe("nginx-log");
      expect(body.history.days).toHaveLength(15);
      const days = body.history.days.map((d: { day: string }) => d.day);
      expect(days).toEqual([...days].sort());
      expect(body.history.days[0]).toEqual({ day: "2026-11-30", appVisitors: 38, pageLoads: 426, pageLoadIps: 26, source: "nginx-log", note: "partial day: logs start 08:32 SGT 30 Nov" });
      expect(body.history.days.find((d: { day: string }) => d.day === "2026-12-13")).toMatchObject({ appVisitors: 827, pageLoads: 817 });
      expect(body.history.days[14]).toMatchObject({ day: "2026-12-14", appVisitors: 555, pageLoads: 670, pageLoadIps: 226 });
      for (const d of body.history.days) expect(Object.keys(d).sort()).toEqual(["appVisitors", "day", "note", "pageLoadIps", "pageLoads", "source"]);
      expect(res.body).not.toMatch(/[1-9A-HJ-NP-Za-km-z]{32,44}/);
      // live totals are untouched by the estimates
      expect(body.totals.views).toBe(0);
    } finally {
      await t.close();
    }
  });

  it("migration 027 seed is idempotent and updates existing rows", async () => {
    const t = await createTestDb();
    try {
      const full = loadMigrations().find((m) => m.id === "027_traffic_log_estimates")!.sql;
      const sql = full.slice(full.indexOf("INSERT INTO")); // the seed part; the table itself is created once by the migration runner
      await t.db.query("UPDATE traffic_log_estimates SET app_visitors = 1 WHERE day = '2026-12-13'");
      await t.db.query(sql);
      await t.db.query(sql);
      const rows = (await t.db.query<{ n: string; v: number }>("SELECT count(*) AS n, max(app_visitors) AS v FROM traffic_log_estimates")).rows[0]!;
      expect(Number(rows.n)).toBe(15);
      expect(Number(rows.v)).toBe(827);
    } finally {
      await t.close();
    }
  });

  it("returns an empty history when the estimates table cannot be read, and keeps the live report", async () => {
    const store = new InMemoryTrafficStore();
    store.history = async () => {
      throw new Error("relation traffic_log_estimates does not exist");
    };
    const app = buildApp({ service: makeRig().svc, adminToken: ADMIN, traffic: new TrafficService({ store, now: () => NOW }), now: () => NOW, rateLimits: false });
    const res = await app.inject({ method: "GET", url: "/admin/traffic", headers: bearer(ADMIN) });
    expect(res.statusCode).toBe(200);
    expect(res.json().history).toEqual({ days: [], from: null, to: null, source: "nginx-log" });
    expect(res.json().daily).toHaveLength(7);
  });

  it("serves in-memory estimates sorted by day", async () => {
    const store = new InMemoryTrafficStore();
    store.estimates.push(
      { day: "2026-12-02", appVisitors: 32, pageLoads: 533, pageLoadIps: 63, source: "nginx-log", note: null },
      { day: "2026-12-01", appVisitors: 24, pageLoads: 651, pageLoadIps: 33, source: "nginx-log", note: null },
    );
    const app = buildApp({ service: makeRig().svc, adminToken: ADMIN, traffic: new TrafficService({ store, now: () => NOW }), now: () => NOW, rateLimits: false });
    const body = (await app.inject({ method: "GET", url: "/admin/traffic", headers: bearer(ADMIN) })).json();
    expect(body.history.days.map((d: { day: string }) => d.day)).toEqual(["2026-12-01", "2026-12-02"]);
    expect(body.history.from).toBe("2026-12-01");
  });
});
