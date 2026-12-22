import type { MarketListItem } from "./types";
import { normSymbol } from "./format";

export const MARKET_GROUPS = [
  { id: "crypto", label: "Crypto Perps", test: (c: string) => c.endsWith("crypto") },
  { id: "compute", label: "Compute", test: (c: string) => c === "compute" },
  { id: "pre_ipo", label: "AI Pre-IPO", test: (c: string) => c === "pre_ipo" },
  { id: "commod_fx", label: "Commodities/FX", test: (c: string) => c === "fx" || c.startsWith("commodity") },
  { id: "stocks", label: "Stocks", test: (c: string) => c === "equity" || c.startsWith("index") },
] as const;

export type MarketGroupId = (typeof MARKET_GROUPS)[number]["id"] | "all";

export const groupIdFor = (assetClass: string | undefined): Exclude<MarketGroupId, "all"> =>
  MARKET_GROUPS.find((g) => g.test(assetClass ?? ""))?.id ?? "crypto";

export function filterMarkets(
  rows: MarketListItem[],
  opts: { group?: MarketGroupId; query?: string } = {},
): MarketListItem[] {
  const q = (opts.query ?? "").trim().toUpperCase();
  const group = opts.group ?? "all";
  return rows.filter((m) => {
    if (group !== "all" && groupIdFor(m.class) !== group) return false;
    if (!q) return true;
    return m.symbol.includes(q) || (m.display ?? "").toUpperCase().includes(q);
  });
}

export function groupMarkets(rows: MarketListItem[]): { id: string; label: string; markets: MarketListItem[] }[] {
  return MARKET_GROUPS.map((g) => ({
    id: g.id,
    label: g.label,
    markets: rows.filter((m) => g.test(m.class)),
  })).filter((g) => g.markets.length > 0);
}

/** 24h-style change versus the candle `bars` ago. */
export function changePct(candles: { open: number }[], mark: number, bars = 24): number | undefined {
  const ref = candles[Math.max(0, candles.length - 1 - bars)];
  return ref && ref.open > 0 && Number.isFinite(mark) ? mark / ref.open - 1 : undefined;
}

export const FALLBACK_MARKETS: MarketListItem[] = [
  { symbol: "BTC", class: "major_crypto", maxLeverage: 10, tradable: true },
  { symbol: "ETH", class: "major_crypto", maxLeverage: 10, tradable: true },
  { symbol: "SOL", class: "major_crypto", maxLeverage: 10, tradable: true },
  { symbol: "HYPE", class: "other_crypto", maxLeverage: 2, tradable: true },
  { symbol: "DOGE", class: "other_crypto", maxLeverage: 2, tradable: true },
  { symbol: "H100", class: "compute", maxLeverage: 3, tradable: true },
  { symbol: "H200", class: "compute", maxLeverage: 3, tradable: true },
  { symbol: "B200", class: "compute", maxLeverage: 3, tradable: true },
  { symbol: "OPENAI", class: "pre_ipo", maxLeverage: 10, tradable: true },
  { symbol: "ANT", class: "pre_ipo", maxLeverage: 10, tradable: true },
  { symbol: "GOLD", class: "commodity_major", maxLeverage: 8, tradable: true },
  { symbol: "EURUSD", class: "fx", maxLeverage: 25, tradable: true },
  { symbol: "USDJPY", class: "fx", maxLeverage: 25, tradable: true },
  { symbol: "AAPL", class: "equity", maxLeverage: 4, tradable: true },
  { symbol: "NVDA", class: "equity", maxLeverage: 4, tradable: true },
  { symbol: "SPY", class: "index_sp500_nasdaq", maxLeverage: 10, tradable: true },
].map((m) => ({ ...m, display: `${normSymbol(m.symbol)}-PERP` }));

const FALLBACK_MARKS: Record<string, number> = {
  BTC: 45000, ETH: 3200, SOL: 140, HYPE: 24, DOGE: 0.14,
  H100: 2.4, H200: 3.1, B200: 4.2, OPENAI: 180, ANT: 12,
  GOLD: 2650, EURUSD: 1.08, USDJPY: 157, AAPL: 228, NVDA: 138, SPY: 580,
};

export function withFallbackMarks(rows: MarketListItem[]): MarketListItem[] {
  return rows.map((m) => (m.mark !== undefined ? m : { ...m, mark: FALLBACK_MARKS[m.symbol] }));
}

export function mergeMarketList(
  listed: { symbol: string; class?: string; maxLeverage?: number; tradable: boolean }[],
  rulesMarkets?: { symbol: string; class: string; maxLeverage: number }[],
): MarketListItem[] {
  const classBy = new Map((rulesMarkets ?? []).map((m) => [normSymbol(m.symbol), m]));
  const seen = new Set<string>();
  const out: MarketListItem[] = [];
  for (const row of listed) {
    const symbol = normSymbol(row.symbol);
    if (seen.has(symbol)) continue;
    seen.add(symbol);
    const meta = classBy.get(symbol);
    out.push({
      symbol,
      class: row.class ?? meta?.class ?? "other_crypto",
      maxLeverage: row.maxLeverage ?? meta?.maxLeverage ?? 2,
      tradable: row.tradable,
      display: `${symbol}-PERP`,
    });
  }
  for (const meta of rulesMarkets ?? []) {
    const symbol = normSymbol(meta.symbol);
    if (seen.has(symbol)) continue;
    seen.add(symbol);
    out.push({ symbol, class: meta.class, maxLeverage: meta.maxLeverage, tradable: true, display: `${symbol}-PERP` });
  }
  return out.length ? out : FALLBACK_MARKETS;
}
