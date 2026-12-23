import type { L2Book } from "./types.js";

/** Default max |book mid − mark| / mark. Commodities are tighter; see bookMarkDivergenceLimit. */
export const DEFAULT_BOOK_MARK_DIVERGENCE = 0.01;
/** A book older than this is not filled against. Matches the stream's trust window. */
export const DEFAULT_BOOK_MAX_AGE_MS = 30_000;

const warnAt = new Map<string, number>();

export interface BookGuardOptions {
  /** Fraction. Default {@link DEFAULT_BOOK_MARK_DIVERGENCE}. */
  maxDivergence?: number;
  /** When set, a book older than this fails with `stale_book`. */
  maxBookAgeMs?: number;
}

/** Passed into the engine when the caller has a mark that is not the book mid. */
export interface FillContext extends BookGuardOptions {
  markPrice?: number;
}

export interface BookCheck {
  ok: boolean;
  reason?: "stale_book" | "book_mark_divergence" | "no_liquidity";
  mid?: number;
  mark: number;
  ageMs: number;
  divergence?: number;
}

export function bookMid(book: L2Book): number | undefined {
  const b = book.bids[0]?.[0];
  const a = book.asks[0]?.[0];
  if (b === undefined || a === undefined || !(b > 0) || !(a > 0)) return undefined;
  return (a + b) / 2;
}

/**
 * Older of the local stamp and the venue timestamp. A future stamp is not stale.
 * The challenge clock is sometimes scripted ahead of the wall clock the provider stamps. Freshness uses the earlier
 * of the two, so a simulated day-roll does not make a live book look ancient. In production they are the same clock.
 */
export function bookAgeMs(book: L2Book, now: number): number {
  const stamps = [book.ts, book.exchangeTs].filter((n): n is number => n !== undefined && Number.isFinite(n));
  if (stamps.length === 0) return Number.POSITIVE_INFINITY;
  const ref = Math.min(now, Date.now());
  return Math.max(0, ...stamps.map((s) => ref - s));
}

export function checkBook(book: L2Book, mark: number, now: number, opts: BookGuardOptions = {}): BookCheck {
  const maxDivergence = opts.maxDivergence ?? DEFAULT_BOOK_MARK_DIVERGENCE;
  const ageMs = bookAgeMs(book, now);
  const mid = bookMid(book);
  if (!(mark > 0) || !Number.isFinite(mark)) return { ok: false, reason: "no_liquidity", mid, mark, ageMs };
  if (opts.maxBookAgeMs !== undefined && ageMs > opts.maxBookAgeMs) return { ok: false, reason: "stale_book", mid, mark, ageMs };
  if (mid === undefined) return { ok: false, reason: "no_liquidity", mark, ageMs };
  const divergence = Math.abs(mid - mark) / mark;
  if (divergence > maxDivergence) return { ok: false, reason: "book_mark_divergence", mid, mark, ageMs, divergence };
  return { ok: true, mid, mark, ageMs, divergence };
}

/**
 * Books a close may walk. A book that fails the guard is left out so the close uses the mark haircut
 * instead of prices the market did not trade.
 */
export function booksSafeToWalk(
  books: ReadonlyMap<string, L2Book>,
  markOf: (symbol: string) => number | undefined,
  now: number,
  optsFor: (symbol: string) => BookGuardOptions,
): Map<string, L2Book> {
  const out = new Map<string, L2Book>();
  for (const [sym, book] of books) {
    const mark = markOf(sym);
    if (mark === undefined || !(mark > 0) || checkBook(book, mark, now, optsFor(sym)).ok) out.set(sym, book);
  }
  return out;
}

/** One line per symbol and reason per 10s. No account ids and no secrets. */
export function warnBookMismatch(info: { symbol: string; mid?: number; mark?: number; ageMs: number; reason: string }, now: number): void {
  if (info.reason !== "book_mark_divergence" && info.reason !== "stale_book") return;
  const key = `${info.symbol}:${info.reason}`;
  const prev = warnAt.get(key) ?? Number.NEGATIVE_INFINITY;
  if (now - prev < 10_000 && now >= prev) return;
  warnAt.set(key, now);
  const fmt = (n: number | undefined) => (n !== undefined && Number.isFinite(n) ? String(n) : "na");
  console.warn(`[garuda] book vs mark market=${info.symbol} mid=${fmt(info.mid)} mark=${fmt(info.mark)} bookAgeMs=${Math.round(info.ageMs)} reason=${info.reason}`);
}

export function resetBookGuardWarnings(): void {
  warnAt.clear();
}
