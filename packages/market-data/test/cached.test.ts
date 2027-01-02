import { describe, expect, it } from "vitest";
import { CachedProvider } from "../src/cached.js";
import type { MarketDataProvider, MarketSnapshot } from "../src/types.js";

const snap = (n: number): MarketSnapshot => ({ symbol: "SOL", book: { symbol: "SOL", bids: [[n, 1]], asks: [[n + 1, 1]], ts: n }, markPrice: n, fundingRateHourly: 0, tradable: true, fetchedAt: n, source: "phoenix-live" });

function rig() {
  let t = 0;
  let calls = 0;
  let release: (() => void) | undefined;
  let hold = false;
  const inner: MarketDataProvider = {
    name: "fake",
    snapshot: async () => {
      calls++;
      const n = calls;
      if (hold) await new Promise<void>((ok) => (release = ok));
      return snap(n);
    },
    listMarkets: async () => [],
    candles: async () => {
      calls++;
      return { candles: [], source: "phoenix-live" };
    },
    ping: async () => true,
    close: async () => {},
  };
  const p = new CachedProvider(inner, { now: () => t });
  return { p, tick: (ms: number) => (t += ms), calls: () => calls, hold: (v: boolean) => (hold = v), release: () => release?.() };
}

describe("CachedProvider", () => {
  it("shares one upstream request between concurrent callers and caches it briefly", async () => {
    const r = rig();
    const [a, b] = await Promise.all([r.p.snapshot("SOL"), r.p.snapshot("SOL")]);
    expect(a).toBe(b);
    await r.p.snapshot("SOL");
    expect(r.calls()).toBe(1);
    r.tick(1000);
    await r.p.snapshot("SOL");
    expect(r.calls()).toBe(2);
  });

  it("serves the last value while a slow refresh runs, but waits once that value is too old", async () => {
    const r = rig();
    await r.p.snapshot("SOL");
    r.hold(true);
    r.tick(1500);
    const s = await r.p.snapshot("SOL"); // refresh started, last value served at once
    expect(s.markPrice).toBe(1);
    r.tick(5000);
    const late = r.p.snapshot("SOL"); // too old now: joins the refresh
    r.release();
    expect((await late).markPrice).toBe(2);
    expect(r.calls()).toBe(2);
  });

  it("caches candles per key", async () => {
    const r = rig();
    await r.p.candles!("SOL", "1h", 200);
    await r.p.candles!("SOL", "1h", 200);
    await r.p.candles!("SOL", "1h", 500); // the same request answers both lengths
    expect(r.calls()).toBe(1);
    await r.p.candles!("SOL", "1h", 900);
    await r.p.candles!("SOL", "4h", 200);
    expect(r.calls()).toBe(3);
  });

  it("gives each caller the number of newest bars it asked for", async () => {
    const bar = (time: number) => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 1 });
    const asked: number[] = [];
    const inner = {
      name: "fake", snapshot: async () => snap(1), listMarkets: async () => [], ping: async () => true, close: async () => {},
      candles: async (_s: string, _tf: string, limit: number) => (asked.push(limit), { candles: Array.from({ length: limit }, (_, i) => bar(i)), source: "phoenix-live" as const }),
    } as MarketDataProvider;
    const p = new CachedProvider(inner, { now: () => 0 });
    expect((await p.candles!("SOL", "1h", 1_500)).candles).toHaveLength(1_500);
    const few = (await p.candles!("SOL", "1h", 28)).candles;
    expect([few.length, few[0]!.time, few[27]!.time]).toEqual([28, 1_972, 1_999]);
    expect((await p.candles!("SOL", "1h", 4_000)).candles).toHaveLength(4_000);
    expect(asked).toEqual([2_000, 4_000]);
  });

  it("pings the exchanges once for everyone, and answers at once while it asks again", async () => {
    let t = 0, pings = 0, up = true;
    const inner = { name: "fake", snapshot: async () => snap(1), listMarkets: async () => [], close: async () => {}, ping: async () => (pings++, up) } as MarketDataProvider;
    const p = new CachedProvider(inner, { now: () => t });
    expect(await Promise.all([p.ping(), p.ping()])).toEqual([true, true]);
    expect(pings).toBe(1);
    up = false;
    t = 20_000;
    expect(await p.ping()).toBe(true); // the last answer, while the new one is on its way
    expect(await p.ping()).toBe(false);
    expect(pings).toBe(2);
    up = true;
    t = 200_000;
    expect(await p.ping()).toBe(true); // too old: waits
  });
});
