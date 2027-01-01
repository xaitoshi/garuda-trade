import { describe, expect, it } from "vitest";
import { ApiError } from "../src/lib/api";
import { WALLET_ALREADY_CLAIMED_TEXT, codeErrorText } from "../src/lib/claimCode";
import { CLAIM_FAILED_FALLBACK, CLAIM_LOW_SOL, CLAIM_STILL_PROCESSING, claimErrorText, lowSolClaimText } from "../src/lib/claimMint";

describe("free Squire claim errors (checkout)", () => {
  it("maps a lookup failure through the existing code-box copy", () => {
    expect(codeErrorText(new ApiError(404, "code_not_found", "x"))).toBe("That code is not valid.");
    expect(codeErrorText(new ApiError(429, "rate_limited", "Too many requests (claim)"))).toBe("Too many tries. Wait a minute and try again.");
    expect(codeErrorText(new ApiError(0, "network", "Cannot reach the Garuda API"))).toBe("Cannot reach the Garuda API");
    expect(codeErrorText("nope")).toBe("That code could not be checked. Try again.");
  });

  it("tells the Pay step the wallet cannot cover gas fees, with the amount when the API sends it", () => {
    const withNeed = new ApiError(409, "insufficient_sol", "This wallet needs about 0.003 SOL for the network fee and the knight's rent (it has 0 SOL). Add a little SOL and try again.", { needLamports: 3_000_000, haveLamports: 0 });
    expect(claimErrorText(withNeed)).toBe("This wallet does not have enough SOL to cover gas fees. It needs about 0.003 SOL.");
    expect(lowSolClaimText(3_000_000)).toBe("This wallet does not have enough SOL to cover gas fees. It needs about 0.003 SOL.");
    expect(claimErrorText(new ApiError(409, "insufficient_sol", "short"))).toBe(CLAIM_LOW_SOL);
    expect(claimErrorText(new Error("insufficient lamports 0, need 3000000"))).toBe(CLAIM_LOW_SOL);
  });

  it("shows rate limits, code failures, wallet issues, and network errors on claim", () => {
    expect(claimErrorText(new ApiError(429, "rate_limited", "Too many requests (claim)"))).toBe("Too many tries. Wait a minute and try again.");
    expect(claimErrorText(new ApiError(409, "code_exhausted", "This code has already been used", undefined, "used"))).toBe("This code has already been used.");
    expect(claimErrorText(new ApiError(409, "wallet_already_claimed", ""))).toBe(WALLET_ALREADY_CLAIMED_TEXT);
    expect(claimErrorText(new ApiError(409, "sold_out", "Squire is sold out: every account is taken, so this code cannot open a new one."))).toBe("Squire is sold out: every account is taken, so this code cannot open a new one.");
    expect(claimErrorText(new ApiError(403, "evaluation_cap_exceeded", "Aggregate evaluation account size would exceed $200,000"))).toBe("Aggregate evaluation account size would exceed $200,000");
    expect(claimErrorText(new ApiError(409, "hold_expired", "Your claim hold ran out. Press Claim again."))).toBe("Your claim hold ran out. Press Claim again.");
    expect(claimErrorText(new ApiError(0, "network", "Cannot reach the Garuda API"))).toBe("Cannot reach the Garuda API");
    expect(claimErrorText(new Error("You declined the transaction in your wallet."))).toBe("You declined the transaction in your wallet.");
    expect(claimErrorText(new Error("Connect a wallet to claim"))).toBe("Connect a wallet to claim");
    expect(claimErrorText(new Error("This wallet cannot sign transactions. Try Phantom, Solflare or Backpack."))).toBe("This wallet cannot sign transactions. Try Phantom, Solflare or Backpack.");
    expect(claimErrorText(new Error(CLAIM_STILL_PROCESSING))).toBe(CLAIM_STILL_PROCESSING);
  });

  it("uses the plain fallback when there is no specific reason", () => {
    expect(claimErrorText(new ApiError(400, "invalid_request", "invalid_request"))).toBe(CLAIM_FAILED_FALLBACK);
    expect(claimErrorText(new ApiError(500, "internal_error", "boom"))).toBe(CLAIM_FAILED_FALLBACK);
    expect(claimErrorText(new ApiError(409, "insufficient_sol", ""))).toBe(CLAIM_LOW_SOL);
    expect(claimErrorText(new Error(""))).toBe(CLAIM_FAILED_FALLBACK);
    expect(claimErrorText(null)).toBe(CLAIM_FAILED_FALLBACK);
    expect(claimErrorText({ nope: true })).toBe(CLAIM_FAILED_FALLBACK);
    expect(CLAIM_FAILED_FALLBACK).toBe("The claim could not be completed. Try again.");
  });
});
