import { describe, expect, it } from "vitest";
import { acceptBookUpdate, assessStreamBook, exchangeTimestampMs } from "../src/stream-book.js";

const NOW = Date.UTC(2026, 11, 16, 10, 55, 9);
const MORNING = NOW - 12 * 3_600_000;

describe("stream book freshness", () => {
  it("reads Phoenix timestamps in seconds or milliseconds", () => {
    expect(exchangeTimestampMs(1_765_882_509)).toBe(1_765_882_509_000);
    expect(exchangeTimestampMs(1_765_882_509_000)).toBe(1_765_882_509_000);
    expect(exchangeTimestampMs(0)).toBeUndefined();
  });

  it("does not accept a book whose venue time is from the morning, even if the frame just arrived", () => {
    expect(acceptBookUpdate(undefined, 10, MORNING, NOW)).toBe(false);
    expect(acceptBookUpdate(20, 10, NOW - 1_000, NOW)).toBe(false);
    expect(acceptBookUpdate(10, 11, NOW - 1_000, NOW)).toBe(true);
  });

  it("refuses the Pip book: mid 3704 against a mark of 3652, and a morning timestamp", () => {
    const restamped = assessStreamBook({
      now: NOW,
      bookAt: NOW - 500,
      exchangeTs: NOW - 500,
      lastMsgAt: NOW - 100,
      bestBid: 3704.4,
      bestAsk: 3704.6,
      mark: 3652.2,
      markAt: NOW - 200,
    });
    expect(restamped.use).toBe(false);
    if (!restamped.use) expect(restamped.reason).toBe("book_mark_divergence");

    const morning = assessStreamBook({
      now: NOW,
      bookAt: NOW - 500,
      exchangeTs: MORNING,
      lastMsgAt: NOW - 100,
      bestBid: 3652.1,
      bestAsk: 3652.3,
      mark: 3652.2,
      markAt: NOW - 200,
    });
    expect(morning.use).toBe(false);
    if (!morning.use) expect(morning.reason).toBe("stale_book");
  });

  it("still serves a quiet book whose mid matches the mark and whose venue time is inside 30s", () => {
    const quiet = assessStreamBook({
      now: NOW,
      bookAt: NOW - 20_000,
      exchangeTs: NOW - 20_000,
      lastMsgAt: NOW - 1_000,
      bestBid: 3652.1,
      bestAsk: 3652.3,
      mark: 3652.2,
      markAt: NOW - 5_000,
    });
    expect(quiet.use).toBe(true);
  });

  it("does not let another market's heartbeat keep a 45s-old book", () => {
    const other = assessStreamBook({
      now: NOW,
      bookAt: NOW - 45_000,
      exchangeTs: NOW - 45_000,
      lastMsgAt: NOW - 100,
      bestBid: 3652.1,
      bestAsk: 3652.3,
      mark: 3652.2,
      markAt: NOW - 100,
    });
    expect(other.use).toBe(false);
    if (!other.use) expect(other.reason).toBe("stale_book");
  });

  it("does not substitute the book mid when the mark stream has gone quiet", () => {
    const quietMark = assessStreamBook({
      now: NOW,
      bookAt: NOW - 1_000,
      exchangeTs: NOW - 1_000,
      lastMsgAt: NOW - 100,
      bestBid: 3652.1,
      bestAsk: 3652.3,
      mark: 3704,
      markAt: NOW - 60_000,
    });
    expect(quietMark.use).toBe(false);
    if (!quietMark.use) expect(quietMark.reason).toBe("mark_stale");
  });
});
