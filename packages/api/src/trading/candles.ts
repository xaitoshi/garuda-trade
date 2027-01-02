import type { CandleBar, Timeframe } from "./backtest.js";
import { TF_MS } from "./backtest.js";
import { CgBudget, coingeckoCoinId, coingeckoKey, fetchCoingeckoBars } from "./coingecko.js";
import { COINGECKO_ATTRIBUTION } from "./terms.js";
import type { TradingStore } from "./store.js";
import { isPolymarketEvalSymbol, type MarketDataProvider } from "@garuda/market-data";

export interface CandleSeries {
  symbol: string;
  timeframe: Timeframe;
  candles: CandleBar[];
  sources: ("phoenix" | "coingecko" | "polymarket")[];
  attribution?: string;
  note?: string;
  fetchedAt: number;
}

function phoenixUrl(base: string, symbol: string, timeframe: Timeframe, start: number, end: number): string {
  const u = new URL(`/v1/candles/${encodeURIComponent(symbol)}`, base.endsWith("/") ? base : `${base}/`);
  u.searchParams.set("timeframe", timeframe);
  u.searchParams.set("startTime", String(start));
  u.searchParams.set("endTime", String(end));
  u.searchParams.set("limit", "2500");
  return u.toString();
}

export function parsePhoenixCandles(body: unknown): CandleBar[] {
  if (!Array.isArray(body)) return [];
  const out: CandleBar[] = [];
  for (const row of body) {
    if (!row || typeof row !== "object") continue;
    const c = row as Record<string, unknown>;
    const time = Number(c.time);
    const open = Number(c.open);
    const high = Number(c.high);
    const low = Number(c.low);
    const close = Number(c.close);
    if (![time, open, high, low, close].every(Number.isFinite)) continue;
    const bar: CandleBar = { time, open, high, low, close };
    if (Number.isFinite(Number(c.volume))) bar.volume = Number(c.volume);
    for (const k of ["markOpen", "markHigh", "markLow", "markClose"] as const) {
      if (Number.isFinite(Number(c[k]))) bar[k] = Number(c[k]);
    }
    out.push(bar);
  }
  return out.sort((a, b) => a.time - b.time);
}

/**
 * Phoenix pads the time before a market listed with flat, zero-volume bars at the listing price. Those are not
 * history. Drop the leading run of them so CoinGecko can fill that stretch instead.
 */
export function dropPreListingBars(bars: CandleBar[]): CandleBar[] {
  let i = 0;
  while (i < bars.length) {
    const b = bars[i]!;
    if (b.volume === 0 && b.open === b.high && b.high === b.low && b.low === b.close) i++;
    else break;
  }
  return i === 0 ? bars : bars.slice(i);
}

/**
 * True when the Phoenix bars leave part of [start, end] uncovered: nothing at all, a missing stretch at the start
 * (Phoenix returns at most 2500 bars, so long ranges lose their oldest bars), a hole in the middle, or a stale tail.
 * The bar still forming at `end` may be absent without counting as a gap.
 */
export function phoenixHasGaps(bars: CandleBar[], start: number, end: number, timeframe: Timeframe): boolean {
  if (bars.length === 0) return true;
  const tf = TF_MS[timeframe];
  if (bars[0]!.time - start >= tf) return true;
  for (let i = 1; i < bars.length; i++) {
    if (bars[i]!.time - bars[i - 1]!.time > tf * 1.5) return true;
  }
  return end - bars[bars.length - 1]!.time >= 2 * tf;
}

function merge(base: CandleBar[], overlay: CandleBar[]): CandleBar[] {
  const m = new Map<number, CandleBar>();
  for (const b of base) m.set(b.time, b);
  for (const b of overlay) m.set(b.time, b);
  return [...m.values()].sort((a, b) => a.time - b.time);
}

/** A window that ends now is fetched in one of these lengths (in bars, Phoenix gives at most 2500), so callers share it. */
const LIVE_SIZES = [300, 600, 1_200, 2_400];
/** Younger than this it is served as is; up to LIVE_STALE_MS it is served while a newer copy is fetched. */
const LIVE_FRESH_MS = 15_000;
const LIVE_STALE_MS = 60_000;
const MAX_CACHED = 300;

interface LiveWindow {
  from: number;
  at: number;
  bars?: CandleBar[];
  inflight?: Promise<CandleBar[]>;
}

/** CoinGecko OHLC range is available from 9 Feb 2018. */
export const COINGECKO_OHLC_FROM = Date.UTC(2018, 1, 9);

/**
 * How far Echoes asks CandleHub to look back.
 * Daily can use CoinGecko's full OHLC history. Hourly/4h stay inside a year or two so the first
 * chunked fetch stays within CoinGecko's 31-day hourly windows and the 30 rpm budget.
 */
export function echoesLookbackMs(timeframe: Timeframe, now = Date.now()): number {
  if (timeframe === "1d") return Math.max(0, now - COINGECKO_OHLC_FROM);
  if (timeframe === "4h") return 730 * 86_400_000;
  if (timeframe === "1h") return 365 * 86_400_000;
  if (timeframe === "15m") return 90 * 86_400_000;
  if (timeframe === "5m") return 30 * 86_400_000;
  return 14 * 86_400_000;
}

