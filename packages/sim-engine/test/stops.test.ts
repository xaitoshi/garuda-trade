import { describe, expect, it } from "vitest";
import { SimAccount, SimEngine, type L2Book } from "../src/index.js";
import { solBook } from "./helpers.js";

const T0 = 1_700_000_000_000;
const mk = () => ({ acct: new SimAccount({ id: "a", startingBalance: 100_000 }), eng: new SimEngine() });
/** solBook shifted so its mid is `mid` (spread 0.10). */
const bookAt = (mid: number, ts = T0): L2Book => {
  const b = solBook(ts);
  const d = mid - 100;
  return { ...b, bids: b.bids.map(([p, q]) => [p + d, q] as const), asks: b.asks.map(([p, q]) => [p + d, q] as const) };
};

describe("stop-market orders", () => {
  it("rests until the mark reaches the trigger, then fills as a market order", () => {
    const { acct, eng } = mk();
    const r = eng.submit(acct, { symbol: "SOL", side: "buy", size: 10, type: "stop", triggerPrice: 102 }, bookAt(100), T0);
    expect(r.order.status).toBe("open");
    expect(r.fills).toHaveLength(0);
    expect(eng.onBook(acct, bookAt(101, T0 + 1), T0 + 1)).toHaveLength(0);
    const fills = eng.onBook(acct, bookAt(102.5, T0 + 2), T0 + 2);
    expect(fills.reduce((n, f) => n + f.size, 0)).toBeCloseTo(10, 8);
    expect(fills[0]!.liquidity).toBe("taker");
    expect(acct.positionSize("SOL")).toBeCloseTo(10, 8);
    expect(acct.orders.get(r.order.id)!.status).toBe("filled");
  });

  it("a stop that would trigger at once is refused", () => {
    const { acct, eng } = mk();
    const r = eng.submit(acct, { symbol: "SOL", side: "sell", size: 1, type: "stop", triggerPrice: 101 }, bookAt(100), T0);
    expect(r.order.status).toBe("rejected");
    expect(r.order.rejectReason).toBe("stop_would_trigger");
  });

  it("a reduce-only stop-loss closes the position when the price falls through it", () => {
    const { acct, eng } = mk();
    eng.submit(acct, { symbol: "SOL", side: "buy", size: 20, type: "market" }, bookAt(100), T0);
    eng.submit(acct, { symbol: "SOL", side: "sell", size: 20, type: "stop", triggerPrice: 97, reduceOnly: true }, bookAt(100, T0 + 1), T0 + 1);
    eng.onBook(acct, bookAt(98, T0 + 2), T0 + 2);
    expect(acct.positionSize("SOL")).toBeCloseTo(20, 8);
    eng.onBook(acct, bookAt(96.9, T0 + 3), T0 + 3);
    expect(acct.positionSize("SOL")).toBeCloseTo(0, 8);
  });

  it("adding to a long grows the single full-position stop, and that stop then closes the whole position", () => {
    const { acct, eng } = mk();
    eng.submit(acct, { symbol: "SOL", side: "buy", size: 16.31, type: "market" }, bookAt(100), T0);
    const sl = eng.submit(acct, { symbol: "SOL", side: "sell", size: 16.31, type: "stop", triggerPrice: 97, reduceOnly: true }, bookAt(100, T0 + 1), T0 + 1);
    eng.submit(acct, { symbol: "SOL", side: "buy", size: 16.35, type: "market" }, bookAt(100, T0 + 2), T0 + 2);
    expect(acct.positionSize("SOL")).toBeCloseTo(32.66, 8);
    expect(acct.orders.get(sl.order.id)).toMatchObject({ size: 32.66, remaining: 32.66, status: "open" });
    eng.onBook(acct, bookAt(96.9, T0 + 3), T0 + 3);
    expect(acct.positionSize("SOL")).toBeCloseTo(0, 8);
  });

  it("adding to a short grows the single full-position stop", () => {
    const { acct, eng } = mk();
    eng.submit(acct, { symbol: "SOL", side: "sell", size: 8, type: "market" }, bookAt(100), T0);
    const sl = eng.submit(acct, { symbol: "SOL", side: "buy", size: 8, type: "stop", triggerPrice: 103, reduceOnly: true }, bookAt(100, T0 + 1), T0 + 1);
    eng.submit(acct, { symbol: "SOL", side: "sell", size: 4, type: "market" }, bookAt(100, T0 + 2), T0 + 2);
    expect(acct.positionSize("SOL")).toBeCloseTo(-12, 8);
    expect(acct.orders.get(sl.order.id)).toMatchObject({ size: 12, remaining: 12 });
    eng.onBook(acct, bookAt(103.2, T0 + 3), T0 + 3);
    expect(acct.positionSize("SOL")).toBeCloseTo(0, 8);
  });

  it("does not resize a partial stop or staggered stops, and leaves a stop alone when the add carries its own stop", () => {
    const partial = mk();
    partial.eng.submit(partial.acct, { symbol: "SOL", side: "buy", size: 10, type: "market" }, bookAt(100), T0);
    const half = partial.eng.submit(partial.acct, { symbol: "SOL", side: "sell", size: 4, type: "stop", triggerPrice: 97, reduceOnly: true }, bookAt(100, T0 + 1), T0 + 1);
    partial.eng.submit(partial.acct, { symbol: "SOL", side: "buy", size: 5, type: "market" }, bookAt(100, T0 + 2), T0 + 2);
    expect(partial.acct.orders.get(half.order.id)).toMatchObject({ size: 4, remaining: 4 });

    const staggered = mk();
    staggered.eng.submit(staggered.acct, { symbol: "SOL", side: "buy", size: 10, type: "market" }, bookAt(100), T0);
    const a = staggered.eng.submit(staggered.acct, { symbol: "SOL", side: "sell", size: 6, type: "stop", triggerPrice: 97, reduceOnly: true }, bookAt(100, T0 + 1), T0 + 1);
    const b = staggered.eng.submit(staggered.acct, { symbol: "SOL", side: "sell", size: 4, type: "stop", triggerPrice: 96, reduceOnly: true }, bookAt(100, T0 + 1), T0 + 1);
    staggered.eng.submit(staggered.acct, { symbol: "SOL", side: "buy", size: 5, type: "market" }, bookAt(100, T0 + 2), T0 + 2);
    expect(staggered.acct.orders.get(a.order.id)!.remaining).toBeCloseTo(6, 8);
    expect(staggered.acct.orders.get(b.order.id)!.remaining).toBeCloseTo(4, 8);

    const own = mk();
    own.eng.submit(own.acct, { symbol: "SOL", side: "buy", size: 10, type: "market" }, bookAt(100), T0);
    const full = own.eng.submit(own.acct, { symbol: "SOL", side: "sell", size: 10, type: "stop", triggerPrice: 97, reduceOnly: true }, bookAt(100, T0 + 1), T0 + 1);
    own.eng.submit(own.acct, { symbol: "SOL", side: "buy", size: 5, type: "market", stopLoss: 95 }, bookAt(100, T0 + 2), T0 + 2);
    expect(own.acct.orders.get(full.order.id)).toMatchObject({ size: 10, remaining: 10 });
  });

  it("TP and SL act as a pair: when one closes the position the other is cancelled", () => {
    const { acct, eng } = mk();
    eng.submit(acct, { symbol: "SOL", side: "buy", size: 10, type: "market" }, bookAt(100), T0);
    const tp = eng.submit(acct, { symbol: "SOL", side: "sell", size: 10, type: "limit", limitPrice: 103, reduceOnly: true }, bookAt(100, T0 + 1), T0 + 1);
    const sl = eng.submit(acct, { symbol: "SOL", side: "sell", size: 10, type: "stop", triggerPrice: 97, reduceOnly: true }, bookAt(100, T0 + 1), T0 + 1);
    eng.onBook(acct, bookAt(103.2, T0 + 2), T0 + 2); // TP fills
    expect(acct.orders.get(tp.order.id)!.status).toBe("filled");
    eng.onBook(acct, bookAt(103.2, T0 + 3), T0 + 3); // flat book: the SL goes
    expect(acct.orders.get(sl.order.id)!.status).toBe("cancelled");
    expect(acct.openOrders("SOL")).toHaveLength(0);
  });
});
