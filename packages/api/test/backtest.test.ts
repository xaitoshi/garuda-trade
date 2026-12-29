import { describe, expect, it } from "vitest";
import { PHOENIX_FEES } from "@garuda/sim-engine";
import { runBacktest, signalsFromTemplate, type CandleBar } from "../src/trading/backtest.js";

const ZERO = { takerFeeRate: 0, makerFeeRate: 0 };
const bar = (time: number, open: number, high = open, low = open, close = open): CandleBar => ({ time, open, high, low, close });

function run(opts: Partial<Parameters<typeof runBacktest>[0]> & Pick<Parameters<typeof runBacktest>[0], "candles" | "orders">) {
  return runBacktest({
    symbol: "SOL",
    tier: "squire",
    barMs: 3_600_000,
    spreadBps: 0,
    slippageBps: 0,
    fees: ZERO,
    ...opts,
  });
}

describe("backtest rules", () => {
  it("passes when the closed target, flat book, and 3 UTC days all hold", () => {
    const candles: CandleBar[] = [];
    const orders = [];
    for (let day = 1; day <= 3; day++) {
      const open = Date.UTC(2026, 0, day, 10);
      const close = Date.UTC(2026, 0, day, 14);
      candles.push(bar(open, 100), bar(close, 120));
      orders.push({ ts: open - 1, side: "buy" as const, size: 10, type: "market" as const });
      orders.push({ ts: open, side: "sell" as const, size: 10, type: "market" as const, reduceOnly: true });
    }
    const result = run({ candles, orders });
    expect(result.passed).toBe(true);
    expect(result.status).toBe("passed");
    expect(result.endingBalance).toBe(5600);
    for (const id of ["profit_target", "flat_book", "min_trading_days", "daily_loss", "max_drawdown"]) {
      expect(result.rules.find((r) => r.id === id)?.passed, id).toBe(true);
    }
    expect(result.rules.find((r) => r.id === "min_trading_days")?.at).toBeTypeOf("number");
    expect(result.rules.find((r) => r.id === "best_day")).toBeUndefined();
  });

  it("lets Pixel Knight and Squire pass when one day is all of the profit", () => {
    const candles: CandleBar[] = [];
    const orders = [];
    const moves = [40, 0, 0];
    for (let day = 1; day <= 3; day++) {
      const open = Date.UTC(2026, 0, day, 10);
      const close = Date.UTC(2026, 0, day, 14);
      candles.push(bar(open, 100), bar(close, 100 + moves[day - 1]!));
      orders.push({ ts: open - 1, side: "buy" as const, size: 10, type: "market" as const });
      orders.push({ ts: open, side: "sell" as const, size: 10, type: "market" as const, reduceOnly: true });
    }
    const pixel = run({ candles, orders, tier: "pixel_knight" });
    expect(pixel.rules.find((r) => r.id === "profit_target")?.passed).toBe(true);
    expect(pixel.rules.find((r) => r.id === "best_day")).toBeUndefined();
    expect(pixel.passed).toBe(true);

    const squireMoves = [80, 0, 0];
    const squireCandles: CandleBar[] = [];
    const squireOrders = [];
    for (let day = 1; day <= 3; day++) {
      const open = Date.UTC(2026, 0, day, 10);
      const close = Date.UTC(2026, 0, day, 14);
      squireCandles.push(bar(open, 100), bar(close, 100 + squireMoves[day - 1]!));
      squireOrders.push({ ts: open - 1, side: "buy" as const, size: 10, type: "market" as const });
      squireOrders.push({ ts: open, side: "sell" as const, size: 10, type: "market" as const, reduceOnly: true });
    }
    const squire = run({ candles: squireCandles, orders: squireOrders, tier: "squire" });
    expect(squire.rules.find((r) => r.id === "profit_target")?.passed).toBe(true);
    expect(squire.rules.find((r) => r.id === "best_day")).toBeUndefined();
    expect(squire.passed).toBe(true);
  });

  it("passes when one day is more than half of profitable days", () => {
    const candles: CandleBar[] = [];
    const orders = [];
    const moves = [40, 5, 5];
    for (let day = 1; day <= 3; day++) {
      const open = Date.UTC(2026, 0, day, 10);
      const close = Date.UTC(2026, 0, day, 14);
      candles.push(bar(open, 100), bar(close, 100 + moves[day - 1]!));
      orders.push({ ts: open - 1, side: "buy" as const, size: 10, type: "market" as const });
      orders.push({ ts: open, side: "sell" as const, size: 10, type: "market" as const, reduceOnly: true });
    }
    const result = run({ candles, orders });
    expect(result.rules.find((r) => r.id === "profit_target")?.passed).toBe(true);
    expect(result.rules.find((r) => r.id === "min_trading_days")?.passed).toBe(true);
    expect(result.rules.find((r) => r.id === "flat_book")?.passed).toBe(true);
    expect(result.rules.find((r) => r.id === "best_day")).toBeUndefined();
    expect(result.passed).toBe(true);
  });

  it("fails the 3-day rule when the profit is spread over only two days", () => {
    const candles: CandleBar[] = [];
    const orders = [];
    for (let day = 1; day <= 2; day++) {
      const open = Date.UTC(2026, 0, day, 10);
      const close = Date.UTC(2026, 0, day, 14);
      candles.push(bar(open, 100), bar(close, 125));
      orders.push({ ts: open - 1, side: "buy" as const, size: 10, type: "market" as const });
      orders.push({ ts: open, side: "sell" as const, size: 10, type: "market" as const, reduceOnly: true });
    }
    const result = run({ candles, orders });
    expect(result.rules.find((r) => r.id === "profit_target")?.passed).toBe(true);
    expect(result.rules.find((r) => r.id === "best_day")).toBeUndefined();
    expect(result.rules.find((r) => r.id === "min_trading_days")?.passed).toBe(false);
    expect(result.passed).toBe(false);
  });

  it("fails the flat-book rule when the target is met and a position is still open", () => {
    const candles: CandleBar[] = [];
    const orders = [];
    for (let day = 1; day <= 3; day++) {
      const open = Date.UTC(2026, 0, day, 10);
      const close = Date.UTC(2026, 0, day, 14);
      candles.push(bar(open, 100), bar(close, 120));
      orders.push({ ts: open - 1, side: "buy" as const, size: 10, type: "market" as const });
      orders.push({ ts: open, side: "sell" as const, size: 10, type: "market" as const, reduceOnly: true });
    }
    const lastOpen = Date.UTC(2026, 0, 3, 10);
    orders.push({ ts: lastOpen + 1, side: "buy" as const, size: 1, type: "market" as const });
    const result = run({ candles, orders });
    expect(result.rules.find((r) => r.id === "profit_target")?.passed).toBe(true);
    expect(result.rules.find((r) => r.id === "min_trading_days")?.passed).toBe(true);
    expect(result.rules.find((r) => r.id === "flat_book")?.passed).toBe(false);
    expect(result.passed).toBe(false);
  });

  it("locks daily loss when an adverse wick touches the 3% floor, and records when", () => {
    const t0 = Date.UTC(2026, 0, 1, 10);
    const t1 = t0 + 3_600_000;
    const result = run({
      candles: [bar(t0, 100), bar(t1, 100, 100, 96, 96)],
      orders: [{ ts: t0 - 1, side: "buy", size: 50, type: "market" }],
    });
    const daily = result.rules.find((r) => r.id === "daily_loss")!;
    expect(daily.passed).toBe(false);
    expect(daily.at).toBe(t1);
    expect(result.rules.find((r) => r.id === "max_drawdown")?.passed).toBe(true);
    expect(result.status).toBe("active");
    expect(result.passed).toBe(false);
  });

  it("fails static max drawdown once the daily floor has dropped below it", () => {
    const candles: CandleBar[] = [];
    const orders = [];
    for (const day of [1, 2]) {
      const open = Date.UTC(2026, 0, day, 10);
      const close = Date.UTC(2026, 0, day, 14);
      candles.push(bar(open, 100), bar(close, 99));
      orders.push({ ts: open - 1, side: "buy" as const, size: 100, type: "market" as const });
      orders.push({ ts: open, side: "sell" as const, size: 100, type: "market" as const, reduceOnly: true });
    }
    const d3 = Date.UTC(2026, 0, 3, 10);
    const wick = Date.UTC(2026, 0, 3, 14);
    candles.push(bar(d3, 100), bar(wick, 100, 100, 97, 97));
    orders.push({ ts: wick - 3_600_000, side: "buy" as const, size: 100, type: "market" as const });
    const result = run({ candles, orders });
    expect(result.rules.find((r) => r.id === "daily_loss")?.passed).toBe(true);
    const dd = result.rules.find((r) => r.id === "max_drawdown")!;
    expect(dd.passed).toBe(false);
    expect(dd.at).toBe(wick);
    expect(result.status).toBe("wounded");
  });
});

