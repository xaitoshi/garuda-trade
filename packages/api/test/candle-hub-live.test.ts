import { describe, expect, it } from "vitest";
import { CandleHub } from "../src/trading/candles.js";
import { MemoryTradingStore } from "../src/trading/store.js";

const MIN = 60_000, TF = 5 * MIN;

function rig() {
  let t = Date.UTC(2026, 0, 3) + 1_234;
  const urls: URL[] = [], writes: string[] = [];
  let down = false;
  const store = new MemoryTradingStore();
  const put = store.putCache.bind(store);
  store.putCache = async (key: string, body: string, expiresAt: number) => (writes.push(key), put(key, body, expiresAt));
  const fetchImpl = (async (u: string) => {
    if (down) throw new Error("down");
    const url = new URL(u);
    urls.push(url);
    const bars = [];
    for (let at = Math.ceil(Number(url.searchParams.get("startTime")) / TF) * TF; at <= Number(url.searchParams.get("endTime")); at += TF) bars.push({ time: at, open: 1, high: 2, low: 1, close: 2, volume: 1 });
    return new Response(JSON.stringify(bars));
  }) as unknown as typeof fetch;
  const hub = new CandleHub({ fetchImpl, env: { COINGECKO_API_KEY: "k" }, phoenixBase: "https://phoenix.test", now: () => t, store });
  return { hub, urls, writes, tick: (ms: number) => (t += ms), now: () => t, down: (v: boolean) => (down = v) };
}

describe("CandleHub, windows that end now", () => {
  it("answers callers with different millisecond ranges from one request, each with its own range, and nothing goes to the database", async () => {
    const r = rig();
    const got = await Promise.all([0, 7, 333].map((d) => r.hub.get("BTC", "5m", r.now() - 2_000 * MIN + d, r.now() + d)));
    expect(r.urls).toHaveLength(1);
    for (const g of got) {
      expect(g.candles).toHaveLength(400);
      expect(g.candles[0]!.time).toBeGreaterThanOrEqual(r.now() - 2_000 * MIN);
      expect(g.sources).toEqual(["phoenix"]);
    }
    expect(r.writes).toEqual([]);
  });

  it("answers at once from a copy under a minute old while it fetches a new one, and never from an older one", async () => {
    const r = rig();
    const ask = () => r.hub.get("BTC", "5m", r.now() - 1_000 * MIN, r.now());
    await ask();
    r.tick(30_000);
    await ask();
    expect(r.urls).toHaveLength(2); // refreshed behind the answer
    await new Promise((ok) => setTimeout(ok, 5));
    r.tick(10 * MIN);
    const late = await ask();
    expect(r.urls).toHaveLength(3);
    expect(late.candles.at(-1)!.time).toBe(Math.floor(r.now() / TF) * TF);
  });

  it("keeps answering when a refresh fails, then says so, then recovers", async () => {
    const r = rig();
    const ask = () => r.hub.get("BTC", "5m", r.now() - 1_000 * MIN, r.now());
    await ask();
    r.down(true);
    r.tick(30_000);
    expect((await ask()).candles.length).toBeGreaterThan(0);
    await new Promise((ok) => setTimeout(ok, 5));
    r.tick(5 * MIN);
    expect((await ask()).candles).toEqual([]);
    r.down(false);
    expect((await ask()).candles.length).toBeGreaterThan(0);
  });

  it("still keeps windows of the past in the database", async () => {
    const r = rig();
    const end = r.now() - 3 * 86_400_000;
    const a = await r.hub.get("BTC", "5m", end - 1_000 * MIN, end);
    await r.hub.get("BTC", "5m", end - 1_000 * MIN, end);
    expect(a.candles).toHaveLength(200);
    expect(r.urls).toHaveLength(1);
    expect(r.writes.filter((k) => k.startsWith("phoenix:"))).toHaveLength(1);
  });
});
