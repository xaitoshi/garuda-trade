/** Polymarket Perps GPU-hour markets listed on Garuda for evaluation only. */

export const COMPUTE_INSTRUMENTS = [
  { symbol: "H100", venueSymbol: "H100-USD", instrumentId: 99 },
  { symbol: "B300", venueSymbol: "B300-USD", instrumentId: 100 },
  { symbol: "B200", venueSymbol: "B200-USD", instrumentId: 101 },
  { symbol: "H200", venueSymbol: "H200-USD", instrumentId: 111 },
] as const;

export type ComputeSymbol = (typeof COMPUTE_INSTRUMENTS)[number]["symbol"];

const BY_SYMBOL = new Map<string, (typeof COMPUTE_INSTRUMENTS)[number]>(COMPUTE_INSTRUMENTS.map((x) => [x.symbol, x]));

export function normalizeComputeSymbol(symbol: string): string {
  return symbol.trim().toUpperCase().replace(/-?(PERP|USD)$/, "");
}

export function isComputeSymbol(symbol: string): boolean {
  return BY_SYMBOL.has(normalizeComputeSymbol(symbol));
}

export function computeInstrument(symbol: string): (typeof COMPUTE_INSTRUMENTS)[number] | undefined {
  return BY_SYMBOL.get(normalizeComputeSymbol(symbol));
}
