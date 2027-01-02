import { createPublicClient, PerpsKlineInterval, type PerpsBook, type PerpsCandle, type PerpsInstrument, type PerpsPublicTrade, type PerpsTicker } from "@polymarket/client";
import type { L2Book, Level } from "@garuda/sim-engine";
import { POLYMARKET_EVAL_INSTRUMENTS, isComputeSymbol, normalizeComputeSymbol, polymarketInstrument } from "./compute.js";
import { TIMEFRAME_MS, type Candle, type CandleTimeframe, type MarketDataProvider, type MarketInfo, type MarketSnapshot, type MarketTrade } from "./types.js";

export const POLYMARKET_PERPS_API = "https://api.perpetuals.polymarket.com";

/** 30m has no interval of its own: candlesRange joins two 15m bars. */
const INTERVAL: Record<Exclude<CandleTimeframe, "30m">, string> = {
  "1m": PerpsKlineInterval.OneMinute,
  "5m": PerpsKlineInterval.FiveMinutes,
  "15m": PerpsKlineInterval.FifteenMinutes,
  "1h": PerpsKlineInterval.OneHour,
  "4h": PerpsKlineInterval.FourHours,
  "1d": PerpsKlineInterval.OneDay,
};

/** Minimal public-client surface the provider needs. Tests inject a fake. */
export interface PolymarketPublicClient {
  fetchPerpsInstruments(request?: { instrumentId?: number }): Promise<PerpsInstrument[]>;
  fetchPerpsTicker(request: { instrumentId: number }): Promise<PerpsTicker>;
  fetchPerpsBook(request: { instrumentId: number; depth?: 10 | 100 | 500 | 1000 }): Promise<PerpsBook>;
  listPerpsCandles(request: { instrumentId: number; interval: string; start?: number; end?: number }): {
    firstPage(): Promise<{ items: PerpsCandle[] }>;
    [Symbol.asyncIterator]?: () => AsyncIterator<PerpsCandle[] | { items: PerpsCandle[] }>;
  };
  listPerpsTrades(request: { instrumentId: number; start?: number; end?: number }): {
    firstPage(): Promise<{ items: PerpsPublicTrade[] }>;
  };
}

export interface PolymarketProviderOptions {
  client?: PolymarketPublicClient;
  apiUrl?: string;
  now?: () => number;
  maxLevels?: number;
  instrumentsTtlMs?: number;
  /** How old a last-good snapshot may be and still be served after a transient read failure. */
  lastGoodMs?: number;
}

function num(x: unknown): number {
  const n = typeof x === "number" ? x : Number(x);
  return n;
}

function levels(xs: { price: unknown; quantity: unknown }[] | undefined, max: number): Level[] {
  return (xs ?? [])
    .slice(0, max)
    .map((l) => [num(l.price), num(l.quantity)] as const)
    .filter(([p, q]) => Number.isFinite(p) && Number.isFinite(q) && p > 0 && q > 0);
}

function pageItems<T>(page: { items?: T[] } | T[]): T[] {
  return Array.isArray(page) ? page : (page.items ?? []);
}

/**
 * Read-only Polymarket Perps data for evaluation-only Compute and Pre-IPO markets.
 * Uses the official `@polymarket/client` public client. No keys, no orders.
 */
export class PolymarketPerpsProvider implements MarketDataProvider {
  readonly name = "polymarket-perps";
  private readonly client: PolymarketPublicClient;
  private readonly now: () => number;
  private readonly maxLevels: number;
  private readonly ttl: number;
  private readonly lastGoodMs: number;
  private instruments?: { at: number; byId: Map<number, PerpsInstrument> };
  private readonly lastGood = new Map<string, MarketSnapshot>();

  constructor(opts: PolymarketProviderOptions = {}) {
    this.client = opts.client ?? (createPublicClient() as unknown as PolymarketPublicClient);
    this.now = opts.now ?? Date.now;
    this.maxLevels = opts.maxLevels ?? 100;
    this.ttl = opts.instrumentsTtlMs ?? 60_000;
    this.lastGoodMs = opts.lastGoodMs ?? 15_000;
  }

  private async instrumentMap(): Promise<Map<number, PerpsInstrument>> {
    const t = this.now();
    if (this.instruments && t - this.instruments.at < this.ttl) return this.instruments.byId;
    const list = await this.client.fetchPerpsInstruments();
    const byId = new Map(list.map((m) => [Number(m.id), m]));
    this.instruments = { at: t, byId };
    return byId;
  }

  private tradable(inst: PerpsInstrument | undefined): { tradable: boolean; reason?: string } {
    if (!inst) return { tradable: false, reason: "unknown_market" };
    if (inst.closeOnly) return { tradable: false, reason: "close_only" };
    const opens = (inst as { opensAt?: number | null }).opensAt;
    if (typeof opens === "number" && opens > this.now()) return { tradable: false, reason: "not_open" };
    return { tradable: true };
  }

