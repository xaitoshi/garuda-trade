import { describe, expect, it } from "vitest";
import { ApiError } from "../src/lib/api";
import { checkoutQuantity, codeBoxFor, codeErrorText, discountSummary, isDiscountCode, normaliseCode, type CodeCheck, type DiscountCodeCheck } from "../src/lib/claimCode";

describe("checkout claim code (web)", () => {
  it("shows the code box on every paid tier, never the demo", () => {
    for (const t of ["squire", "knight", "paladin", "ascended"] as const) expect(codeBoxFor(t)).toBe(true);
    for (const t of ["demo", undefined] as const) expect(codeBoxFor(t)).toBe(false);
  });

  it("a free Squire code means quantity 1; a discount code or no code leaves the quantity", () => {
    expect(checkoutQuantity(5, true)).toBe(1);
    expect(checkoutQuantity(1, true)).toBe(1);
    expect(checkoutQuantity(5, false)).toBe(5);
  });

  it("normalises codes like the server", () => {
    expect(normaliseCode(" sq-abcd 2345 ")).toBe("SQABCD2345");
  });

  it("gives a clear message for invalid, expired, revoked and already-redeemed codes", () => {
    expect(codeErrorText(new ApiError(404, "code_not_found", "x"))).toBe("That code is not valid.");
    expect(codeErrorText(new ApiError(410, "code_expired", "x"))).toBe("This code has expired.");
    expect(codeErrorText(new ApiError(410, "code_revoked", "x"))).toBe("This code has been revoked.");
    expect(codeErrorText(new ApiError(409, "code_already_redeemed", "x"))).toBe("This wallet already redeemed that code.");
    expect(codeErrorText(new ApiError(409, "code_exhausted", "x"))).toBe("This code has already been used.");
    expect(codeErrorText(new ApiError(400, "code_squire_only", "x"))).toBe("That is a free Squire code. It only works on the Squire challenge.");
    expect(codeErrorText(new ApiError(400, "discount_exceeds_price", "This code takes $50.00 off, which is not less than the Knight order total of $39.00."))).toContain("not less than");
    expect(codeErrorText(new ApiError(429, "rate_limited", "x"))).toBe("Too many tries. Wait a minute and try again.");
    expect(codeErrorText(new ApiError(401, "unauthorized", "x"))).toBe("Sign in to use a code.");
    expect(codeErrorText(new Error("network"))).toBe("That code could not be checked. Try again.");
  });

  it("tells a free code from a discount code and summarises the discount", () => {
    const usd: DiscountCodeCheck = { code: "DCABCD2345", valid: true, kind: "usd_off", value: 20, tier: "knight", quantity: 1, listUsd: 99, discountUsd: 20, totalUsd: 79 };
    const pct: DiscountCodeCheck = { ...usd, kind: "pct_off", value: 15, discountUsd: 14.85, totalUsd: 84.15 };
    const free: CodeCheck = { code: "SQABCD2345", valid: true, tier: "squire", accountSize: 5000, priceUsd: 0 };
    expect(isDiscountCode(usd)).toBe(true);
    expect(isDiscountCode(pct)).toBe(true);
    expect(isDiscountCode(free)).toBe(false);
    expect(isDiscountCode(null)).toBe(false);
    expect(discountSummary(usd)).toBe("$20.00 off");
    expect(discountSummary(pct)).toBe("15% off ($14.85)");
  });
});
