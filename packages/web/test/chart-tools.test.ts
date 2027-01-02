import { describe, expect, it } from "vitest";
import { autoPrecision, barChanges, chartDate, periodOf } from "../src/lib/chartData";
import { countdown } from "../src/lib/timeframes";
import { chartTypeFromStored, drawingsFromStored, indicatorsFromStored, paneCount, toggled } from "../src/lib/chartTools";

const bar = (time: number, close = 1) => ({ time, open: 1, high: 2, low: 0.5, close, volume: 3 });

describe("bars that change on the chart", () => {
  const drawn = [bar(3), bar(4), bar(5)];
  it("splits older history from the live end", () => {
    const next = [bar(1), bar(2), bar(3), bar(4), bar(5, 9), bar(6)];
    const d = barChanges(drawn, next)!;
    expect(d.older.map((k) => k.time)).toEqual([1, 2]);
    expect(d.newer.map((k) => [k.time, k.close])).toEqual([[5, 9], [6, 1]]);
  });
  it("asks for a refill when a finished bar was revised or the bars do not join", () => {
    expect(barChanges(drawn, [bar(3), bar(4, 7), bar(5)])).toBeNull();
    expect(barChanges(drawn, [bar(8), bar(9)])).toBeNull();
    expect(barChanges(drawn, [bar(4, 7), bar(5), bar(6)])).toBeNull();
    expect(barChanges([], drawn)).toBeNull();
  });
  it("keeps what is drawn when the newest bar pushed the oldest one out of the answer", () => {
    expect(barChanges(drawn, [bar(4), bar(5, 9), bar(6)])).toEqual({ older: [], newer: [bar(5, 9), bar(6)] });
  });
  it("counts down to the close of the bar", () => {
    expect([countdown(299_000), countdown(11_099_000), countdown(-5)]).toEqual(["04:59", "03:04:59", "00:00"]);
  });
  it("reads the time frame and the decimals", () => {
    expect(periodOf([bar(0), bar(900_000)])).toEqual({ type: "minute", span: 15 });
    expect(periodOf([bar(0), bar(14_400_000)])).toEqual({ type: "hour", span: 4 });
    expect(periodOf([bar(0), bar(86_400_000)])).toEqual({ type: "day", span: 1 });
    expect([autoPrecision(93), autoPrecision(0.42), autoPrecision(0.0004)]).toEqual([2, 4, 6]);
  });
});

it("writes chart dates the short way, in UTC", () => {
  const t = Date.UTC(2026, 11, 28, 20, 5);
  expect(["HH:mm", "MM-DD", "YYYY-MM", "YYYY", "YYYY-MM-DD HH:mm"].map((x) => chartDate(t, x))).toEqual(["20:05", "28 Dec", "Dec 2026", "2026", "28 Dec 20:05"]);
});

describe("chart tools kept in the browser", () => {
  it("falls back to candles for an unknown chart type", () => {
    expect([chartTypeFromStored("area"), chartTypeFromStored("x"), chartTypeFromStored(null)]).toEqual(["area", "candle_solid", "candle_solid"]);
  });
  it("keeps two panes at most: a third replaces the oldest", () => {
    const two = toggled(toggled(["VOL"], "RSI"), "MACD");
    expect(paneCount(two)).toBe(2);
    expect(toggled(two, "KDJ")).toEqual(["VOL", "MACD", "KDJ"]);
    expect(toggled(two, "RSI")).toEqual(["VOL", "MACD"]);
  });
  it("falls back on junk and drops what it does not know", () => {
    expect(indicatorsFromStored("{")).toEqual(["VOL", "MA"]);
    expect(indicatorsFromStored('["RSI","nope"]')).toEqual(["RSI"]);
    expect(indicatorsFromStored("[]")).toEqual([]);
    expect(drawingsFromStored("nope")).toEqual([]);
    expect(drawingsFromStored('[{"name":"segment","points":[{"timestamp":1,"value":2}]},{"name":"evil","points":[]},{"name":"brush","points":[{"timestamp":null,"value":1}]}]')).toHaveLength(1);
  });
});