describe("fill model", () => {
  it("assumes the stop fills when a stop and a target are both inside the bar", () => {
    const t0 = Date.UTC(2026, 0, 2, 10);
    const t1 = t0 + 3_600_000;
    const result = run({
      candles: [bar(t0, 100), bar(t1, 100, 102, 98, 100)],
      orders: [{ ts: t0 - 1, side: "buy", size: 1, type: "market", stopLoss: 99, takeProfit: 101 }],
    });
    expect(result.trades.map((t) => t.reason)).toEqual(["market", "stop"]);
    expect(result.trades[1]!.price).toBeCloseTo(99, 8);
    expect(result.trades[1]!.realizedPnl).toBeCloseTo(-1, 8);
    expect(result.status).toBe("active");
  });

  it("fills a buy limit only when price trades through it", () => {
    const t0 = Date.UTC(2026, 0, 2, 10);
    const t1 = t0 + 3_600_000;
    const touch = run({
      candles: [bar(t0, 101, 101, 100, 100.5)],
      orders: [{ ts: t0 - 1, side: "buy", size: 1, type: "limit", limitPrice: 100 }],
    });
    expect(touch.trades).toHaveLength(0);
    const through = run({
      candles: [bar(t0, 101, 101, 100, 100.5), bar(t1, 101, 101, 99.5, 100)],
      orders: [{ ts: t0 - 1, side: "buy", size: 1, type: "limit", limitPrice: 100 }],
    });
    expect(through.trades).toHaveLength(1);
    expect(through.trades[0]).toMatchObject({ price: 100, reason: "limit", liquidity: "maker" });
  });

  it("charges half the spread, slippage, and the Phoenix taker fee on a market fill", () => {
    const t0 = Date.UTC(2026, 0, 2, 10);
    const result = runBacktest({
      symbol: "SOL",
      tier: "squire",
      barMs: 3_600_000,
      spreadBps: 10,
      slippageBps: 4,
      fees: PHOENIX_FEES,
      candles: [bar(t0, 100)],
      orders: [{ ts: t0 - 1, side: "buy", size: 2, type: "market" }],
    });
    const price = 100 * (1 + 9 / 10_000);
    expect(result.trades[0]!.price).toBeCloseTo(price, 8);
    expect(result.trades[0]!.fee).toBeCloseTo(price * 2 * PHOENIX_FEES.takerFeeRate, 8);
    expect(result.fillModel.caveat).toMatch(/approximate real Phoenix fills/);
  });

  it("applies funding when a bar carries a rate and says when it does not", () => {
    const t0 = Date.UTC(2026, 0, 2, 10);
    const t1 = t0 + 3_600_000;
    const withRate = run({
      candles: [
        bar(t0, 100),
        { ...bar(t1, 100), fundingRateHourly: 0.0001 },
      ],
      orders: [{ ts: t0 - 1, side: "buy", size: 1, type: "market" }],
    });
    expect(withRate.funding).toBe("applied");
    expect(withRate.endingBalance).toBeCloseTo(5000 - 0.01, 6);
    const none = run({
      candles: [bar(t0, 100), bar(t1, 100)],
      orders: [{ ts: t0 - 1, side: "buy", size: 1, type: "market" }],
    });
    expect(none.funding).toBe("unavailable");
  });
});

describe("templates", () => {
  it("emits a buy when a fast average crosses above a slow one", () => {
    const bars: CandleBar[] = [];
    for (let i = 0; i < 8; i++) bars.push(bar(i * 3_600_000, 100));
    for (let i = 0; i < 6; i++) bars.push(bar((8 + i) * 3_600_000, 100 + i * 5));
    const orders = signalsFromTemplate("ma_cross", { fast: 2, slow: 4, notionalUsd: 100 }, bars, 5000);
    expect(orders.some((o) => o.side === "buy")).toBe(true);
  });
});
