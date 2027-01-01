import { describe, expect, it } from "vitest";
import { aggregateVenueFills, positionDeltaFill, venueSymbol } from "../src/venue-fill.js";

describe("venue fill aggregation", () => {
  it("volume-weights a full fill and ignores other signatures", () => {
    const fill = aggregateVenueFills(
      [
        { signature: "sigA", marketSymbol: "BTC-PERP", subaccountIndex: 0, baseLotsDelta: "0.4", price: "100", fees: "0.1" },
        { signature: "sigA", marketSymbol: "BTC", subaccountIndex: 0, baseLotsDelta: "-0.6", price: "110", fees: "0.2" },
        { signature: "other", marketSymbol: "BTC", subaccountIndex: 0, baseLotsDelta: "9", price: "1", fees: "0" },
      ],
      { signature: "sigA", symbol: "BTC", subaccountIndex: 0 },
    );
    expect(fill?.size).toBeCloseTo(1);
    expect(fill?.price).toBeCloseTo(106);
    expect(fill?.fee).toBeCloseTo(0.3);
  });

  it("returns undefined when the signature has no fill", () => {
    expect(aggregateVenueFills([{ signature: "sigA", marketSymbol: "BTC", baseQty: "0", price: "100" }], { signature: "sigA", symbol: "BTC", subaccountIndex: 0 })).toBeUndefined();
    expect(venueSymbol("btc-perp")).toBe("BTC");
  });

  it("reads a partial or zero position delta in the order's direction", () => {
    expect(positionDeltaFill(0, 0.4, "buy")).toBeCloseTo(0.4);
    expect(positionDeltaFill(1, 0.6, "sell")).toBeCloseTo(0.4);
    expect(positionDeltaFill(1, 1, "buy")).toBe(0);
    expect(positionDeltaFill(1, 1.2, "sell")).toBe(0);
  });
});