  async snapshot(symbolIn: string): Promise<MarketSnapshot> {
    const symbol = normalizeComputeSymbol(symbolIn);
    const spec = polymarketInstrument(symbol);
    if (!spec) throw new Error(`polymarket: ${symbolIn} is not a Garuda Polymarket eval market`);
    try {
      const [book, ticker, instruments] = await Promise.all([
        this.client.fetchPerpsBook({ instrumentId: spec.instrumentId, depth: 100 }),
        this.client.fetchPerpsTicker({ instrumentId: spec.instrumentId }),
        this.instrumentMap().catch(() => this.instruments?.byId ?? new Map<number, PerpsInstrument>()),
      ]);
      const fetchedAt = this.now();
      const bids = levels(book.bids, this.maxLevels);
      const asks = levels(book.asks, this.maxLevels);
      const bestBid = bids[0]?.[0];
      const bestAsk = asks[0]?.[0];
      const mid = bestBid !== undefined && bestAsk !== undefined ? (bestBid + bestAsk) / 2 : undefined;
      const markPrice = num(ticker.markPrice ?? ticker.midPrice ?? mid);
      if (!(markPrice > 0) || bids.length === 0 || asks.length === 0) throw new Error(`polymarket: empty book for ${symbol}`);
      const st = this.tradable(instruments.get(spec.instrumentId));
      const snap: MarketSnapshot = {
        symbol,
        book: { symbol, bids, asks, ts: fetchedAt, ...(book.timestamp ? { exchangeTs: Number(book.timestamp) } : {}) } satisfies L2Book,
        markPrice,
        fundingRateHourly: num(ticker.fundingRate ?? 0),
        tradable: st.tradable,
        tradableReason: st.reason,
        fetchedAt,
        source: "polymarket-perps",
        slot: Number(book.sequence) || undefined,
      };
      this.lastGood.set(symbol, snap);
      return snap;
    } catch (err) {
      const prev = this.lastGood.get(symbol);
      if (prev && this.now() - prev.fetchedAt <= this.lastGoodMs) return prev;
      throw err;
    }
  }

  async listMarkets(): Promise<MarketInfo[]> {
    let instruments = new Map<number, PerpsInstrument>();
    try {
      instruments = await this.instrumentMap();
    } catch {
      instruments = this.instruments?.byId ?? new Map();
    }
    return POLYMARKET_EVAL_INSTRUMENTS.map((spec) => {
      const inst = instruments.get(spec.instrumentId);
      const st = this.tradable(inst);
      return {
        symbol: spec.symbol,
        status: st.tradable ? "active" : (st.reason ?? "unknown"),
        isolatedOnly: inst?.isolatedOnly,
        tradable: inst ? st.tradable : true,
      };
    });
  }

  async candles(symbolIn: string, timeframe: CandleTimeframe, limit: number) {
    const symbol = normalizeComputeSymbol(symbolIn);
    const spec = polymarketInstrument(symbol);
    if (!spec) throw new Error(`polymarket: ${symbolIn} is not a Garuda Polymarket eval market`);
    const end = this.now();
    const start = end - TIMEFRAME_MS[timeframe] * Math.max(limit, 1);
    const candles = await this.candlesRange(symbol, timeframe, start, end);
    return { candles: candles.slice(-limit), source: "polymarket-perps" as const };
  }

  async candlesRange(symbolIn: string, timeframe: CandleTimeframe | "1m" | "30m", start: number, end: number): Promise<Candle[]> {
    const symbol = normalizeComputeSymbol(symbolIn);
    const spec = polymarketInstrument(symbol);
    if (!spec) throw new Error(`polymarket: ${symbolIn} is not a Garuda Polymarket eval market`);
    if (timeframe === "30m") {
      const raw = await this.candlesRange(symbol, "15m", start, end);
      return aggregate(raw, 1_800_000);
    }
    const interval = INTERVAL[timeframe];
    const pager = this.client.listPerpsCandles({ instrumentId: spec.instrumentId, interval, start, end });
    const rows: PerpsCandle[] = [];
    if (pager[Symbol.asyncIterator]) {
      for await (const page of pager as AsyncIterable<PerpsCandle[] | { items: PerpsCandle[] }>) rows.push(...pageItems(page));
    } else {
      rows.push(...pageItems(await pager.firstPage()));
    }
    return rows
      .map((c) => ({
        time: Number(c.timestamp),
        open: num(c.open),
        high: num(c.high),
        low: num(c.low),
        close: num(c.close),
        volume: num(c.volume ?? 0),
      }))
      .filter((c) => Number.isFinite(c.time) && Number.isFinite(c.close))
      .sort((a, b) => a.time - b.time);
  }

  async recentTrades(symbolIn: string, limit: number) {
    const symbol = normalizeComputeSymbol(symbolIn);
    const spec = polymarketInstrument(symbol);
    if (!spec) throw new Error(`polymarket: ${symbolIn} is not a Garuda Polymarket eval market`);
    const page = await this.client.listPerpsTrades({ instrumentId: spec.instrumentId }).firstPage();
    const trades: MarketTrade[] = pageItems(page)
      .map((t) => ({
        price: num(t.price),
        size: Math.abs(num(t.quantity)),
        time: Number(t.timestamp),
        side: t.side === "short" ? ("sell" as const) : ("buy" as const),
      }))
      .filter((t) => Number.isFinite(t.price) && Number.isFinite(t.size) && t.size > 0)
      .sort((a, b) => b.time - a.time)
      .slice(0, limit);
    return { trades, source: "polymarket-perps" as const };
  }

  async ping(): Promise<boolean> {
    try {
      const ticker = await this.client.fetchPerpsTicker({ instrumentId: 99 });
      return num(ticker.markPrice) > 0;
    } catch (e) {
      if (/\b429\b|rate.?limit/i.test(String((e as Error)?.message ?? e))) return true;
      return false;
    }
  }

  async close(): Promise<void> {
    this.lastGood.clear();
    this.instruments = undefined;
  }

  invalidate(symbol: string): void {
    this.lastGood.delete(normalizeComputeSymbol(symbol));
  }
}

function aggregate(bars: Candle[], bucketMs: number): Candle[] {
  const out: Candle[] = [];
  for (const b of bars) {
    const time = Math.floor(b.time / bucketMs) * bucketMs;
    const last = out[out.length - 1];
    if (!last || last.time !== time) out.push({ ...b, time });
    else {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
      last.volume += b.volume;
    }
  }
  return out;
}

export { isComputeSymbol, isPolymarketEvalSymbol } from "./compute.js";
