import { describe, expect, it } from "vitest";
import { runBacktest, rsiSeries, signalsFromTemplate, type CandleBar, type SimOrder } from "../src/trading/backtest.js";
import { summarizeBacktest } from "../src/trading/stats.js";
import { backtestBody } from "../src/trading/schemas.js";

const H = 3_600_000;
const ZERO = { takerFeeRate: 0, makerFeeRate: 0 };
const bar = (i: number, open: number, high = open, low = open, close = open): CandleBar => ({ time: Date.UTC(2026, 0, 1) + i * H, open, high, low, close });
const T = (i: number) => Date.UTC(2026, 0, 1) + i * H;

function run(candles: CandleBar[], orders: SimOrder[], fees = ZERO) {
  return runBacktest({ symbol: "SOL", tier: "squire", barMs: H, spreadBps: 0, slippageBps: 0, fees, candles, orders });
}

describe("rsiSeries", () => {
  it("matches a hand computed Wilder RSI", () => {
    const r = rsiSeries([10, 11, 10, 9, 10], 2);
    expect(r[0]).toBeUndefined();
    expect(r[1]).toBeUndefined();
    expect(r[2]).toBeCloseTo(50, 6);
    expect(r[3]).toBeCloseTo(25, 6);
    expect(r[4]).toBeCloseTo(62.5, 6);
  });
  it("is 100 on a rising series and 50 on a flat one", () => {
    expect(rsiSeries([1, 2, 3, 4, 5, 6], 3).at(-1)).toBe(100);
    expect(rsiSeries([5, 5, 5, 5, 5, 5], 3).at(-1)).toBe(50);
  });
});

describe("percent stop and take profit", () => {
  it("sets a long stop and target from the actual fill price", () => {
    const candles = [bar(0, 100), bar(1, 100, 100, 100, 100), bar(2, 100, 105, 99, 104)];
    const out = run(candles, [{ ts: T(0), side: "buy", size: 1, type: "market", stopLossPct: 2, takeProfitPct: 4 }]);
    expect(out.trades.map((t) => t.reason)).toEqual(["market", "target"]);
    expect(out.trades[1]!.price).toBeCloseTo(104, 6);
    expect(out.trades[1]!.realizedPnl).toBeCloseTo(4, 6);
  });

  it("measures the percent from the fill after spread and slippage, not the signal close", () => {
    const candles = [bar(0, 100), bar(1, 100, 100, 100, 100), bar(2, 100, 101, 90, 90)];
    const out = runBacktest({
      symbol: "SOL", tier: "squire", barMs: H, spreadBps: 0, slippageBps: 100, fees: ZERO, candles,
      orders: [{ ts: T(0), side: "buy", size: 1, type: "market", stopLossPct: 2 }],
    });
    const fill = out.trades[0]!.price;
    expect(fill).toBeCloseTo(101, 6);
    expect(out.trades[1]!.reason).toBe("stop");
    // the stop sits 2% under the fill; the stop fill is a taker sell, worse by the same slippage
    expect(out.trades[1]!.price).toBeCloseTo(fill * 0.98 * 0.99, 6);
  });

  it("fills the stop, not the target, when both sit inside one bar", () => {
    const candles = [bar(0, 100), bar(1, 100, 100, 100, 100), bar(2, 100, 106, 97, 100)];
    const out = run(candles, [{ ts: T(0), side: "buy", size: 1, type: "market", stopLossPct: 2, takeProfitPct: 4 }]);
    expect(out.trades.map((t) => t.reason)).toEqual(["market", "stop"]);
    expect(out.trades[1]!.realizedPnl).toBeLessThan(0);
  });

  it("mirrors the stop and target for a short", () => {
    const stopped = run(
      [bar(0, 100), bar(1, 100), bar(2, 100, 103, 99, 102)],
      [{ ts: T(0), side: "sell", size: 1, type: "market", stopLossPct: 2, takeProfitPct: 4 }],
    );
    expect(stopped.trades.map((t) => t.reason)).toEqual(["market", "stop"]);
    expect(stopped.trades[1]!.side).toBe("buy");
    expect(stopped.trades[1]!.price).toBeCloseTo(102, 6);
    expect(stopped.trades[1]!.realizedPnl).toBeCloseTo(-2, 6);
    const won = run(
      [bar(0, 100), bar(1, 100), bar(2, 100, 101, 95, 96)],
      [{ ts: T(0), side: "sell", size: 1, type: "market", stopLossPct: 2, takeProfitPct: 4 }],
    );
    expect(won.trades.map((t) => t.reason)).toEqual(["market", "target"]);
    expect(won.trades[1]!.price).toBeCloseTo(96, 6);
  });

  it("an absolute stop beats the percent", () => {
    const out = run(
      [bar(0, 100), bar(1, 100), bar(2, 100, 100, 90, 90)],
      [{ ts: T(0), side: "buy", size: 1, type: "market", stopLoss: 95, stopLossPct: 1 }],
    );
    expect(out.trades[1]!.price).toBeCloseTo(95, 6);
  });
});

