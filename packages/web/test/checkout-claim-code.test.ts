import { describe, expect, it } from "vitest";
import { ApiError } from "../src/lib/api";
import { checkoutQuantity, codeBoxFor, codeErrorText, normaliseCode } from "../src/lib/claimCode";

describe("checkout claim code (web)", () => {
  it("shows the code box on the Squire checkout only", () => {
    expect(codeBoxFor("squire")).toBe(true);
    for (const t of ["knight", "paladin", "ascended", "demo", undefined] as const) expect(codeBoxFor(t)).toBe(false);
  });

  it("a code means quantity 1; without a code the quantity is unchanged", () => {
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
    expect(codeErrorText(new ApiError(400, "code_squire_only", "x"))).toBe("Codes only work for the Squire challenge.");
    expect(codeErrorText(new ApiError(429, "rate_limited", "x"))).toBe("Too many tries. Wait a minute and try again.");
    expect(codeErrorText(new ApiError(401, "unauthorized", "x"))).toBe("Sign in to use a code.");
    expect(codeErrorText(new Error("network"))).toBe("That code could not be checked. Try again.");
  });
});
