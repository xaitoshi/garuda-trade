import { describe, expect, it } from "vitest";
import { ReplayProvider, loadRecordedMarkets } from "@garuda/market-data";
import { createTestDb } from "@garuda/db";
import { AuthService, InMemoryAuthStore, buildApp, ChallengeService, MemoryTradingStore, PgTradingStore, TradingService, hashSecret, newKeyMaterial } from "../src/index.js";
import { CandleHub } from "../src/trading/candles.js";
import { fetchCoingeckoBars, coingeckoCoinId } from "../src/trading/coingecko.js";
import { TickRecorder, type RecorderTickSource } from "../src/trading/recorder.js";
import { bearer, newWallet, signIn } from "./http-helpers.js";
import type { FastifyInstance } from "fastify";

const KEY = "unit-test-key";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("candles", () => {
  it("maps crypto symbols and leaves FX off CoinGecko", () => {
    expect(coingeckoCoinId("BTC")).toBe("bitcoin");
    expect(coingeckoCoinId("EURUSD")).toBeUndefined();
  });

  it("uses CoinGecko for older crypto bars, keeps Phoenix on the overlap, and attributes the source", async () => {
    const seen: { url: string; header?: string }[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      seen.push({ url, header: headers.get("x-cg-pro-api-key") ?? undefined });
      if (url.includes("pro-api.coingecko.com")) {
        return jsonResponse([[Date.UTC(2026, 0, 1), 100, 110, 90, 105]]);
      }
      return jsonResponse([{ time: Date.UTC(2026, 0, 2), open: 1, high: 2, low: 0.5, close: 1.5 }]);
    }) as typeof fetch;
    const hub = new CandleHub({ fetchImpl, env: { COINGECKO_API_KEY: KEY }, phoenixBase: "https://perp-api.phoenix.trade", now: () => Date.UTC(2026, 0, 3) });
    const series = await hub.get("BTC", "1h", Date.UTC(2026, 0, 1), Date.UTC(2026, 0, 3));
    expect(series.sources).toContain("coingecko");
    expect(series.sources).toContain("phoenix");
    expect(series.attribution).toBe("Data by Coingecko API");
    expect(series.candles.map((c) => c.close)).toEqual([105, 1.5]);
    expect(JSON.stringify(series)).not.toContain(KEY);
    expect(seen.some((s) => s.url.includes("pro-api.coingecko.com") && s.header === KEY)).toBe(true);
    expect(seen.some((s) => s.url.includes("/v1/candles/BTC") && s.url.includes("timeframe=1h"))).toBe(true);
  });

  it("falls back to Phoenix when no key is set and never calls CoinGecko for FX", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      if (url.includes("pro-api.coingecko.com")) return jsonResponse({ error: "should not be called" }, 500);
      return jsonResponse([{ time: 10, open: 1, high: 1, low: 1, close: 1.1 }]);
    }) as typeof fetch;
    const hub = new CandleHub({ fetchImpl, env: {}, phoenixBase: "https://perp-api.phoenix.trade", now: () => 7_200_000 });
    const btc = await hub.get("BTC", "1h", -86_400_000, 7_200_000);
    expect(btc.attribution).toBeUndefined();
    expect(btc.sources).toEqual(["phoenix"]);
    expect(btc.note).toMatch(/not configured/);
    const fx = await hub.get("EURUSD", "1h", 0, 20);
    expect(fx.sources).toEqual(["phoenix"]);
    expect(urls.some((u) => u.includes("pro-api.coingecko.com"))).toBe(false);
    expect(urls.every((u) => u.includes("perp-api.phoenix.trade"))).toBe(true);
  });

  it("clamps a future end to now before asking CoinGecko, so a range ending today still gets history", async () => {
    const now = Date.UTC(2026, 11, 2, 9, 30);
    const cgUrls: string[] = [];
    const fetchImpl = (async (url: string) => {
      if (url.includes("pro-api.coingecko.com")) {
        cgUrls.push(url);
        const to = Number(new URL(url).searchParams.get("to")) * 1000;
        if (to > now) return jsonResponse({ error: "to is in the future" }, 400);
        return jsonResponse([[Date.UTC(2026, 10, 20), 100, 110, 90, 105]]);
      }
      return jsonResponse([{ time: Date.UTC(2026, 11, 1), open: 1, high: 2, low: 0.5, close: 1.5 }, { time: Date.UTC(2026, 11, 2), open: 1, high: 2, low: 0.5, close: 1.6 }]);
    }) as typeof fetch;
    const hub = new CandleHub({ fetchImpl, env: { COINGECKO_API_KEY: KEY }, phoenixBase: "https://perp-api.phoenix.trade", now: () => now });
    const series = await hub.get("BTC", "1d", Date.UTC(2026, 10, 18), Date.UTC(2026, 11, 2, 23, 59, 59));
    expect(cgUrls.length).toBeGreaterThan(0);
    expect(cgUrls.every((u) => Number(new URL(u).searchParams.get("to")) * 1000 <= now)).toBe(true);
    expect(series.note).toBeUndefined();
    expect(series.sources).toContain("coingecko");
    expect(series.attribution).toBe("Data by Coingecko API");
    expect(series.candles.map((c) => c.close)).toEqual([105, 1.5, 1.6]);
  });

  it("keeps start <= end when the whole range is in the future", async () => {
    const now = Date.UTC(2026, 11, 2, 9, 30);
    const fetchImpl = (async () => jsonResponse([])) as typeof fetch;
    const hub = new CandleHub({ fetchImpl, env: {}, phoenixBase: "https://perp-api.phoenix.trade", now: () => now });
    const series = await hub.get("EURUSD", "1h", now + 86_400_000, now + 2 * 86_400_000);
    expect(series.candles).toEqual([]);
  });

  it("does not call CoinGecko or show a notice when Phoenix covers the window", async () => {
    const now = Date.UTC(2026, 11, 2, 9, 30);
    const cgUrls: string[] = [];
    const bars = [] as { time: number; open: number; high: number; low: number; close: number }[];
    for (let t = Date.UTC(2026, 11, 1); t <= Date.UTC(2026, 11, 2, 9); t += 3_600_000) bars.push({ time: t, open: 1, high: 2, low: 0.5, close: 1.5 });
    const fetchImpl = (async (url: string) => {
      if (url.includes("pro-api.coingecko.com")) {
        cgUrls.push(url);
        return jsonResponse({ error: "down" }, 500);
      }
      return jsonResponse(bars);
    }) as typeof fetch;
    const hub = new CandleHub({ fetchImpl, env: { COINGECKO_API_KEY: KEY }, phoenixBase: "https://perp-api.phoenix.trade", now: () => now });
    const series = await hub.get("BTC", "1h", Date.UTC(2026, 11, 1), Date.UTC(2026, 11, 2, 23, 59, 59));
    expect(cgUrls).toEqual([]);
    expect(series.note).toBeUndefined();
    expect(series.attribution).toBeUndefined();
    expect(series.sources).toEqual(["phoenix"]);
  });

  it("shows the CoinGecko notice only when Phoenix has a gap and CoinGecko fails", async () => {
    const now = Date.UTC(2026, 11, 2, 9, 30);
    const fetchImpl = (async (url: string) => {
      if (url.includes("pro-api.coingecko.com")) return jsonResponse({ error: "down" }, 500);
      return jsonResponse([{ time: Date.UTC(2026, 11, 2), open: 1, high: 2, low: 0.5, close: 1.5 }]);
    }) as typeof fetch;
    const hub = new CandleHub({ fetchImpl, env: { COINGECKO_API_KEY: KEY }, phoenixBase: "https://perp-api.phoenix.trade", now: () => now });
    const series = await hub.get("BTC", "1d", Date.UTC(2026, 10, 1), Date.UTC(2026, 11, 2, 23, 59, 59));
    expect(series.note).toMatch(/CoinGecko history was unavailable/);
    expect(series.attribution).toBeUndefined();
    expect(JSON.stringify(series)).not.toContain(KEY);
  });

  it("treats Phoenix's flat zero-volume bars before listing as a gap and fills them from CoinGecko", async () => {
    const now = Date.UTC(2026, 11, 2, 9, 30);
    const D = 86_400_000;
    const t0 = Date.UTC(2026, 10, 28);
    const pad = (t: number) => ({ time: t, open: 50, high: 50, low: 50, close: 50, volume: 0 });
    const real = (t: number, c: number) => ({ time: t, open: 50, high: 60, low: 40, close: c, volume: 3 });
    const fetchImpl = (async (url: string) => {
      if (url.includes("pro-api.coingecko.com")) return jsonResponse([[t0, 1, 2, 0.5, 11], [t0 + D, 1, 2, 0.5, 12], [t0 + 2 * D, 1, 2, 0.5, 13]]);
      return jsonResponse([pad(t0), pad(t0 + D), real(t0 + 2 * D, 55), real(t0 + 3 * D, 56), real(t0 + 4 * D, 57)]);
    }) as typeof fetch;
    const hub = new CandleHub({ fetchImpl, env: { COINGECKO_API_KEY: KEY }, phoenixBase: "https://perp-api.phoenix.trade", now: () => now });
    const series = await hub.get("BTC", "1d", t0, Date.UTC(2026, 11, 2, 23, 59, 59));
    expect(series.candles.map((c) => c.close)).toEqual([11, 12, 55, 56, 57]);
    expect(series.attribution).toBe("Data by Coingecko API");
    expect(series.note).toBeUndefined();
  });

  it("caches CoinGecko bars so a repeated deep window does not call the API again", async () => {
    let cgCalls = 0;
    const now = Date.UTC(2026, 11, 2, 9, 30);
    const fetchImpl = (async (url: string) => {
      if (url.includes("pro-api.coingecko.com")) {
        cgCalls++;
        return jsonResponse([[Date.UTC(2026, 10, 20), 100, 110, 90, 105]]);
      }
      return jsonResponse([{ time: Date.UTC(2026, 11, 2), open: 1, high: 2, low: 0.5, close: 1.5, volume: 2 }]);
    }) as typeof fetch;
    const hub = new CandleHub({ fetchImpl, env: { COINGECKO_API_KEY: KEY }, phoenixBase: "https://perp-api.phoenix.trade", now: () => now });
    await hub.get("BTC", "1d", Date.UTC(2026, 10, 1), now);
    const first = cgCalls;
    expect(first).toBeGreaterThan(0);
    await hub.get("BTC", "1d", Date.UTC(2026, 10, 1), now);
    expect(cgCalls).toBe(first);
  });

  it("does not put the key in a CoinGecko error", async () => {
    const fetchImpl = (async () => jsonResponse({ error: "no" }, 429)) as typeof fetch;
    await expect(fetchCoingeckoBars({ symbol: "BTC", timeframe: "1h", start: 0, end: 3_600_000, key: KEY, fetchImpl })).rejects.toThrow(/coingecko_http_429/);
  });
});

