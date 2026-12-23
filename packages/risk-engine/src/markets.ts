/** Market whitelist (rulebook §13) and leverage caps (§12). The 2026-11-04 review, plus the Phoenix FX perps from `@garuda/rules`. */

import { COMPUTE_LEVERAGE, COMPUTE_MARKETS as RULES_COMPUTE_MARKETS, FX_MARKETS as RULES_FX_MARKETS, FX_LEVERAGE, PRE_IPO_LEVERAGE_BY_SYMBOL, PRE_IPO_MARKETS as RULES_PRE_IPO_MARKETS, isComputeMarket, isPolymarketEvalMarket, isPreIpoMarket } from "@garuda/rules";

export type AssetClass =
  | "major_crypto"
  | "other_crypto"
  | "equity"
  | "index_sp500_nasdaq"
  | "index_other"
  | "commodity_major"
  | "commodity_other"
  | "fx"
  | "compute"
  | "pre_ipo";

export const MAJOR_CRYPTO = ["BTC", "ETH", "SOL"] as const;
export const OTHER_CRYPTO = [
  "HYPE", "ZEC", "NEAR", "JUP", "UNI", "SUI", "DOGE", "TRX", "BNB", "LTC", "LINK",
] as const;
export const EQUITIES = [
  "AAPL", "AMD", "AMAT", "AMZN", "ASML", "BABA", "COIN", "DELL", "GOOGL", "HOOD", "INTC", "META", "MSFT",
  "MSTR", "MU", "NBIS", "NFLX", "NVDA", "ORCL", "PLTR", "SKHY", "SNDK", "SPCX", "TSLA", "TSM",
] as const;
export const INDEX_SP_NASDAQ = ["SPY", "QQQ"] as const;
export const INDEX_OTHER = ["TLT"] as const;
export const COMMODITY_MAJOR = ["GOLD", "SILVER", "WTIOIL"] as const;
export const COMMODITY_OTHER = ["COPPER"] as const;
/** The Phoenix FX perps: EURUSD, GBPUSD, USDJPY, USDKRW, USDCHF, USDCAD, AUDUSD. 25x is the cap the rulebook reserved for FX. */
export const FX_MARKETS: readonly string[] = RULES_FX_MARKETS;
/** Polymarket GPU-hour perps. Evaluation only. */
export const COMPUTE_MARKETS: readonly string[] = RULES_COMPUTE_MARKETS;
/** Polymarket AI Pre-IPO perps. Evaluation only. Re-exported from `@garuda/rules` via `rules.ts`. */
const PRE_IPO_MARKETS: readonly string[] = RULES_PRE_IPO_MARKETS;
export { isComputeMarket, isPreIpoMarket, isPolymarketEvalMarket };

/** Max leverage per asset class (x). The lower of this and Phoenix's own cap applies. */
export const LEVERAGE_CAP_BY_CLASS: Record<AssetClass, number> = {
  major_crypto: 10,
  other_crypto: 2,
  equity: 4,
  index_sp500_nasdaq: 10,
  index_other: 5,
  commodity_major: 8,
  commodity_other: 5,
  fx: FX_LEVERAGE,
  compute: COMPUTE_LEVERAGE,
  pre_ipo: 10,
};

const CLASS_BY_SYMBOL = new Map<string, AssetClass>();
const reg = (list: readonly string[], c: AssetClass) => list.forEach((s) => CLASS_BY_SYMBOL.set(s, c));
reg(MAJOR_CRYPTO, "major_crypto");
reg(OTHER_CRYPTO, "other_crypto");
reg(EQUITIES, "equity");
reg(INDEX_SP_NASDAQ, "index_sp500_nasdaq");
reg(INDEX_OTHER, "index_other");
reg(COMMODITY_MAJOR, "commodity_major");
reg(COMMODITY_OTHER, "commodity_other");
reg(FX_MARKETS, "fx");
reg(COMPUTE_MARKETS, "compute");
reg(PRE_IPO_MARKETS, "pre_ipo");

export const WHITELIST: readonly string[] = [...CLASS_BY_SYMBOL.keys()];

/** "SOL-PERP", "sol" -> "SOL". */
export function normalizeSymbol(symbol: string): string {
  return symbol.trim().toUpperCase().replace(/-PERP$/, "").replace(/-USD$/, "").replace(/PERP$/, "");
}

export function isWhitelisted(symbol: string): boolean {
  return CLASS_BY_SYMBOL.has(normalizeSymbol(symbol));
}

export function assetClassOf(symbol: string): AssetClass | undefined {
  return CLASS_BY_SYMBOL.get(normalizeSymbol(symbol));
}

/**
 * Per-market caps below the class cap. USDKRW: Phoenix quotes it about 50 bps wide (2026-12-16), so at the 25x FX cap a
 * market order would lose about 9% of equity on the spread alone and breach the daily loss at once. 5x is a conservative
 * default pending Anthony's call (docs/prd/phoenix-fx-markets.md).
 */
export const LEVERAGE_CAP_BY_SYMBOL: Readonly<Record<string, number>> = { USDKRW: 5, ...PRE_IPO_LEVERAGE_BY_SYMBOL };

/**
 * Max |book mid − mark| / mark before a book is unfit to fill.
 * 1% everywhere, 0.5% on commodities: the recorded gold book sits on the mark, and a 16 Dec gold book
 * 1.4% above the mark was a stale book, not a traded price. USDKRW's ~50 bps spread is mid-to-mid width;
 * its mid and mark differ by well under 1%.
 */
export const BOOK_MARK_DIVERGENCE_BY_CLASS: Partial<Record<AssetClass, number>> = {
  commodity_major: 0.005,
  commodity_other: 0.005,
};

export function bookMarkDivergenceLimit(symbol: string): number {
  const c = assetClassOf(symbol);
  if (!c) return 0.01;
  return BOOK_MARK_DIVERGENCE_BY_CLASS[c] ?? 0.01;
}

/** Rulebook leverage cap for a symbol; undefined when not whitelisted. */
export function leverageCap(symbol: string): number | undefined {
  const sym = normalizeSymbol(symbol);
  const c = CLASS_BY_SYMBOL.get(sym);
  if (!c) return undefined;
  return Math.min(LEVERAGE_CAP_BY_CLASS[c], LEVERAGE_CAP_BY_SYMBOL[sym] ?? Infinity);
}

/** Circuit-breaker thresholds (§13). */
export const CIRCUIT_BREAKER = {
  maxSpreadBps: 100,
  minSideDepthUsd: 10_000,
  depthBandPct: 0.005,
  staleFeedMs: 2_000,
} as const;
