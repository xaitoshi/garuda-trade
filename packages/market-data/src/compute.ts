/** Polymarket Perps markets listed on Garuda for evaluation only. */

export const COMPUTE_INSTRUMENTS = [
  { symbol: "H100", venueSymbol: "H100-USD", instrumentId: 99, category: "compute" },
  { symbol: "B300", venueSymbol: "B300-USD", instrumentId: 100, category: "compute" },
  { symbol: "B200", venueSymbol: "B200-USD", instrumentId: 101, category: "compute" },
  { symbol: "H200", venueSymbol: "H200-USD", instrumentId: 111, category: "compute" },
] as const;

export const PRE_IPO_INSTRUMENTS = [
  { symbol: "OPENAI", venueSymbol: "OPENAI-USD", instrumentId: 102, category: "pre_ipo" },
  { symbol: "ANT", venueSymbol: "ANT-USD", instrumentId: 97, category: "pre_ipo" },
  { symbol: "DEEPSEEK", venueSymbol: "DEEPSEEK-USD", instrumentId: 110, category: "pre_ipo" },
  { symbol: "DATABRICKS", venueSymbol: "DATABRICKS-USD", instrumentId: 103, category: "pre_ipo" },
  { symbol: "PERPLEXITY", venueSymbol: "PERPLEXITY-USD", instrumentId: 104, category: "pre_ipo" },
  { symbol: "COGNITION", venueSymbol: "COGNITION-USD", instrumentId: 105, category: "pre_ipo" },
  { symbol: "CBRS", venueSymbol: "CBRS-USD", instrumentId: 85, category: "pre_ipo" },
  { symbol: "UNITREE", venueSymbol: "UNITREE-USD", instrumentId: 90, category: "pre_ipo" },
] as const;

export const POLYMARKET_EVAL_INSTRUMENTS = [...COMPUTE_INSTRUMENTS, ...PRE_IPO_INSTRUMENTS] as const;

export type ComputeSymbol = (typeof COMPUTE_INSTRUMENTS)[number]["symbol"];
export type PreIpoSymbol = (typeof PRE_IPO_INSTRUMENTS)[number]["symbol"];
export type PolymarketEvalInstrument = (typeof POLYMARKET_EVAL_INSTRUMENTS)[number];

const BY_SYMBOL = new Map<string, PolymarketEvalInstrument>(POLYMARKET_EVAL_INSTRUMENTS.map((x) => [x.symbol, x]));

export function normalizeComputeSymbol(symbol: string): string {
  return symbol.trim().toUpperCase().replace(/-?(PERP|USD)$/, "");
}

export const normalizePolymarketSymbol = normalizeComputeSymbol;

export function isComputeSymbol(symbol: string): boolean {
  return COMPUTE_INSTRUMENTS.some((x) => x.symbol === normalizeComputeSymbol(symbol));
}

export function isPreIpoSymbol(symbol: string): boolean {
  return PRE_IPO_INSTRUMENTS.some((x) => x.symbol === normalizeComputeSymbol(symbol));
}

export function isPolymarketEvalSymbol(symbol: string): boolean {
  return BY_SYMBOL.has(normalizeComputeSymbol(symbol));
}

export function computeInstrument(symbol: string): PolymarketEvalInstrument | undefined {
  const hit = BY_SYMBOL.get(normalizeComputeSymbol(symbol));
  return hit?.category === "compute" ? hit : undefined;
}

export function polymarketInstrument(symbol: string): PolymarketEvalInstrument | undefined {
  return BY_SYMBOL.get(normalizeComputeSymbol(symbol));
}
