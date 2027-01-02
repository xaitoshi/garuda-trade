/** One formatter per number of decimals. Making one is slow, and the trading page formats hundreds of numbers a second. */
const FMT = new Map<number, Intl.NumberFormat>();
const fixed = (n: number, d: number): string => {
  let f = FMT.get(d);
  if (!f) FMT.set(d, (f = new Intl.NumberFormat("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })));
  return f.format(n);
};

export const usd = (n: number, d = 0): string =>
  `${n < 0 ? "-" : ""}$${fixed(Math.abs(n), d)}`;

export const usdSigned = (n: number, d = 0): string => `${n < 0 ? "-" : "+"}$${fixed(Math.abs(n), d)}`;

export const num = (n: number, d = 2): string => fixed(n, d);

/**
 * Decimals Phoenix quotes its FX perps in (read from the live books: EURUSD 1.07706, USDJPY 161.871, USDKRW 1348.62,
 * USDCHF 0.87016, USDCAD 1.44432, AUDUSD 0.64246).
 * Every other market keeps the magnitude rule in px().
 */
const FX_DECIMALS: Record<string, number> = {
  EURUSD: 5, GBPUSD: 5, USDJPY: 3, USDKRW: 2, USDCHF: 5, USDCAD: 5, AUDUSD: 5,
  H100: 3, H200: 3, B200: 3, B300: 3,
  OPENAI: 1, ANT: 3, DEEPSEEK: 2, DATABRICKS: 2, PERPLEXITY: 2, COGNITION: 2, CBRS: 2, UNITREE: 3,
};

const normPxSymbol = (symbol: string) => symbol.trim().toUpperCase().replace(/-PERP$/, "").replace(/-USD$/, "").replace(/PERP$/, "");

/** Fixed price decimals for a market that has them (FX, Compute, Pre-IPO), else undefined. "EURUSD-PERP" and "OPENAI-USD" work too. */
export const priceDecimals = (symbol?: string): number | undefined => (symbol ? FX_DECIMALS[normPxSymbol(symbol)] : undefined);

/** Price with precision that fits its magnitude (BTC 2dp, SOL 2dp, small caps more). Pass the symbol for FX: EURUSD 5dp, USDJPY 3dp. */
export const px = (n: number, symbol?: string): string => {
  const d = priceDecimals(symbol);
  if (d !== undefined) return num(n, d);
  return n >= 1000 ? num(n, 2) : n >= 1 ? num(n, 2) : n >= 0.01 ? num(n, 4) : num(n, 6);
};

/** Plain words for why a market cannot take new orders. Phoenix reasons: market_paused, session_closed, after_hours, unknown_market. */
export function closedText(reason?: string): string {
  const r = (reason ?? "").replace(/^market_closed:/, "");
  if (r === "after_hours") return "Closed: outside trading hours. FX and commodities pause on weekends and between sessions.";
  if (r.startsWith("session_")) return "Closed: the trading session is not open. FX and commodities pause on weekends and between sessions.";
  if (r === "market_paused") return "Paused: Phoenix has paused this market.";
  if (r === "unknown_market") return "Closed: the venue does not list this market right now.";
  if (r === "close_only") return "Closed: this market is close-only. Reduce an open position if you have one.";
  if (r === "not_open") return "Closed: this market is not open yet.";
  return r ? `Closed: ${r.replace(/_/g, " ")}` : "Market closed";
}

export const pct = (n: number, d = 1): string => `${(n * 100).toFixed(d)}%`;
export const pctSigned = (n: number, d = 1): string => `${n < 0 ? "-" : "+"}${Math.abs(n * 100).toFixed(d)}%`;

export const shortAddr = (a: string): string => (a.length > 10 ? `${a.slice(0, 4)}..${a.slice(-4)}` : a);

export function hms(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

export function clock(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

export function dayLabel(ts: number): string {
  return new Date(ts).toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric", timeZone: "UTC" });
}

export const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/** Milliseconds until an ISO timestamp. Zero when the timestamp is missing or already past. */
export function msUntil(iso: string | null | undefined, now: number): number {
  if (!iso) return 0;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? Math.max(0, at - now) : 0;
}

/** Countdown target: unlock time while locked, otherwise the end of the current 24h window. */
export function dailyCountdownMs(c: { dailyLocked?: boolean; dailyLockedUntil?: string | null; nextDailyResetAt?: string }, now: number): number {
  if (c.dailyLocked && c.dailyLockedUntil) return msUntil(c.dailyLockedUntil, now);
  return msUntil(c.nextDailyResetAt, now);
}