describe("trading API", () => {
  const market = () => new ReplayProvider(loadRecordedMarkets());

  function build(opts: { auth?: boolean; limits?: ConstructorParameters<typeof import("../src/trading/limits.js").KeyGovernor>[0] } = {}) {
    const store = new MemoryTradingStore();
    const challenges = new ChallengeService({ market: market(), now: () => Date.now() });
    const trading = new TradingService({ store, market: market(), challenges, now: () => Date.now(), candles: stubCandles() });
    const auth = opts.auth ? new AuthService({ store: new InMemoryAuthStore(), domain: "garuda" }) : undefined;
    const app = buildApp({ service: challenges, auth, trading, tradingLimits: opts.limits, rateLimits: false });
    return { app, store, trading, challenges };
  }

  it("hashes the secret, enforces scopes, and shows the secret once", async () => {
    const { app, store } = build();
    const w = newWallet();
    const made = await createKey(app, w, { mode: "sandbox", scopes: ["read", "trade"], accountId: "sandbox" });
    expect(made.secret.startsWith("gks_")).toBe(true);
    const saved = await store.getKey(made.id);
    expect(saved?.secretHash).toBe(hashSecret(made.secret));
    expect(saved?.secretHash).not.toBe(made.secret);
    expect(JSON.stringify(saved)).not.toContain(made.secret);
    const self = await app.inject({ method: "GET", url: "/api/v1/keys/self", headers: bearer(made.secret) });
    expect(self.statusCode).toBe(200);
    expect(self.json()).toMatchObject({ id: made.id, mode: "sandbox", scopes: ["read", "trade"] });
    const readOnly = await createKey(app, w, { mode: "sandbox", scopes: ["read"], accountId: made.accountId, name: "Read" });
    const denied = await app.inject({ method: "POST", url: "/api/v1/orders", headers: bearer(readOnly.secret), payload: { symbol: "SOL", side: "buy", size: 1, type: "market" } });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error).toBe("insufficient_scope");
  });

  it("rate limits reads and pauses writes after a reject storm", async () => {
    const { app } = build({ limits: { readsPerMin: 2, candlesPerMin: 30, sandboxWritesPerMin: 30, connectedWritesPerMin: 20, backtestsPerMin: 8, rejectStorm: 2, rejectWindowMs: 600_000, rejectPauseMs: 900_000 } });
    const w = newWallet();
    const made = await createKey(app, w, { mode: "sandbox", scopes: ["trade"], accountId: "sandbox" });
    const headers = bearer(made.secret);
    expect((await app.inject({ method: "GET", url: "/api/v1/keys/self", headers })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/v1/keys/self", headers })).statusCode).toBe(200);
    const limited = await app.inject({ method: "GET", url: "/api/v1/keys/self", headers });
    expect(limited.statusCode).toBe(429);
    expect(limited.headers["retry-after"]).toBeTruthy();
    expect(limited.headers["x-ratelimit-limit"]).toBe("2");
    const bad = { symbol: "NOPE", side: "buy", size: 1, type: "market" };
    expect((await app.inject({ method: "POST", url: "/v1/orders", headers, payload: bad })).statusCode).toBe(422);
    expect((await app.inject({ method: "POST", url: "/v1/orders", headers, payload: bad })).statusCode).toBe(422);
    const paused = await app.inject({ method: "POST", url: "/v1/orders", headers, payload: bad });
    expect(paused.statusCode).toBe(429);
    expect(paused.json().error).toBe("too_many_failed_requests");
  });

  it("refuses a client fill price", async () => {
    const { app } = build();
    const w = newWallet();
    const made = await createKey(app, w, { mode: "sandbox", scopes: ["trade"], accountId: "sandbox" });
    const res = await app.inject({ method: "POST", url: "/api/v1/orders", headers: bearer(made.secret), payload: { symbol: "SOL", side: "buy", size: 1, type: "market", fillPrice: 10 } });
    expect(res.statusCode).toBe(400);
  });

  it("lists MCP tools", async () => {
    const { app } = build();
    const init = await app.inject({ method: "POST", url: "/api/mcp", payload: { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "0" } } } });
    expect(init.statusCode).toBe(200);
    expect(init.json().result.serverInfo.name).toBe("garuda");
    const list = await app.inject({ method: "POST", url: "/mcp", payload: { jsonrpc: "2.0", id: 2, method: "tools/list" } });
    const names = list.json().result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(expect.arrayContaining(["get_rules", "get_markets", "get_candles", "run_backtest", "get_backtest", "get_account", "place_order", "cancel_order", "flatten"]));
  });

  it("does not let a connected key bind another wallet or a funded account", async () => {
    const { app, store, challenges } = build({ auth: true });
    const a = newWallet();
    const b = newWallet();
    const tokenA = await signIn(app, a);
    const tokenB = await signIn(app, b);
    const ca = await app.inject({ method: "POST", url: "/challenges", headers: bearer(tokenA), payload: { tier: "squire" } });
    const cb = await app.inject({ method: "POST", url: "/challenges", headers: bearer(tokenB), payload: { tier: "knight" } });
    expect(ca.statusCode).toBe(201);
    const other = await createKey(app, a, { mode: "connected", scopes: ["trade"], accountId: cb.json().id, token: tokenA });
    expect(other.status).toBe(403);
    expect(other.body.error).toBe("not_owner");
    const funded = await app.inject({ method: "POST", url: "/challenges", headers: bearer(tokenA), payload: { tier: "squire", stage: "funded" } });
    expect(funded.statusCode).toBe(201);
    const refused = await createKey(app, a, { mode: "connected", scopes: ["trade"], accountId: funded.json().id, token: tokenA });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe("funded_api_disabled");

    const material = newKeyMaterial();
    await store.saveKey({
      id: material.id,
      secretHash: material.secretHash,
      wallet: a.address,
      name: "bypass",
      mode: "connected",
      scopes: ["trade"],
      accountId: funded.json().id,
      createdAt: Date.now(),
    });
    const order = await app.inject({ method: "POST", url: "/api/v1/orders", headers: bearer(material.secret), payload: { symbol: "SOL", side: "buy", size: 1, type: "market" } });
    expect(order.statusCode).toBe(403);
    expect(order.json().error).toBe("funded_api_disabled");
    expect((await challenges.getState(funded.json().id, { refresh: false })).positions).toHaveLength(0);
  });

  it("places a challenge order only on the bound evaluation and logs the key", async () => {
    const { app, store } = build({ auth: true });
    const a = newWallet();
    const token = await signIn(app, a);
    const created = await app.inject({ method: "POST", url: "/challenges", headers: bearer(token), payload: { tier: "squire" } });
    const made = await createKey(app, a, { mode: "connected", scopes: ["read", "trade"], accountId: created.json().id, token });
    expect(made.status).toBe(200);
    const order = await app.inject({ method: "POST", url: "/api/v1/orders", headers: { ...bearer(made.secret), "idempotency-key": "once" }, payload: { symbol: "SOL", side: "buy", size: 1, type: "market" } });
    expect(order.statusCode).toBe(201);
    expect(order.json().accepted).toBe(true);
    const again = await app.inject({ method: "POST", url: "/api/v1/orders", headers: { ...bearer(made.secret), "idempotency-key": "once" }, payload: { symbol: "SOL", side: "buy", size: 1, type: "market" } });
    expect(again.statusCode).toBe(201);
    const log = await store.orderLogFor(made.id);
    expect(log.some((row) => row.action === "place" && row.keyId === made.id)).toBe(true);
    const state = await app.inject({ method: "GET", url: `/challenges/${created.json().id}`, headers: bearer(token) });
    expect(state.json().positions).toHaveLength(1);
  });

  it("stores a round-trip key in Postgres", async () => {
    const t = await createTestDb();
    try {
      const pg = new PgTradingStore(t.db);
      const material = newKeyMaterial();
      await pg.saveKey({ id: material.id, secretHash: material.secretHash, wallet: "wallet", name: "n", mode: "sandbox", scopes: ["read"], accountId: "sbx", createdAt: 1 });
      const got = await pg.getKeyByHash(material.secretHash);
      expect(got?.id).toBe(material.id);
      expect(got?.secretHash).not.toContain("gks_");
    } finally {
      await t.close();
    }
  });
});

