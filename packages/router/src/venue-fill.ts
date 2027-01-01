/** Normalize Phoenix symbols (`BTC-PERP`, `btc`) to the Garuda book key. */
export function venueSymbol(symbol: string): string {
  return symbol.trim().toUpperCase().replace(/-?PERP$/, "");
}

export interface VenueFillRow {
  signature?: string | null;
  marketSymbol: string;
  subaccountIndex?: number;
  baseLotsDelta?: string;
  baseQty?: string;
  quoteQty?: string;
  price: string;
  fees?: string;
}

export interface AggregatedFill {
  size: number;
  price: number;
  fee: number;
}

/**
 * Volume-weighted fill for one confirmed signature.
 * `baseLotsDelta` / `baseQty` are treated as human-readable base units, matching Phoenix trade history.
 */
export function aggregateVenueFills(
  rows: readonly VenueFillRow[],
  match: { signature: string; symbol: string; subaccountIndex: number },
): AggregatedFill | undefined {
  const symbol = venueSymbol(match.symbol);
  let size = 0;
  let notional = 0;
  let fee = 0;
  let matched = 0;
  for (const row of rows) {
    if ((row.signature ?? "") !== match.signature) continue;
    if (venueSymbol(row.marketSymbol) !== symbol) continue;
    if (row.subaccountIndex !== undefined && row.subaccountIndex !== match.subaccountIndex) continue;
    const qty = fillQty(row);
    const px = Number(row.price);
    if (!(qty > 0) || !(px > 0)) continue;
    size += qty;
    notional += qty * px;
    const f = Number(row.fees ?? 0);
    if (Number.isFinite(f)) fee += Math.abs(f);
    matched += 1;
  }
  if (matched === 0 || !(size > 0)) return undefined;
  return { size, price: notional / size, fee };
}

function fillQty(row: VenueFillRow): number {
  const raw = row.baseQty ?? row.baseLotsDelta;
  if (raw === undefined || raw === "") return 0;
  const n = Math.abs(Number(raw));
  return Number.isFinite(n) ? n : 0;
}

/** Position change after a confirmed send. Used when trade history has not indexed the signature yet. */
export function positionDeltaFill(before: number, after: number, side: "buy" | "sell"): number {
  const signed = after - before;
  const got = side === "buy" ? signed : -signed;
  return got > 1e-12 ? got : 0;
}
