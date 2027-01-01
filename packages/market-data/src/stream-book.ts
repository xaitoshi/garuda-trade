import { DEFAULT_BOOK_MARK_DIVERGENCE, DEFAULT_BOOK_MAX_AGE_MS } from "@garuda/sim-engine";

/** A frame on any stream within this window means the socket is up. */
export const SOCKET_ALIVE_MS = 3_000;

export type StreamBookReason = "no_book" | "stale_book" | "socket_quiet" | "mark_stale" | "book_mark_divergence";

export interface StreamBookInput {
  now: number;
  /** Local time the book levels were accepted. 0 when none have been. */
  bookAt: number;
  /** Venue timestamp of those levels, ms. */
  exchangeTs?: number;
  /** Local time of the latest frame on the shared socket. */
  lastMsgAt: number;
  bestBid?: number;
  bestAsk?: number;
  mark?: number;
  markAt: number;
}

export type StreamBookDecision =
  | { use: true; mid: number; mark: number; ageMs: number }
  | { use: false; reason: StreamBookReason; ageMs: number; mid?: number; mark?: number; divergence?: number };

/** Phoenix l2 `timestamp` is seconds on the wire and milliseconds after the Rise adapter. Accept either. */
export function exchangeTimestampMs(ts: unknown): number | undefined {
  const raw = typeof ts === "bigint" ? Number(ts) : typeof ts === "number" ? ts : typeof ts === "string" && ts.trim() !== "" ? Number(ts) : NaN;
  if (!Number.isFinite(raw) || raw <= 0) return undefined;
  return raw < 1e12 ? raw * 1000 : raw;
}

/**
 * A frame may replace the stored book only when its venue time is inside the trust window and its slot
 * is not older than the book we already hold. Missing venue time is accepted; the snapshot check still
 * compares mid to mark.
 */
export function acceptBookUpdate(prevSlot: number | undefined, nextSlot: number | undefined, exchangeTs: number | undefined, now: number, maxAgeMs = DEFAULT_BOOK_MAX_AGE_MS): boolean {
  if (exchangeTs !== undefined && now - exchangeTs > maxAgeMs) return false;
  if (prevSlot !== undefined && nextSlot !== undefined && nextSlot < prevSlot) return false;
  return true;
}

/**
 * Whether a streamed book may be served. A book is not current just because some other market ticked,
 * and a fresh local stamp does not rescue a venue timestamp from the morning or a mid that is not the mark.
 */
export function assessStreamBook(s: StreamBookInput, opts?: { maxDivergence?: number; maxAgeMs?: number; socketAliveMs?: number }): StreamBookDecision {
  const maxAge = opts?.maxAgeMs ?? DEFAULT_BOOK_MAX_AGE_MS;
  const maxDiv = opts?.maxDivergence ?? DEFAULT_BOOK_MARK_DIVERGENCE;
  const alive = opts?.socketAliveMs ?? SOCKET_ALIVE_MS;
  const localAge = s.bookAt > 0 ? s.now - s.bookAt : Number.POSITIVE_INFINITY;
  const exchangeAge = s.exchangeTs !== undefined && Number.isFinite(s.exchangeTs) ? s.now - s.exchangeTs : 0;
  const ageMs = Math.max(0, localAge === Number.POSITIVE_INFINITY ? 0 : localAge, exchangeAge);
  const bid = s.bestBid;
  const ask = s.bestAsk;
  const mid = bid !== undefined && ask !== undefined && bid > 0 && ask > 0 ? (bid + ask) / 2 : undefined;
  const staleAge = Math.max(localAge, exchangeAge);
  if (mid === undefined) return { use: false, reason: "no_book", ageMs };
  if (staleAge > maxAge) return { use: false, reason: "stale_book", ageMs: Math.max(0, staleAge), mid, mark: s.mark };
  if (s.now - s.lastMsgAt >= alive) return { use: false, reason: "socket_quiet", ageMs, mid, mark: s.mark };
  const markFresh = s.mark !== undefined && s.mark > 0 && Number.isFinite(s.mark) && s.markAt > 0 && s.now - s.markAt <= maxAge;
  if (!markFresh) return { use: false, reason: "mark_stale", ageMs, mid, mark: s.mark };
  const divergence = Math.abs(mid - s.mark!) / s.mark!;
  if (divergence > maxDiv) return { use: false, reason: "book_mark_divergence", ageMs, mid, mark: s.mark, divergence };
  return { use: true, mid, mark: s.mark!, ageMs };
}
