import { describe, expect, it } from "vitest";
import {
  bracketDragPreview,
  bracketRejectMessage,
  entryAnchor,
  entryBracketSideOk,
  parsePendingId,
  pendingId,
  pendingLines,
  positionBracketPriceOk,
  type BracketOrder,
} from "../src/lib/dragBracket";

const limit = (over: Partial<BracketOrder> = {}): BracketOrder => ({
  id: "ord_acct_1",
  symbol: "SOL",
  side: "buy",
  type: "limit",
  remaining: 2,
  reduceOnly: false,
  limitPrice: 100,
  ...over,
});

describe("position drag side", () => {
  it("a long take profit is above the entry and the mark, and a stop is below both", () => {
    expect(positionBracketPriceOk("long", "tp", 100, 100, 108)).toBe(true);
    expect(positionBracketPriceOk("long", "sl", 100, 100, 92)).toBe(true);
    expect(positionBracketPriceOk("long", "tp", 100, 100, 100)).toBe(false);
    expect(positionBracketPriceOk("long", "tp", 100, 100, 99)).toBe(false);
    expect(positionBracketPriceOk("long", "sl", 100, 100, 101)).toBe(false);
  });

  it("refuses a price that would fill or trigger now when the mark has left the entry", () => {
    // Winning long: a TP between entry and mark would cross. A stop above entry is the wrong side.
    expect(positionBracketPriceOk("long", "tp", 100, 110, 105)).toBe(false);
    expect(positionBracketPriceOk("long", "tp", 100, 110, 115)).toBe(true);
    expect(positionBracketPriceOk("long", "sl", 100, 110, 105)).toBe(false);
    expect(positionBracketPriceOk("long", "sl", 100, 110, 95)).toBe(true);
    // Losing long: a TP under the entry is not a profit. A stop above the mark triggers immediately.
    expect(positionBracketPriceOk("long", "tp", 100, 90, 95)).toBe(false);
    expect(positionBracketPriceOk("long", "tp", 100, 90, 101)).toBe(true);
    expect(positionBracketPriceOk("long", "sl", 100, 90, 95)).toBe(false);
    expect(positionBracketPriceOk("long", "sl", 100, 90, 80)).toBe(true);
  });

  it("mirrors a short", () => {
    expect(positionBracketPriceOk("short", "tp", 100, 100, 92)).toBe(true);
    expect(positionBracketPriceOk("short", "sl", 100, 100, 108)).toBe(true);
    expect(positionBracketPriceOk("short", "tp", 100, 90, 95)).toBe(false);
    expect(positionBracketPriceOk("short", "tp", 100, 90, 85)).toBe(true);
    expect(positionBracketPriceOk("short", "sl", 100, 110, 105)).toBe(false);
    expect(positionBracketPriceOk("short", "sl", 100, 110, 115)).toBe(true);
    expect(positionBracketPriceOk("short", "tp", 0, 100, 90)).toBe(false);
    expect(positionBracketPriceOk("long", "sl", 100, Number.NaN, 90)).toBe(false);
  });
});

describe("resting-order drag side", () => {
  it("checks the order price only, long and short", () => {
    expect(entryBracketSideOk("long", "tp", 100, 110)).toBe(true);
    expect(entryBracketSideOk("long", "sl", 100, 90)).toBe(true);
    expect(entryBracketSideOk("long", "tp", 100, 90)).toBe(false);
    expect(entryBracketSideOk("long", "sl", 100, 110)).toBe(false);
    expect(entryBracketSideOk("short", "tp", 100, 90)).toBe(true);
    expect(entryBracketSideOk("short", "sl", 100, 110)).toBe(true);
    expect(entryBracketSideOk("short", "tp", 100, 110)).toBe(false);
    expect(entryBracketSideOk("long", "tp", 100, 100)).toBe(false);
  });

  it("names the side the release missed", () => {
    expect(bracketRejectMessage("position", "long", "tp")).toBe("Take profit must be above the entry and above the mark.");
    expect(bracketRejectMessage("position", "short", "sl")).toBe("Stop loss must be above the entry and above the mark.");
    expect(bracketRejectMessage("order", "long", "sl")).toBe("Stop loss must be below the order price.");
    expect(bracketRejectMessage("order", "short", "tp")).toBe("Take profit must be below the order price.");
  });
});

