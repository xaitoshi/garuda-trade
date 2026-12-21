import { isPolymarketEvalSymbol, normalizePolymarketSymbol } from "./compute.js";
import type { CandleTimeframe, MarketDataProvider, MarketInfo, MarketSnapshot } from "./types.js";

export interface CompositeMarketDataOptions {
  phoenix: MarketDataProvider;
  polymarket: MarketDataProvider;
}

/**
 * Routes Phoenix symbols to the Phoenix provider and Polymarket eval symbols (Compute, Pre-IPO) to Polymarket.
 * A failure on one venue does not change how the other venue is read.
 */
export class CompositeMarketDataProvider implements MarketDataProvider {
  readonly name: string;
  candles?: MarketDataProvider["candles"];
  recentTrades?: MarketDataProvider["recentTrades"];

  constructor(private readonly opts: CompositeMarketDataOptions) {
    this.name = `${opts.phoenix.name}+${opts.polymarket.name}`;
    if (opts.phoenix.candles || opts.polymarket.candles) {
      this.candles = async (symbol, timeframe, limit) => {
        const p = this.pick(symbol);
        if (!p.candles) return { candles: [], source: "synthetic" };
        return p.candles(symbol, timeframe, limit);
      };
    }
    if (opts.phoenix.recentTrades || opts.polymarket.recentTrades) {
      this.recentTrades = async (symbol, limit) => {
        const p = this.pick(symbol);
        if (!p.recentTrades) return { trades: [], source: "synthetic" };
        return p.recentTrades(symbol, limit);
      };
    }
  }

  private pick(symbol: string): MarketDataProvider {
    return isPolymarketEvalSymbol(symbol) ? this.opts.polymarket : this.opts.phoenix;
  }

  snapshot(symbol: string): Promise<MarketSnapshot> {
    return this.pick(symbol).snapshot(isPolymarketEvalSymbol(symbol) ? normalizePolymarketSymbol(symbol) : symbol);
  }

  async listMarkets(): Promise<MarketInfo[]> {
    const [a, b] = await Promise.all([
      this.opts.phoenix.listMarkets().catch(() => [] as MarketInfo[]),
      this.opts.polymarket.listMarkets().catch(() => [] as MarketInfo[]),
    ]);
    return [...a, ...b];
  }

  async ping(): Promise<boolean> {
    const [phoenix, poly] = await Promise.all([this.opts.phoenix.ping(), this.opts.polymarket.ping()]);
    return phoenix || poly;
  }

  async close(): Promise<void> {
    await Promise.all([this.opts.phoenix.close(), this.opts.polymarket.close()]);
  }

  invalidate(symbol: string): void {
    this.pick(symbol).invalidate?.(symbol);
  }

  candlesRange(symbol: string, timeframe: CandleTimeframe | "1m" | "30m", start: number, end: number) {
    const p = this.pick(symbol) as MarketDataProvider & {
      candlesRange?: (s: string, tf: CandleTimeframe | "1m" | "30m", start: number, end: number) => Promise<unknown>;
    };
    return p.candlesRange?.(symbol, timeframe, start, end);
  }
}

export interface OpenMarketDataOptions {
  phoenix?: MarketDataProvider;
  polymarket?: MarketDataProvider;
  phoenixFallback?: MarketDataProvider;
  polymarketFallback?: MarketDataProvider;
}

/**
 * Live Phoenix + live Polymarket, each falling back on its own recorded books.
 * Phoenix being down does not move compute onto Phoenix replay, and the reverse is also true.
 */
export async function openCompositeMarketData(opts: OpenMarketDataOptions & { phoenix: MarketDataProvider; polymarket: MarketDataProvider }): Promise<MarketDataProvider> {
  let phoenix = opts.phoenix;
  if (!(await phoenix.ping()) && opts.phoenixFallback) phoenix = opts.phoenixFallback;
  let polymarket = opts.polymarket;
  if (!(await polymarket.ping()) && opts.polymarketFallback) polymarket = opts.polymarketFallback;
  return new CompositeMarketDataProvider({ phoenix, polymarket });
}