export function echoesFallbackLimit(timeframe: Timeframe): number {
  if (timeframe === "1d" || timeframe === "4h" || timeframe === "1h") return 4000;
  return 2500;
}

export interface CandleHubOptions {
  store?: TradingStore;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  phoenixBase?: string;
  maxRpm?: number;
  market?: MarketDataProvider;
}

/**
 * Phoenix for every market. CoinGecko, when configured, fills crypto history
 * behind the recent Phoenix bars. FX never calls CoinGecko.
 */
export class CandleHub {
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly env: NodeJS.ProcessEnv;
  private readonly phoenixBase: string;
  private readonly budget: CgBudget;
  private readonly memory = new Map<string, { expires: number; body: string }>();
  private readonly live = new Map<string, LiveWindow>();

  constructor(private readonly opts: CandleHubOptions = {}) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? Date.now;
    this.env = opts.env ?? process.env;
    this.phoenixBase = (opts.phoenixBase ?? this.env.PHOENIX_API_URL ?? "https://perp-api.phoenix.trade").replace(/\/$/, "");
    const rpm = Number(opts.maxRpm ?? this.env.COINGECKO_MAX_RPM ?? 30);
    this.budget = new CgBudget(Number.isFinite(rpm) && rpm > 0 ? rpm : 30, this.now);
  }

  private remember(key: string, expires: number, body: string): void {
    const t = this.now();
    for (const [k, v] of this.memory) if (v.expires <= t) this.memory.delete(k);
    while (this.memory.size >= MAX_CACHED) this.memory.delete(this.memory.keys().next().value!);
    this.memory.set(key, { expires, body });
  }

  private async fetchPhoenix(sym: string, timeframe: Timeframe, start: number, end: number): Promise<string> {
    const res = await this.fetchImpl(phoenixUrl(this.phoenixBase, sym, timeframe, start, end), { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`phoenix_http_${res.status}`);
    return await res.text();
  }

  /**
   * Phoenix bars for a window that ends now. Every caller sends its own start and end, to the millisecond, so a cache
   * by exact range never hits: one shared window per market, timeframe and length answers all of them.
   */
  private async liveBars(sym: string, timeframe: Timeframe, start: number, end: number): Promise<{ bars: CandleBar[]; at: number } | undefined> {
    const tf = TF_MS[timeframe], t = this.now();
    const size = LIVE_SIZES.find((n) => n >= Math.ceil((end - start) / tf) + 2);
    if (size === undefined) return undefined;
    const key = `${sym}:${timeframe}:${size}`;
    let w = this.live.get(key);
    if (w?.bars && t - w.at < LIVE_FRESH_MS) return { bars: w.bars, at: w.at };
    if (!w) {
      while (this.live.size >= MAX_CACHED) this.live.delete(this.live.keys().next().value!);
      this.live.set(key, (w = { from: 0, at: 0 }));
    }
    const entry = w;
    if (!entry.inflight) {
      const from = Math.floor(end / tf) * tf - size * tf;
      entry.inflight = this.fetchPhoenix(sym, timeframe, from, end).then(
        (raw) => {
          entry.bars = parsePhoenixCandles(JSON.parse(raw));
          entry.at = t;
          entry.inflight = undefined;
          return entry.bars;
        },
        (e) => {
          entry.inflight = undefined;
          if (!entry.bars && this.live.get(key) === entry) this.live.delete(key);
          throw e;
        },
      );
      entry.inflight.catch(() => {}); // a refresh in the background fails quietly
    }
    if (entry.bars && t - entry.at < LIVE_STALE_MS) return { bars: entry.bars, at: entry.at };
    return { bars: await entry.inflight, at: entry.at };
  }

  /** keep: also in the database, for windows of the past that do not change. */
  private async cached(key: string, ttlMs: number, keep: boolean, load: () => Promise<string | undefined>): Promise<string | undefined> {
    const t = this.now();
    const mem = this.memory.get(key);
    if (mem && mem.expires > t) return mem.body;
    const row = keep ? await this.opts.store?.getCache(key, t) : undefined;
    if (row) {
      this.remember(key, t + ttlMs, row);
      return row;
    }
    const body = await load();
    if (body === undefined) return undefined;
    const expires = t + ttlMs;
    this.remember(key, expires, body);
    if (keep) await this.opts.store?.putCache(key, body, expires, t);
    return body;
  }

  async get(symbol: string, timeframe: Timeframe, startIn: number, endIn: number): Promise<CandleSeries> {
    const sym = symbol.trim().toUpperCase().replace(/-PERP$/, "").replace(/-USD$/, "").replace(/PERP$/, "");
    // A range that ends "today" asks for the rest of the day, which has not happened. CoinGecko refuses a future `to`,
    // so clamp the end to now (to the minute, so repeated requests share a cache key) and keep start <= end.
    const nowMin = Math.floor(this.now() / 60_000) * 60_000;
    const end = Math.min(endIn, nowMin);
    const start = Math.min(startIn, end);
    if (isPolymarketEvalSymbol(sym)) return this.computeSeries(sym, timeframe, start, end);
    const phoenixKey = `phoenix:${sym}:${timeframe}:${start}:${end}`;
    const past = end < this.now() - 86_400_000;
    const ttl = past ? 6 * 3_600_000 : 60_000;
    // bars newer than the copy we hold are not a gap in history
    let knownTo = end;
    let phoenix: CandleBar[] = [];
    let phoenixError: string | undefined;
    try {
      const live = end === nowMin ? await this.liveBars(sym, timeframe, start, end) : undefined;
      if (live) {
        phoenix = live.bars.filter((b) => b.time >= start);
        knownTo = Math.min(end, live.at);
      } else {
        const raw = await this.cached(phoenixKey, ttl, past, () => this.fetchPhoenix(sym, timeframe, start, end));
        phoenix = raw ? parsePhoenixCandles(JSON.parse(raw)) : [];
      }
    } catch (e) {
      phoenixError = e instanceof Error ? e.message : "phoenix_unavailable";
    }

    const coin = coingeckoCoinId(sym);
    const key = coingeckoKey(this.env);
    if (coin && key) phoenix = dropPreListingBars(phoenix);
    let cg: CandleBar[] = [];
    let cgError: string | undefined;
    // CoinGecko only fills what Phoenix does not have. A complete Phoenix window never calls it.
    const needCg = Boolean(coin) && phoenixHasGaps(phoenix, start, knownTo, timeframe);
    if (needCg && key) {
      try {
        const cgKey = `coingecko:${sym}:${timeframe}:${start}:${end}`;
        const raw = await this.cached(cgKey, ttl, past, async () => {
          const got = await fetchCoingeckoBars({
            symbol: sym,
            timeframe,
            start,
            end,
            key,
            fetchImpl: this.fetchImpl,
            budget: this.budget,
            now: this.now,
          });
          return JSON.stringify(got.bars);
        });
        cg = raw ? (JSON.parse(raw) as CandleBar[]) : [];
      } catch (e) {
        cgError = e instanceof Error ? e.message : "coingecko_unavailable";
      }
    }

    const candles = merge(cg, phoenix).filter((b) => b.time >= start && b.time <= end + TF_MS[timeframe]);
    const sources: CandleSeries["sources"] = [];
    if (cg.length && candles.some((b) => cg.some((g) => g.time === b.time && !phoenix.some((p) => p.time === b.time)))) sources.push("coingecko");
    if (phoenix.length) sources.push("phoenix");
    if (cg.length && !sources.includes("coingecko") && candles.some((b) => cg.some((g) => g.time === b.time))) {
      /* Phoenix overwrote the overlapping timestamps. Attribute only if a CoinGecko bar remains. */
    }
    const usedCg = candles.some((b) => cg.some((g) => g.time === b.time) && !phoenix.some((p) => p.time === b.time));
    if (usedCg && !sources.includes("coingecko")) sources.unshift("coingecko");
    const notes: string[] = [];
    if (needCg && !key) notes.push("CoinGecko history is not configured. Using Phoenix candles.");
    if (needCg && cgError) notes.push("CoinGecko history was unavailable. Using Phoenix candles.");
    if (phoenixError && candles.length) notes.push("Part of the Phoenix window was unavailable.");
    if (!coin && !phoenixError) notes.push("This market uses Phoenix candles.");
    return {
      symbol: sym,
      timeframe,
      candles,
      sources: sources.length ? sources : phoenix.length ? ["phoenix"] : [],
      attribution: usedCg ? COINGECKO_ATTRIBUTION : undefined,
      note: notes.length ? notes.join(" ") : undefined,
      fetchedAt: this.now(),
    };
  }

  private async computeSeries(symbol: string, timeframe: Timeframe, start: number, end: number): Promise<CandleSeries> {
    const market = this.opts.market as (MarketDataProvider & { candlesRange?: (s: string, tf: Timeframe, start: number, end: number) => Promise<CandleBar[] | undefined> }) | undefined;
    let candles: CandleBar[] = [];
    try {
      const ranged = await market?.candlesRange?.(symbol, timeframe, start, end);
      if (ranged?.length) candles = ranged.filter((b) => b.time >= start && b.time <= end + TF_MS[timeframe]);
      else if (market?.candles && (timeframe === "5m" || timeframe === "15m" || timeframe === "1h" || timeframe === "4h" || timeframe === "1d")) {
        const limit = Math.min(1000, Math.max(10, Math.ceil((end - start) / TF_MS[timeframe]) + 2));
        const r = await market.candles(symbol, timeframe, limit);
        candles = r.candles.filter((b) => b.time >= start && b.time <= end + TF_MS[timeframe]);
      }
    } catch {
      candles = [];
    }
    return {
      symbol,
      timeframe,
      candles,
      sources: candles.length ? ["polymarket"] : [],
      note: candles.length ? "This market uses Polymarket Perps candles." : "No Polymarket candles for that range.",
      fetchedAt: this.now(),
    };
  }
}
