import { describe, expect, it } from "vitest";
import { CompositeMarketDataProvider, PolymarketPerpsProvider, ReplayProvider, isComputeSymbol, isPolymarketEvalSymbol, loadRecordedComputeMarkets, loadRecordedMarkets, loadRecordedPhoenixMarkets, loadRecordedPreIpoMarkets, type PolymarketPublicClient } from "../src/index.js";

function fakeClient(overrides: Partial<PolymarketPublicClient> = {}): PolymarketPublicClient {
  const instruments = [
    { id: 99, symbol: "H100-USD", closeOnly: false, isolatedOnly: false, maxLeverage: 3 },
    { id: 111, symbol: "H200-USD", closeOnly: false, isolatedOnly: false, maxLeverage: 3 },
    { id: 101, symbol: "B200-USD", closeOnly: false, isolatedOnly: false, maxLeverage: 3 },
    { id: 100, symbol: "B300-USD", closeOnly: false, isolatedOnly: false, maxLeverage: 3 },
  ];
  return {
    fetchPerpsInstruments: async () => instruments as never,
    fetchPerpsTicker: async ({ instrumentId }) =>
      ({
        instrumentId,
        symbol: "H100-USD",
        markPrice: "2.727",
        midPrice: "2.726",
        fundingRate: "0.000444",
      }) as never,
    fetchPerpsBook: async () =>
      ({
        instrumentId: 99,
        bids: [{ price: "2.726", quantity: "4000" }],
        asks: [{ price: "2.727", quantity: "4000" }],
        timestamp: 1,
        sequence: 7,
      }) as never,
    listPerpsCandles: () => ({
      firstPage: async () => ({ items: [{ timestamp: 1_700_000_000_000, open: "2.7", high: "2.8", low: "2.6", close: "2.72", volume: "10", trades: 2 }] as never }),
    }),
    listPerpsTrades: () => ({
      firstPage: async () => ({ items: [{ tradeId: 1, instrumentId: 99, side: "long", price: "2.725", quantity: "12.5", timestamp: 1_700_000_000_100 }] as never }),
    }),
    ...overrides,
  };
}

describe("compute symbol routing", () => {
  it("recognises the four GPU symbols and ignores Phoenix tickers", () => {
    expect(isComputeSymbol("H100")).toBe(true);
    expect(isComputeSymbol("h200-usd")).toBe(true);
    expect(isComputeSymbol("SOL")).toBe(false);
    expect(isComputeSymbol("GOLD")).toBe(false);
    expect(isPolymarketEvalSymbol("OPENAI-USD")).toBe(true);
    expect(isPolymarketEvalSymbol("ANT")).toBe(true);
    expect(isComputeSymbol("OPENAI")).toBe(false);
  });
});

describe("PolymarketPerpsProvider", () => {
  it("maps the SDK book, mark and fractional funding onto a Garuda snapshot", async () => {
    const p = new PolymarketPerpsProvider({ client: fakeClient(), now: () => 50 });
    const s = await p.snapshot("H100-USD");
    expect(s).toMatchObject({ symbol: "H100", markPrice: 2.727, fundingRateHourly: 0.000444, tradable: true, source: "polymarket-perps", slot: 7 });
    expect(s.book.bids[0]).toEqual([2.726, 4000]);
    expect(s.book.asks[0]).toEqual([2.727, 4000]);
  });

  it("maps candles and long/short trades", async () => {
    const p = new PolymarketPerpsProvider({ client: fakeClient(), now: () => 1_700_000_100_000 });
    const c = await p.candles("H100", "1h", 10);
    expect(c.source).toBe("polymarket-perps");
    expect(c.candles[0]).toMatchObject({ close: 2.72, volume: 10 });
    const t = await p.recentTrades("H100", 5);
    expect(t.trades[0]).toMatchObject({ price: 2.725, size: 12.5, side: "buy" });
  });

  it("serves the last good snapshot when a later read fails", async () => {
    let n = 0;
    const client = fakeClient({
      fetchPerpsBook: async () => {
        n++;
        if (n > 1) throw new Error("down");
        return { instrumentId: 99, bids: [{ price: "2.726", quantity: "4000" }], asks: [{ price: "2.727", quantity: "4000" }], timestamp: 1, sequence: 1 } as never;
      },
    });
    const p = new PolymarketPerpsProvider({ client, now: () => 100, lastGoodMs: 15_000 });
    const a = await p.snapshot("H100");
    const b = await p.snapshot("H100");
    expect(b.markPrice).toBe(a.markPrice);
  });
});

describe("CompositeMarketDataProvider", () => {
  it("sends SOL to Phoenix and H100 to Polymarket", async () => {
    const phoenix = new ReplayProvider(loadRecordedPhoenixMarkets());
    const poly = new PolymarketPerpsProvider({ client: fakeClient(), now: () => Date.now() });
    const c = new CompositeMarketDataProvider({ phoenix, polymarket: poly });
    const sol = await c.snapshot("SOL");
    const h100 = await c.snapshot("H100");
    expect(sol.source).toBe("replay");
    expect(sol.symbol).toBe("SOL");
    expect(h100.source).toBe("polymarket-perps");
    expect(h100.markPrice).toBe(2.727);
    const listed = await c.listMarkets();
    expect(listed.map((m) => m.symbol)).toEqual(expect.arrayContaining(["SOL", "H100", "B300"]));
  });

  it("keeps Phoenix snapshots working when Polymarket throws", async () => {
    const phoenix = new ReplayProvider(loadRecordedPhoenixMarkets());
    const poly = new PolymarketPerpsProvider({
      client: fakeClient({
        fetchPerpsBook: async () => {
          throw new Error("polymarket down");
        },
        fetchPerpsTicker: async () => {
          throw new Error("polymarket down");
        },
      }),
      lastGoodMs: 0,
    });
    const c = new CompositeMarketDataProvider({ phoenix, polymarket: poly });
    await expect(c.snapshot("H100")).rejects.toThrow(/polymarket down/);
    const sol = await c.snapshot("SOL");
    expect(sol.markPrice).toBeGreaterThan(0);
  });
});

describe("recorded compute fixtures", () => {
  it("ships a two-sided book for each GPU market", () => {
    const rec = loadRecordedComputeMarkets();
    expect(rec.map((r) => r.symbol).sort()).toEqual(["B200", "B300", "H100", "H200"]);
    for (const m of rec) {
      expect(m.bids[0]![0]).toBeLessThan(m.asks[0]![0]);
      expect(m.markPrice).toBeGreaterThan(1);
    }
    expect(loadRecordedMarkets().map((m) => m.symbol)).toEqual(expect.arrayContaining(["SOL", "H100", "OPENAI"]));
    expect(loadRecordedPreIpoMarkets().map((r) => r.symbol).sort()).toEqual(["ANT", "CBRS", "COGNITION", "DATABRICKS", "DEEPSEEK", "OPENAI", "PERPLEXITY", "UNITREE"]);
  });
});

describe.runIf(process.env.LIVE === "1")("PolymarketPerpsProvider (live)", () => {
  it("returns a real H100 book, mark and funding", async () => {
    const p = new PolymarketPerpsProvider();
    const s = await p.snapshot("H100");
    expect(s.source).toBe("polymarket-perps");
    expect(s.book.bids[0]![0]).toBeLessThan(s.book.asks[0]![0]);
    expect(s.markPrice).toBeGreaterThan(1);
    expect(Math.abs(s.fundingRateHourly)).toBeLessThan(0.01);
    await p.close();
  });
});