describe("ifFlat entries", () => {
  it("skips an entry while a position is open and re-enters after a stop", () => {
    const candles = [bar(0, 100), bar(1, 100), bar(2, 100), bar(3, 100, 100, 97, 98), bar(4, 98), bar(5, 98)];
    const e = (i: number): SimOrder => ({ ts: T(i), side: "buy", size: 1, type: "market", ifFlat: true, stopLossPct: 2 });
    const out = run(candles, [e(0), e(1), e(3)]);
    // bar1 entry fills, e(1) is skipped while long, the stop hits in bar 3, e(3) re-enters on bar 4
    expect(out.trades.map((t) => t.reason)).toEqual(["market", "stop", "market"]);
    expect(out.trades[2]!.ts).toBe(T(4));
  });
});

describe("rsi template", () => {
  // 30 flat-ish bars, a sharp drop (RSI under 30), then a rebound
  const closes = [...Array(20).fill(100), 97, 94, 91, 88, 85, 82, 80, 84, 90, 96, 102, 108];
  const bars = closes.map((c, i) => bar(i, i === 0 ? c : closes[i - 1]!, Math.max(c, closes[i - 1] ?? c) + 0.5, Math.min(c, closes[i - 1] ?? c) - 0.5, c));

  it("enters long when RSI crosses below the entry level, with the bracket attached", () => {
    const orders = signalsFromTemplate("rsi", { entryBelow: 30, stopLossPct: 2, takeProfitPct: 4 }, bars, 5000);
    const entries = orders.filter((o) => o.ifFlat);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ side: "buy", type: "market", stopLossPct: 2, takeProfitPct: 4, ifFlat: true });
    const rsi = rsiSeries(bars.map((b) => b.close), 14);
    const idx = bars.findIndex((b) => b.time === entries[0]!.ts);
    expect(rsi[idx]!).toBeLessThan(30);
    expect(rsi[idx - 1]!).toBeGreaterThanOrEqual(30);
    // with a stop and a target and no exitLevel, there is no RSI exit
    expect(orders.filter((o) => o.reduceOnly)).toHaveLength(0);
  });

  it("exits at the RSI exit level when there is no bracket", () => {
    const orders = signalsFromTemplate("rsi", { entryBelow: 30 }, bars, 5000);
    expect(orders.filter((o) => o.reduceOnly).length).toBe(1);
    const out = run(bars, orders);
    expect(out.trades.map((t) => t.side)).toEqual(["buy", "sell"]);
    const rsi = rsiSeries(bars.map((b) => b.close), 14);
    const exitBar = bars.findIndex((b, i) => i > 0 && rsi[i - 1]! < 50 && rsi[i]! >= 50 && b.time > out.trades[0]!.ts);
    expect(out.trades[1]!.ts).toBe(bars[exitBar + 1]!.time);
  });

  it("goes short when RSI crosses above the upper level", () => {
    const up = [...Array(20).fill(100), 103, 106, 109, 112, 115, 118, 120, 116, 110];
    const upBars = up.map((c, i) => bar(i, i === 0 ? c : up[i - 1]!, Math.max(c, up[i - 1] ?? c) + 0.5, Math.min(c, up[i - 1] ?? c) - 0.5, c));
    const orders = signalsFromTemplate("rsi", { side: "short", entryAbove: 70, stopLossPct: 3 }, upBars, 5000);
    expect(orders.filter((o) => o.ifFlat).map((o) => o.side)).toEqual(["sell"]);
    expect(orders.filter((o) => o.side === "buy" && !o.reduceOnly)).toHaveLength(0);
  });

  it("long only by default: no short entries", () => {
    const up = [...Array(20).fill(100), 103, 106, 109, 112, 115, 118, 120];
    const upBars = up.map((c, i) => bar(i, i === 0 ? c : up[i - 1]!, Math.max(c, up[i - 1] ?? c) + 0.5, Math.min(c, up[i - 1] ?? c) - 0.5, c));
    expect(signalsFromTemplate("rsi", {}, upBars, 5000).filter((o) => o.side === "sell" && o.ifFlat)).toHaveLength(0);
  });
});

