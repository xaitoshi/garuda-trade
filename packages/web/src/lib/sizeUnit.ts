import { roundSize, sizeStep } from "./trade";

/** What the size field is counting. The order itself is always posted in base units. */
export type SizeUnit = "base" | "usd";

export const SIZE_UNIT_KEY = "garuda.sizeUnit";

type Kv = { getItem(key: string): string | null; setItem(key: string, value: string): void };

function browserStorage(): Kv | undefined {
  try {
    const s = globalThis.localStorage;
    if (s && typeof s.getItem === "function") return s;
  } catch {
    /* private mode, or no window */
  }
  return undefined;
}

/** Missing, junk, or unreadable storage means the base asset. */
export function readSizeUnit(storage?: Kv): SizeUnit {
  try {
    return (storage ?? browserStorage())?.getItem(SIZE_UNIT_KEY) === "usd" ? "usd" : "base";
  } catch {
    return "base";
  }
}

export function writeSizeUnit(unit: SizeUnit, storage?: Kv): void {
  try {
    (storage ?? browserStorage())?.setItem(SIZE_UNIT_KEY, unit === "usd" ? "usd" : "base");
  } catch {
    /* private mode */
  }
}

function normSymbol(symbol: string): string {
  return symbol.trim().toUpperCase().replace(/-?PERP$/, "");
}

/**
 * US dollars per 1 base unit.
 * Crypto, equities, and USD-quoted FX (EURUSD) use the quoted price.
 * A pair whose base is already USD (USDJPY) is 1: the size is the dollars.
 */
export function usdPerBase(symbol: string, quotedPrice: number): number {
  const s = normSymbol(symbol);
  if (s.length === 6 && s.startsWith("USD")) return 1;
  return quotedPrice;
}

/** Label on the base side of the toggle. FX pairs show their base (EUR), except USD-base pairs (USDJPY). */
export function baseUnitLabel(symbol: string): string {
  const s = normSymbol(symbol);
  if (/^[A-Z]{6}$/.test(s) && !s.startsWith("USD")) return s.slice(0, 3);
  return s || symbol;
}

/**
 * Price that turns a USD notional into a base size.
 * Limit uses the limit once it is set, a stop uses its trigger, everything else uses the mark.
 */
export function sizePrice(kind: "market" | "limit" | "stop", mark: number, limit: number, trigger: number): number {
  if (kind === "limit" && limit > 0) return limit;
  if (kind === "stop" && trigger > 0) return trigger;
  return mark > 0 ? mark : 0;
}

export function stepDecimals(price: number, symbol?: string): number {
  const step = sizeStep(price, symbol);
  return Math.max(0, Math.round(-Math.log10(step)));
}

/** Decimal for an input. Trailing zeros are dropped so 2000.00 stays 2000. */
export function formatSizeInput(n: number, decimals: number): string {
  if (!(n > 0) || !Number.isFinite(n)) return "";
  const d = Math.min(8, Math.max(0, decimals));
  const s = n.toFixed(d);
  if (!s.includes(".")) return s;
  return s.replace(/0+$/, "").replace(/\.$/, "");
}

/**
 * Base size for a typed USD notional. Floors to the market step and never exceeds the typed dollars
 * (a millionth of a dollar of float is ignored).
 */
export function baseFromUsd(usdAmount: number, quotedPrice: number, symbol: string): number {
  const per = usdPerBase(symbol, quotedPrice);
  if (!(usdAmount > 0) || !(per > 0) || !(quotedPrice > 0) || !Number.isFinite(usdAmount)) return 0;
  let base = roundSize(usdAmount / per, quotedPrice, symbol);
  const step = sizeStep(quotedPrice, symbol);
  let guard = 0;
  while (base > 0 && base * per > usdAmount + 1e-6 && guard < 4) {
    const next = base - step;
    if (!(next > 0)) return 0;
    base = roundSize(next, quotedPrice, symbol);
    guard++;
  }
  return base > 0 ? base : 0;
}

/** Rewrite the field when the trader flips the unit. An empty field stays empty. No price: leave the text. */
export function convertSizeInput(value: string, from: SizeUnit, to: SizeUnit, quotedPrice: number, symbol: string): string {
  if (from === to) return value;
  if (!value) return value;
  const n = Number(value);
  if (!(n > 0) || !(quotedPrice > 0)) return value;
  if (to === "usd") return formatSizeInput(n * usdPerBase(symbol, quotedPrice), 2);
  const base = baseFromUsd(n, quotedPrice, symbol);
  return base > 0 ? formatSizeInput(base, stepDecimals(quotedPrice, symbol)) : "0";
}
