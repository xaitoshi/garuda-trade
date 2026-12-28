import { describe, expect, it } from "vitest";
import { ONRAMP_MIN_USD, cardFundAmountUsd, cardFundNote, isFundingCancel, quoteExpired } from "../src/lib/cardFund";

describe("card checkout helpers", () => {
  it("raises a $5 order to the $20 onramp floor and adds a fee margin to a $39 order", () => {
    expect(cardFundAmountUsd(5)).toEqual({ amountUsd: ONRAMP_MIN_USD, raisedToMinimum: true });
    expect(cardFundAmountUsd(39)).toEqual({ amountUsd: 40.95, raisedToMinimum: false });
    expect(cardFundNote(5, 20, true)).toMatch(/start at \$20\.00/);
    expect(cardFundNote(5, 20, true)).toMatch(/stays in your wallet/);
  });

  it("treats a closed Privy modal as a cancel", () => {
    expect(isFundingCancel(new Error("User exited the funding flow"))).toBe(true);
    expect(isFundingCancel(new Error("provider declined"))).toBe(false);
  });

  it("treats a quote as expired a few seconds before expiresAt", () => {
    expect(quoteExpired(1_000, 996, 5_000)).toBe(true);
    expect(quoteExpired(10_000, 1_000, 5_000)).toBe(false);
  });
});
