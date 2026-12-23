/**
 * Per-pair leverage lock for the order ticket. The number is a sizing aid only:
 * it is not sent with the order. Storage follows garuda.sizeUnit.
 */

export function normSymbol(symbol: string): string {
  return symbol.trim().toUpperCase().replace(/-?PERP$/, "");
}

export function leverageLockKey(symbol: string): string {
  return `garuda.leverageLock.${normSymbol(symbol)}`;
}

type Kv = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
};

function browserStorage(): Kv | undefined {
  try {
    const s = globalThis.localStorage;
    if (s && typeof s.getItem === "function") return s;
  } catch {
    /* private mode, or no window */
  }
  return undefined;
}

/** Positive integer, or unlocked. Junk, a missing key, and a storage throw are unlocked. */
export function readLeverageLock(symbol: string, storage?: Kv): number | undefined {
  try {
    const raw = (storage ?? browserStorage())?.getItem(leverageLockKey(symbol));
    if (raw == null) return undefined;
    if (!/^[1-9]\d*$/.test(raw.trim())) return undefined;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 1 ? n : undefined;
  } catch {
    return undefined;
  }
}

/** Remember the pair. Only a positive integer is written. A storage throw leaves the slider usable. */
export function writeLeverageLock(symbol: string, leverage: number, storage?: Kv): void {
  try {
    const n = Math.round(leverage);
    if (!Number.isInteger(n) || n < 1) return;
    (storage ?? browserStorage())?.setItem(leverageLockKey(symbol), String(n));
  } catch {
    /* private mode */
  }
}

export function clearLeverageLock(symbol: string, storage?: Kv): void {
  try {
    (storage ?? browserStorage())?.removeItem?.(leverageLockKey(symbol));
  } catch {
    /* private mode */
  }
}

/**
 * Leverage the ticket sizes with. A lock wins over the session value.
 * Never above the market cap, and never below 1×. Unlocked session 5 at a 10× cap stays 5.
 */
export function resolveTicketLeverage(session: number, stored: number | undefined, cap: number): number {
  const chosen = stored ?? session;
  const value = Number.isFinite(chosen) ? chosen : 5;
  const limit = Number.isFinite(cap) && cap >= 1 ? cap : 1;
  return Math.min(Math.max(1, Math.round(value)), Math.floor(limit));
}

function oneDecimal(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "0.0";
  return n.toFixed(1);
}

/**
 * Line under the size rail.
 * A rail percentage is that share of the ticket leverage ("100% = 1.0× equity").
 * A typed size is notional divided by equity. An empty field shows what 100% will open.
 */
export function sizeLeverageReadout(input: { pct: number | null; notional: number; equity: number; ticketLeverage: number; sized?: boolean }): string {
  const lev = Number.isFinite(input.ticketLeverage) ? input.ticketLeverage : 0;
  if (input.pct !== null && Number.isFinite(input.pct)) {
    const p = Math.min(1, Math.max(0, input.pct));
    return `${Math.round(p * 100)}% = ${oneDecimal(p * lev)}× equity`;
  }
  const sized = input.sized ?? input.notional > 0;
  if (sized && input.notional > 0 && input.equity > 0) return `≈ ${oneDecimal(input.notional / input.equity)}× equity`;
  if (sized) return "≈ —";
  return `100% = ${oneDecimal(lev)}× equity`;
}