describe("drag preview", () => {
  it("formats the Bybit-style projected result", () => {
    // 8.03% of 100 is 8.03. 5.25 units × 8.03 = 42.1575, which the tag rounds to $42.16.
    const preview = bracketDragPreview("long", "tp", 100, 108.03, 5.25);
    expect(preview?.text).toBe("TP +8.03% / +$42.16");
    expect(preview?.pnl).toBeCloseTo(42.1575);
  });

  it("shows a stop as a loss, and a short take profit below entry as a profit", () => {
    expect(bracketDragPreview("long", "sl", 100, 98, 2)?.text).toBe("SL -2.00% / -$4.00");
    expect(bracketDragPreview("short", "tp", 100, 92, 1)?.text).toBe("TP +8.00% / +$8.00");
  });

  it("uses the same formula on an FX price", () => {
    // EURUSD 1.08000 → 1.09000, 10,000 base. PnL is $100. Percent is 0.9259…% → +0.93%.
    const preview = bracketDragPreview("long", "tp", 1.08, 1.09, 10_000);
    expect(preview?.pnl).toBeCloseTo(100);
    expect(preview?.text).toBe("TP +0.93% / +$100.00");
    expect(bracketDragPreview("long", "tp", 1.08, 0, 10_000)).toBeUndefined();
  });
});

describe("pending brackets on a resting order", () => {
  it("anchors a limit and a stop, and skips reduce-only and other symbols", () => {
    expect(entryAnchor(limit(), "SOL")).toEqual({ orderId: "ord_acct_1", entry: 100, side: "long", size: 2 });
    expect(entryAnchor(limit({ side: "sell", type: "stop", limitPrice: undefined, triggerPrice: 90, remaining: 1.5 }), "SOL")).toEqual({
      orderId: "ord_acct_1",
      entry: 90,
      side: "short",
      size: 1.5,
    });
    expect(entryAnchor(limit({ reduceOnly: true }), "SOL")).toBeUndefined();
    expect(entryAnchor(limit({ symbol: "BTC" }), "SOL")).toBeUndefined();
    expect(entryAnchor(limit({ type: "market", limitPrice: undefined }), "SOL")).toBeUndefined();
    expect(entryAnchor(limit({ remaining: 0 }), "SOL")).toBeUndefined();
  });

  it("draws a stored TP and SL against the order price and the remaining size", () => {
    const lines = pendingLines([limit({ takeProfit: 110, stopLoss: 90, remaining: 1.25 })], "SOL");
    expect(lines).toEqual([
      { id: "pending:ord_acct_1:tp", orderId: "ord_acct_1", kind: "tp", price: 110, entry: 100, side: "long", size: 1.25 },
      { id: "pending:ord_acct_1:sl", orderId: "ord_acct_1", kind: "sl", price: 90, entry: 100, side: "long", size: 1.25 },
    ]);
    expect(pendingLines([limit()], "SOL")).toEqual([]);
    expect(pendingLines([limit({ takeProfit: 110, symbol: "ETH" })], "SOL")).toEqual([]);
  });

  it("round-trips an order id that contains underscores", () => {
    expect(pendingId("ord_acct_12", "sl")).toBe("pending:ord_acct_12:sl");
    expect(parsePendingId("pending:ord_acct_12:sl")).toEqual({ orderId: "ord_acct_12", kind: "sl" });
    expect(parsePendingId("ord_acct_12")).toBeUndefined();
    expect(parsePendingId("pending:ord_acct_12:buy")).toBeUndefined();
  });
});
