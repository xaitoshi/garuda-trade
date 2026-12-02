import { assetClassOf } from "@garuda/risk-engine";
import type { CandleBar, Timeframe } from "./backtest.js";
import { COINGECKO_ATTRIBUTION } from "./terms.js";

/** Phoenix symbol to CoinGecko coin id. Crypto only. FX is intentionally absent. */
export const COINGECKO_IDS: Record<string, string> = {
  BTC: "bitcoin",
  ETH: "ethereum",
  SOL: "solana",
  HYPE: "hyperliquid",
  ZEC: "zcash",
  NEAR: "near",
  JUP: "jupiter-exchange-solana",
  UNI: "uniswap",
  SUI: "sui",
  DOGE: "dogecoin",
  TRX: "tron",
  BNB: "binancecoin",
  LTC: "litecoin",
  LINK: "chainlink",
};

/** Solana mints whose sub-hour history can come from an on-chain pool. */
export const SOLANA_MINTS: Record<string, string> = {
  SOL: "So11111111111111111111111111111111111111112",
  JUP: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
};

const HOST = "https://pro-api.coingecko.com/api/v3";
const HEADER = "x-cg-pro-api-key";

export function coingeckoKey(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const v = env.COINGECKO_API_KEY?.trim();
  return v ? v : undefined;
}

export function coingeckoCoinId(symbol: string): string | undefined {
  if (assetClassOf(symbol) === "fx") return undefined;
  return COINGECKO_IDS[symbol];
}

export class CgBudget {
  private stamps: number[] = [];
  constructor(
    private readonly maxPerMin: number,
    private readonly now: () => number = Date.now,
  ) {}

  take(): void {
    const t = this.now();
    this.stamps = this.stamps.filter((s) => t - s < 60_000);
    if (this.stamps.length >= this.maxPerMin) throw new Error("coingecko_rate_limited");
    this.stamps.push(t);
  }
}

async function cgGet(path: string, key: string, fetchImpl: typeof fetch, budget: CgBudget): Promise<unknown> {
  budget.take();
  const res = await fetchImpl(`${HOST}${path}`, { headers: { accept: "application/json", [HEADER]: key } });
  if (!res.ok) throw new Error(`coingecko_http_${res.status}`);
  return res.json();
}

function asBars(rows: unknown, volume = false): CandleBar[] {
  if (!Array.isArray(rows)) return [];
  const out: CandleBar[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const time = Number(row[0]);
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    if (![time, open, high, low, close].every(Number.isFinite)) continue;
    const ms = time < 1e12 ? time * 1000 : time;
    const bar: CandleBar = { time: ms, open, high, low, close };
    if (volume && row.length > 5 && Number.isFinite(Number(row[5]))) bar.volume = Number(row[5]);
    out.push(bar);
  }
  return out.sort((a, b) => a.time - b.time);
}

/** Group finer bars into `bucketMs` windows. */
export function aggregateBars(bars: CandleBar[], bucketMs: number): CandleBar[] {
  const groups = new Map<number, CandleBar>();
  for (const b of [...bars].sort((a, c) => a.time - c.time)) {
    const t = Math.floor(b.time / bucketMs) * bucketMs;
    const g = groups.get(t);
    if (!g) {
      groups.set(t, { ...b, time: t });
      continue;
    }
    g.high = Math.max(g.high, b.high);
    g.low = Math.min(g.low, b.low);
    g.close = b.close;
    g.volume = (g.volume ?? 0) + (b.volume ?? 0);
  }
  return [...groups.values()].sort((a, b) => a.time - b.time);
}

const poolCache = new Map<string, string>();

async function topPool(mint: string, key: string, fetchImpl: typeof fetch, budget: CgBudget): Promise<string | undefined> {
  const hit = poolCache.get(mint);
  if (hit) return hit;
  const body = (await cgGet(`/onchain/networks/solana/tokens/${encodeURIComponent(mint)}/pools?page=1`, key, fetchImpl, budget)) as {
    data?: { attributes?: { address?: string } }[];
  };
  const address = body.data?.[0]?.attributes?.address;
  if (!address) return undefined;
  poolCache.set(mint, address);
  return address;
}

/**
 * CoinGecko OHLC for a crypto symbol. Returns no bars (and does not throw) when the
 * key is missing. Throws only after a key was present and the call failed; callers
 * treat that as a fallback to Phoenix.
 */
export async function fetchCoingeckoBars(args: {
  symbol: string;
  timeframe: Timeframe;
  start: number;
  end: number;
  key?: string;
  fetchImpl?: typeof fetch;
  budget?: CgBudget;
  now?: () => number;
}): Promise<{ bars: CandleBar[]; attribution?: string }> {
  const key = args.key;
  const id = coingeckoCoinId(args.symbol);
  if (!key || !id) return { bars: [] };
  const fetchImpl = args.fetchImpl ?? fetch;
  const budget = args.budget ?? new CgBudget(30, args.now);
  const tf = args.timeframe;
  if (tf === "1d" || tf === "1h" || tf === "4h") {
    const interval = tf === "1d" ? "daily" : "hourly";
    const chunk = tf === "1d" ? 180 * 86_400_000 : 30 * 86_400_000;
    const rows: CandleBar[] = [];
    for (let from = args.start; from < args.end; from += chunk) {
      const to = Math.min(args.end, from + chunk);
      const path = `/coins/${id}/ohlc/range?vs_currency=usd&from=${Math.floor(from / 1000)}&to=${Math.floor(to / 1000)}&interval=${interval}`;
      const body = await cgGet(path, key, fetchImpl, budget);
      rows.push(...asBars(body));
    }
    const bars = tf === "4h" ? aggregateBars(rows, 14_400_000) : rows;
    const clipped = bars.filter((b) => b.time >= args.start - 14_400_000 && b.time <= args.end);
    return clipped.length ? { bars: clipped, attribution: COINGECKO_ATTRIBUTION } : { bars: [] };
  }
  const mint = SOLANA_MINTS[args.symbol];
  if (!mint) return { bars: [] };
  const aggregate = tf === "1m" ? 1 : tf === "5m" ? 5 : tf === "15m" ? 15 : 30;
  const pool = await topPool(mint, key, fetchImpl, budget);
  if (!pool) return { bars: [] };
  const bars: CandleBar[] = [];
  let before = Math.floor(args.end / 1000);
  for (let page = 0; page < 8 && before * 1000 > args.start; page++) {
    const path = `/onchain/networks/solana/pools/${encodeURIComponent(pool)}/ohlcv/minute?aggregate=${aggregate}&limit=1000&currency=usd&before_timestamp=${before}`;
    const body = (await cgGet(path, key, fetchImpl, budget)) as { data?: { attributes?: { ohlcv_list?: unknown } } };
    const list = asBars(body.data?.attributes?.ohlcv_list, true);
    if (list.length === 0) break;
    bars.push(...list);
    const oldest = list[0]!.time;
    if (oldest >= before * 1000) break;
    before = Math.floor(oldest / 1000) - 1;
  }
  const clipped = bars.filter((b) => b.time >= args.start && b.time <= args.end);
  const uniq = new Map(clipped.map((b) => [b.time, b]));
  const out = [...uniq.values()].sort((a, b) => a.time - b.time);
  return out.length ? { bars: out, attribution: COINGECKO_ATTRIBUTION } : { bars: [] };
}
