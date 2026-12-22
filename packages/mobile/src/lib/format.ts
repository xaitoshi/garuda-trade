export const usd = (n: number, d = 0): string =>
  `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;

export const usdSigned = (n: number, d = 0): string =>
  `${n < 0 ? "-" : "+"}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;

export const num = (n: number, d = 2): string =>
  n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });

const PX_DECIMALS: Record<string, number> = {
  EURUSD: 5, GBPUSD: 5, USDJPY: 3, USDKRW: 2, USDCHF: 5, USDCAD: 5, AUDUSD: 5,
  H100: 3, H200: 3, B200: 3, B300: 3,
  OPENAI: 1, ANT: 3, DEEPSEEK: 2, DATABRICKS: 2, PERPLEXITY: 2, COGNITION: 2, CBRS: 2, UNITREE: 3,
};

export const normSymbol = (symbol: string): string =>
  symbol.trim().toUpperCase().replace(/-PERP$/, "").replace(/-USD$/, "").replace(/PERP$/, "");

export const priceDecimals = (symbol?: string): number | undefined =>
  symbol ? PX_DECIMALS[normSymbol(symbol)] : undefined;

export const px = (n: number, symbol?: string): string => {
  if (!Number.isFinite(n)) return "—";
  const d = priceDecimals(symbol);
  if (d !== undefined) return num(n, d);
  return n >= 1000 ? num(n, 2) : n >= 1 ? num(n, 2) : n >= 0.01 ? num(n, 4) : num(n, 6);
};

export const pct = (n: number, d = 1): string => `${(n * 100).toFixed(d)}%`;

export const pctSigned = (n: number, d = 2): string =>
  `${n < 0 ? "-" : "+"}${Math.abs(n * 100).toFixed(d)}%`;

export const shortAddr = (a: string): string => (a.length > 10 ? `${a.slice(0, 4)}..${a.slice(-4)}` : a);

export const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

export function hms(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** Milliseconds until the next 00:00 UTC (the daily-loss reset). */
export function msToUtcReset(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - now;
}

export function utcDayKey(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

export const tierLabel = (tier: string): string => {
  if (tier === "pixel_knight") return "Pixel Knight";
  if (tier === "demo") return "Demo";
  if (tier === "squire") return "Squire";
  if (tier === "knight") return "Knight";
  if (tier === "paladin") return "Paladin";
  if (tier === "ascended") return "Ascended";
  return tier;
};

export function closedText(reason?: string): string {
  const r = (reason ?? "").replace(/^market_closed:/, "");
  if (r === "after_hours") return "Closed: outside trading hours.";
  if (r.startsWith("session_")) return "Closed: the trading session is not open.";
  if (r === "market_paused") return "Paused by the venue.";
  if (r === "unknown_market") return "This market is not listed right now.";
  if (r === "close_only") return "Close-only: reduce an open position if you have one.";
  return r ? `Closed: ${r.replace(/_/g, " ")}` : "Market closed";
}
