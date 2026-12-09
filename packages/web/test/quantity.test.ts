import { describe, expect, it } from "vitest";
import { MAX_PER_CHECKOUT, clampQuantity, maxQuantity, quantityLabel, totalUsd } from "../src/lib/quantity";

describe("checkout quantity", () => {
  it("allows 1 to 10 per checkout", () => {
    expect(MAX_PER_CHECKOUT).toBe(10);
    expect(maxQuantity()).toBe(10);
    expect(clampQuantity(0)).toBe(1);
    expect(clampQuantity(-3)).toBe(1);
    expect(clampQuantity(11)).toBe(10);
    expect(clampQuantity(99, 50)).toBe(10);
    expect(clampQuantity(3.7)).toBe(3);
    expect(clampQuantity(Number.NaN)).toBe(1);
  });

  it("caps the picker at what the sale has left and what the wallet may still buy", () => {
    expect(maxQuantity({ saleLeft: 4 })).toBe(4);
    expect(maxQuantity({ walletLeft: 3 })).toBe(3);
    expect(maxQuantity({ saleLeft: 7, walletLeft: 2 })).toBe(2);
    expect(maxQuantity({ saleLeft: 50, walletLeft: 50 })).toBe(10);
    // Nothing left still shows 1; the server says why it cannot sell.
    expect(maxQuantity({ saleLeft: 0 })).toBe(1);
    expect(clampQuantity(5, maxQuantity({ saleLeft: 2 }))).toBe(2);
  });

  it("totals unit price x quantity in cents and labels it", () => {
    expect(totalUsd(39, 3)).toBe(117);
    expect(totalUsd(39, 10)).toBe(390);
    expect(totalUsd(31.2, 3)).toBe(93.6);
    expect(totalUsd(39, 25)).toBe(390);
    expect(quantityLabel("Squire Trial", 1)).toBe("Squire Trial");
    expect(quantityLabel("Squire Trial", 3)).toBe("3 × Squire Trial");
  });
});
