import { describe, expect, it } from "vitest";
import { bracketPnl, bracketPnlPct, chartBracket, formatBracketPct, formatBracketUsd, tagPnl, ticketBracketEstimate, ticketEntryPrice } from "../src/lib/bracketPnl";

describe("bracket PnL", () => {
  it("a long profits above the entry and loses below it", () => {
    // 2 units, entry 100. TP at 124.10 is +$48.20. SL at 89.45 is -$21.10.
    expect(bracketPnl("long", 100, 124.1, 2)).toBeCloseTo(48.2);
    expect(bracketPnl("long", 100, 89.45, 2)).toBeCloseTo(-21.1);
    expect(bracketPnlPct("long", 100, 124.1)).toBeCloseTo(24.1);
    expect(bracketPnlPct("long", 100, 89.45)).toBeCloseTo(-10.55);
    expect(formatBracketUsd(48.2)).toBe("+$48.20");
    expect(formatBracketUsd(-21.1)).toBe("-$21.10");
    expect(formatBracketPct(24.1)).toBe("+24.10%");
    expect(formatBracketPct(-10.55)).toBe("-10.55%");
  });

  it("a short flips the sign: profit below the entry, loss above it", () => {
    expect(bracketPnl("short", 100, 89.45, 2)).toBeCloseTo(21.1);
    expect(bracketPnl("short", 100, 124.1, 2)).toBeCloseTo(-48.2);
    expect(bracketPnlPct("short", 100, 90)).toBeCloseTo(10);
    expect(bracketPnlPct("short", 100, 110)).toBeCloseTo(-10);
    expect(formatBracketUsd(21.1)).toBe("+$21.10");
    expect(formatBracketUsd(-48.2)).toBe("-$48.20");
  });

  it("does not invent a number for an empty or invalid input", () => {
    expect(bracketPnl("long", 100, 110, 0)).toBeUndefined();
    expect(bracketPnl("long", 0, 110, 1)).toBeUndefined();
    expect(bracketPnl("short", 100, 0, 1)).toBeUndefined();
    expect(bracketPnl("long", 100, Number.NaN, 1)).toBeUndefined();
    expect(bracketPnl("long", 100, 110, -1)).toBeUndefined();
    expect(bracketPnlPct("short", 0, 90)).toBeUndefined();
  });
});

describe("chart tag PnL", () => {
  const long = { side: "long" as const, entryPrice: 100 };
  const short = { side: "short" as const, entryPrice: 200 };

  it("prices a long TP as profit and a long SL as a loss, using remaining size", () => {
    const tp = chartBracket("tp", long, 2);
    const sl = chartBracket("sl", long, 2);
    expect(tagPnl(tp, 124.1)).toBeCloseTo(48.2);
    expect(tagPnl(sl, 89.45)).toBeCloseTo(-21.1);
    // a partial fill: remaining 0.5, not the original 2
    expect(tagPnl(chartBracket("tp", long, 0.5), 110)).toBeCloseTo(5);
  });

  it("prices a short TP as profit and a short SL as a loss", () => {
    expect(tagPnl(chartBracket("tp", short, 3), 180)).toBeCloseTo(60);
    expect(tagPnl(chartBracket("sl", short, 3), 210)).toBeCloseTo(-30);
  });

  it("follows the dragged price and stays off entry orders", () => {
    const tp = chartBracket("tp", long, 2);
    expect(tagPnl(tp, 124.1)).toBeCloseTo(48.2);
    expect(tagPnl(tp, 110)).toBeCloseTo(20); // preview while the tag is dragged
    expect(chartBracket("buy", long, 2)).toBeUndefined();
    expect(chartBracket("sell", short, 2)).toBeUndefined();
    expect(chartBracket("stop", long, 2)).toBeUndefined();
    expect(chartBracket("tp", undefined, 2)).toBeUndefined();
    expect(chartBracket("sl", long, 0)).toBeUndefined();
    expect(tagPnl(undefined, 110)).toBeUndefined();
  });
});

describe("ticket bracket estimate", () => {
  it("uses the limit for a limit order and the mark for a market order", () => {
    expect(ticketEntryPrice("limit", 100, 105, 0)).toBe(105);
    expect(ticketEntryPrice("market", 100, 0, 0)).toBe(100);
    expect(ticketEntryPrice("stop", 100, 0, 110)).toBe(110);
    expect(ticketEntryPrice("limit", 100, 0, 0)).toBeUndefined();
    expect(ticketEntryPrice("market", 0, 0, 0)).toBeUndefined();
  });

  it("shows a long loss at the stop and a short profit at the target, and hides a bad input", () => {
    const sl = ticketBracketEstimate({ side: "long", entry: 100, exit: 89.45, size: 2, wrongSide: false, reduceOnly: false });
    expect(sl).toMatchObject({ pnl: expect.closeTo(-21.1), pct: expect.closeTo(-10.55) });
    const tp = ticketBracketEstimate({ side: "short", entry: 100, exit: 90, size: 2, wrongSide: false, reduceOnly: false });
    expect(tp?.pnl).toBeCloseTo(20);
    expect(ticketBracketEstimate({ side: "long", entry: 100, exit: 110, size: 2, wrongSide: true, reduceOnly: false })).toBeUndefined();
    expect(ticketBracketEstimate({ side: "long", entry: 100, exit: 90, size: 2, wrongSide: false, reduceOnly: true })).toBeUndefined();
    expect(ticketBracketEstimate({ side: "long", entry: undefined, exit: 90, size: 2, wrongSide: false, reduceOnly: false })).toBeUndefined();
    expect(ticketBracketEstimate({ side: "long", entry: 100, exit: 90, size: 2, wrongSide: false, reduceOnly: false, blocked: true })).toBeUndefined();
    expect(ticketBracketEstimate({ side: "long", entry: 100, exit: 90, size: 0, wrongSide: false, reduceOnly: false })).toBeUndefined();
  });
});