describe("ma_cross and breakout sides", () => {
  const wave = (n: number) => Array.from({ length: n }, (_, i) => 100 + 10 * Math.sin(i / 3));
  const bars = wave(80).map((c, i, a) => bar(i, i ? a[i - 1]! : c, c + 1, c - 1, c));

  it("long keeps the original behaviour: buys the up cross and sells the down cross", () => {
    const orders = signalsFromTemplate("ma_cross", { fast: 3, slow: 8 }, bars, 5000);
    expect(orders.some((o) => o.side === "buy" && o.ifFlat)).toBe(true);
    expect(orders.every((o) => o.side === "buy" ? o.ifFlat === true : o.reduceOnly === true)).toBe(true);
  });

  it("short sells the down cross and covers on the up cross", () => {
    const orders = signalsFromTemplate("ma_cross", { fast: 3, slow: 8, side: "short" }, bars, 5000);
    expect(orders.some((o) => o.side === "sell" && o.ifFlat)).toBe(true);
    expect(orders.filter((o) => o.side === "buy").every((o) => o.reduceOnly)).toBe(true);
  });

  it("both flips at every cross", () => {
    const orders = signalsFromTemplate("ma_cross", { fast: 3, slow: 8, side: "both" }, bars, 5000);
    expect(orders.some((o) => o.side === "buy" && o.ifFlat)).toBe(true);
    expect(orders.some((o) => o.side === "sell" && o.ifFlat)).toBe(true);
    const out = run(bars, orders);
    expect(out.trades.length).toBeGreaterThan(2);
  });

  it("breakout short sells a break of the low", () => {
    const down = [...Array(10).fill(100), 99, 97, 95, 92];
    const dBars = down.map((c, i) => bar(i, c, c + 0.2, c - 0.2, c));
    const orders = signalsFromTemplate("breakout", { lookback: 5, side: "short" }, dBars, 5000);
    expect(orders[0]).toMatchObject({ side: "sell", ifFlat: true });
  });
});

describe("summarizeBacktest", () => {
  it("counts round trips, wins, fees and the worst equity fall", () => {
    const candles = [bar(0, 100), bar(1, 100), bar(2, 110), bar(3, 110), bar(4, 100), bar(5, 100), bar(6, 90)];
    const orders: SimOrder[] = [
      { ts: T(0), side: "buy", size: 10, type: "market" },
      { ts: T(2), side: "sell", size: 10, type: "market", reduceOnly: true },
      { ts: T(3), side: "buy", size: 10, type: "market" },
      { ts: T(5), side: "sell", size: 10, type: "market", reduceOnly: true },
    ];
    const out = run(candles, orders, { takerFeeRate: 0.001, makerFeeRate: 0 });
    const s = summarizeBacktest(out);
    expect(s.roundTrips).toBe(2);
    expect(s.wins).toBe(1);
    expect(s.losses).toBe(1);
    expect(s.winRate).toBe(0.5);
    expect(s.fills).toBe(4);
    expect(s.fees).toBeCloseTo(out.trades.reduce((a, t) => a + t.fee, 0), 2);
    expect(s.pnl).toBeCloseTo(out.endingBalance - out.startingBalance, 2);
    expect(s.maxDrawdown).toBeGreaterThan(0);
    expect(s.maxDrawdownPct).toBeGreaterThan(0);
    expect(s.openPosition).toBe(false);
  });

  it("reports no win rate before any round trip and flags an open position", () => {
    const out = run([bar(0, 100), bar(1, 100), bar(2, 101)], [{ ts: T(0), side: "buy", size: 1, type: "market" }]);
    const s = summarizeBacktest(out);
    expect(s.winRate).toBeNull();
    expect(s.roundTrips).toBe(0);
    expect(s.openPosition).toBe(true);
  });
});

describe("backtest body schema", () => {
  const base = { symbol: "BTC", timeframe: "1h", from: 1, to: 2, tier: "squire" };
  it("accepts the new template fields", () => {
    const ok = backtestBody.safeParse({ ...base, template: { name: "rsi", period: 14, entryBelow: 30, side: "both", stopLossPct: 2, takeProfitPct: 4 } });
    expect(ok.success).toBe(true);
  });
  it("rejects unknown and out of range fields", () => {
    expect(backtestBody.safeParse({ ...base, template: { name: "rsi", leverage: 50 } }).success).toBe(false);
    expect(backtestBody.safeParse({ ...base, template: { name: "rsi", stopLossPct: 0 } }).success).toBe(false);
    expect(backtestBody.safeParse({ ...base, template: { name: "rsi", stopLossPct: 80 } }).success).toBe(false);
    expect(backtestBody.safeParse({ ...base, template: { name: "macd" } }).success).toBe(false);
  });
});
