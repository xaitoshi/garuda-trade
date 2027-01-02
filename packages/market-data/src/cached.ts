import type { CandleTimeframe, MarketDataProvider, MarketInfo, MarketSnapshot } from "./types.js";

export interface CachedProviderOptions {
  /** A snapshot younger than this is served as is. */
  snapshotTtlMs?: number;
  /** While a refresh is on its way, a snapshot up to this old is served instead of waiting. Never older for fills. */
  snapshotStaleMs?: number;
  candlesTtlMs?: number;
  candlesStaleMs?: number;
  tradesTtlMs?: number;
  tradesStaleMs?: number;
  pingTtlMs?: number;
  pingStaleMs?: number;
  now?: () => number;
}

/** Charts ask for 28, 200, 320... bars. One request for the next of these sizes answers them all. */
const CANDLE_SIZES = [500, 1_000, 2_000];

interface Entry<T> {
  at: number;
  value?: T;
  inflight?: Promise<T>;
}

/**
 * One upstream request per key at a time, shared by the risk worker and every HTTP caller, plus a short cache. The
 * upstream (Phoenix) rate-limits per IP and its SDK then pauses EVERY request for up to 30s: without this, a few open
 * terminals plus the worker could push the API into that pause and the chart and book would hang for a minute.
 * While a refresh is running, callers get the last good value (if it is fresh enough) instead of waiting on it.
 */
export class CachedProvider implements MarketDataProvider {
  private readonly snaps = new Map<string, Entry<MarketSnapshot>>();
  private readonly candleCache = new Map<string, Entry<Awaited<ReturnType<NonNullable<MarketDataProvider["candles"]>>>>>();
  private readonly tradeCache = new Map<string, Entry<Awaited<ReturnType<NonNullable<MarketDataProvider["recentTrades"]>>>>>();
  private readonly pings = new Map<string, Entry<boolean>>();
  private readonly o: Required<Omit<CachedProviderOptions, "now">>;
  private readonly now: () => number;
  candles?: MarketDataProvider["candles"];
  recentTrades?: MarketDataProvider["recentTrades"];

  constructor(
    private readonly inner: MarketDataProvider,
    opts: CachedProviderOptions = {},
  ) {
    this.o = {
      snapshotTtlMs: opts.snapshotTtlMs ?? 800,
      snapshotStaleMs: opts.snapshotStaleMs ?? 3_000,
      candlesTtlMs: opts.candlesTtlMs ?? 15_000,
      candlesStaleMs: opts.candlesStaleMs ?? 5 * 60_000,
      tradesTtlMs: opts.tradesTtlMs ?? 5_000,
      tradesStaleMs: opts.tradesStaleMs ?? 30_000,
      pingTtlMs: opts.pingTtlMs ?? 15_000,
      pingStaleMs: opts.pingStaleMs ?? 120_000,
    };
    this.now = opts.now ?? Date.now;
    if (inner.candles) {
      const f = inner.candles.bind(inner);
      this.candles = async (symbol: string, tf: CandleTimeframe, limit: number) => {
        const sizes = CANDLE_SIZES.filter((n) => n >= limit);
        const key = (n: number) => `${symbol}:${tf}:${n}`;
        // a longer answer that is already here (someone scrolled back) also covers a shorter one
        const ready = sizes.find((n) => {
          const e = this.candleCache.get(key(n));
          return e?.value !== undefined && this.now() - e.at < this.o.candlesStaleMs;
        });
        const size = ready ?? sizes[0] ?? limit;
        const r = await this.get(this.candleCache, key(size), () => f(symbol, tf, size), this.o.candlesTtlMs, this.o.candlesStaleMs);
        return r.candles.length > limit ? { ...r, candles: r.candles.slice(-limit) } : r;
      };
    }
    if (inner.recentTrades) {
      const f = inner.recentTrades.bind(inner);
      this.recentTrades = (symbol: string, limit: number) => this.get(this.tradeCache, `${symbol}:${limit}`, () => f(symbol, limit), this.o.tradesTtlMs, this.o.tradesStaleMs);
    }
  }

  get name(): string {
    return this.inner.name;
  }

  snapshot(symbol: string): Promise<MarketSnapshot> {
    return this.get(this.snaps, symbol, () => this.inner.snapshot(symbol), this.o.snapshotTtlMs, this.o.snapshotStaleMs);
  }

  listMarkets(): Promise<MarketInfo[]> {
    return this.inner.listMarkets();
  }

  /** Asks the exchanges at most every 15 s; the last answer is given at once while it is under two minutes old. */
  ping(): Promise<boolean> {
    return this.get(this.pings, "ping", () => this.inner.ping(), this.o.pingTtlMs, this.o.pingStaleMs);
  }

  close(): Promise<void> {
    return this.inner.close();
  }

  invalidate(symbol: string): void {
    this.snaps.delete(symbol);
    this.inner.invalidate?.(symbol);
  }

  candlesRange(symbol: string, timeframe: string, start: number, end: number) {
    const inner = this.inner as MarketDataProvider & { candlesRange?: (s: string, tf: string, start: number, end: number) => Promise<unknown> };
    return inner.candlesRange?.(symbol, timeframe, start, end);
  }

  private get<T>(map: Map<string, Entry<T>>, key: string, load: () => Promise<T>, ttl: number, stale: number): Promise<T> {
    const t = this.now();
    let e = map.get(key);
    if (!e) {
      e = { at: 0 };
      map.set(key, e);
    }
    const age = t - e.at;
    if (e.value !== undefined && age < ttl) return Promise.resolve(e.value);
    if (!e.inflight) {
      const entry = e;
      entry.inflight = load().then(
        (v) => {
          entry.value = v;
          entry.at = this.now();
          entry.inflight = undefined;
          return v;
        },
        (err) => {
          entry.inflight = undefined;
          throw err;
        },
      );
      // a background refresh that fails must not surface as an unhandled rejection
      entry.inflight.catch(() => {});
    }
    if (e.value !== undefined && age < stale) return Promise.resolve(e.value);
    return e.inflight!;
  }
}
