import { describe, expect, it } from "vitest";
import { StreamFirstProvider, type MarketDataProvider, type MarketSnapshot } from "../src/index.js";

const snap = (symbol: string, source: string): MarketSnapshot =>
  ({ symbol, book: { symbol, bids: [[99, 1]], asks: [[101, 1]], ts: 1 }, markPrice: 100, fundingRateHourly: 0, fetchedAt: 1, source }) as unknown as MarketSnapshot;

function fallback(): MarketDataProvider & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    name: "cache",
    snapshot: async (s: string) => { calls.push(s); return snap(s, "cache"); },
    listMarkets: async () => [],
    ping: async () => true,
    close: async () => undefined,
  };
}

describe("StreamFirstProvider", () => {
  it("answers Phoenix symbols from the stream without touching the cache", async () => {
    const fb = fallback();
    const p = new StreamFirstProvider({ stream: { streamSnapshot: async (s) => snap(s, "stream") }, fallback: fb, isStreamSymbol: () => true });
    expect((await p.snapshot("BTC")).source).toBe("stream");
    expect(fb.calls).toEqual([]);
    expect(p.streamed).toBe(1);
  });

  it("falls back to the cache when the stream book is not fit, or throws", async () => {
    const fb = fallback();
    let mode: "none" | "throw" = "none";
    const p = new StreamFirstProvider({
      stream: { streamSnapshot: async () => { if (mode === "throw") throw new Error("ws down"); return undefined; } },
      fallback: fb,
      isStreamSymbol: () => true,
    });
    expect((await p.snapshot("SOL")).source).toBe("cache");
    mode = "throw";
    expect((await p.snapshot("SOL")).source).toBe("cache");
    expect(p.fallbacks).toBe(2);
  });

  it("sends symbols the stream does not carry straight to the cache", async () => {
    const fb = fallback();
    let asked = 0;
    const p = new StreamFirstProvider({ stream: { streamSnapshot: async (s) => { asked++; return snap(s, "stream"); } }, fallback: fb, isStreamSymbol: (s) => s !== "H200" });
    expect((await p.snapshot("H200")).source).toBe("cache");
    expect(asked).toBe(0);
  });
});