describe("recorder", () => {
  it("stores trades and top of book and drops rows outside retention", async () => {
    const store = new MemoryTradingStore();
    let push: (tick: { id: string; symbol: string; kind: "trade" | "book"; ts: number; price?: number; bid?: number; ask?: number }) => void = () => undefined;
    const source: RecorderTickSource = {
      async start(_symbols, onTick) {
        push = onTick;
        return () => undefined;
      },
    };
    const now = 1_000_000;
    const rec = new TickRecorder({ store, symbols: ["BTC"], source, retentionMs: 1_000, maxRows: 10, now: () => now, flushEveryMs: 60_000 });
    await rec.start();
    push({ id: "old", symbol: "BTC", kind: "trade", ts: now - 5_000, price: 1 });
    push({ id: "new", symbol: "BTC", kind: "book", ts: now, bid: 2, ask: 3, price: 2.5 });
    await rec.flush();
    await rec.prune();
    const rows = await store.ticksFor("BTC");
    expect(rows.map((r) => r.id)).toEqual(["new"]);
    await rec.close();
  });
});

function stubCandles() {
  return {
    async get() {
      return { symbol: "SOL", timeframe: "1h" as const, candles: [{ time: Date.UTC(2026, 0, 1), open: 100, high: 101, low: 99, close: 100 }], sources: ["phoenix" as const], fetchedAt: 0 };
    },
  } as unknown as ConstructorParameters<typeof TradingService>[0]["candles"];
}

async function createKey(app: FastifyInstance, w: ReturnType<typeof newWallet>, opts: { mode: "sandbox" | "connected"; scopes: ("read" | "trade")[]; accountId: string; name?: string; token?: string }) {
  const timestamp = Date.now();
  const name = opts.name ?? "Key";
  const message = ["Garuda API key", `wallet: ${w.address}`, `name: ${name}`, `mode: ${opts.mode}`, `scopes: ${[...opts.scopes].sort().join(",")}`, `account: ${opts.accountId}`, "caps: none", `timestamp: ${timestamp}`].join("\n");
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/keys",
    headers: opts.token ? bearer(opts.token) : {},
    payload: { wallet: w.address, name, mode: opts.mode, scopes: opts.scopes, accountId: opts.accountId, timestamp, signature: w.signMessage(message) },
  });
  const body = res.json();
  return { status: res.statusCode, body, secret: body.secret as string, id: body.id as string, accountId: body.accountId as string };
}
