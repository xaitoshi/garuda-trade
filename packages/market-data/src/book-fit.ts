import { checkBook, warnBookMismatch, type BookCheck, type BookGuardOptions } from "@garuda/sim-engine";
import type { MarketDataProvider, MarketSnapshot } from "./types.js";

/**
 * A book that is too old or too far from the mark is read once more. The second result is what the caller fills
 * against, or refuses.
 */
export async function bookFitForFill(
  market: MarketDataProvider,
  snap: MarketSnapshot,
  now: number,
  opts: BookGuardOptions,
): Promise<{ snap: MarketSnapshot; check: BookCheck }> {
  const symbol = snap.symbol;
  let check = checkBook(snap.book, snap.markPrice, now, opts);
  if (check.ok) return { snap, check };
  warnBookMismatch({ symbol, mid: check.mid, mark: check.mark, ageMs: check.ageMs, reason: check.reason ?? "book_mark_divergence" }, now);
  market.invalidate?.(symbol);
  try {
    const next = await market.snapshot(symbol);
    const again = checkBook(next.book, next.markPrice, now, opts);
    if (!again.ok) warnBookMismatch({ symbol, mid: again.mid, mark: again.mark, ageMs: again.ageMs, reason: again.reason ?? "book_mark_divergence" }, now);
    return { snap: next, check: again };
  } catch {
    return { snap, check };
  }
}
