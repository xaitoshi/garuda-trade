import { ApiError } from "./api";
import type { TierId } from "./types";

/** Checkout "Have a code?" (docs/prd/checkout-claim-code.md). Codes are existing Squire claim codes. */

/** The code box only shows on the Squire checkout. */
export function codeBoxFor(tier: TierId | undefined): boolean {
  return tier === "squire";
}

/** A code opens one account: quantity is 1 while a code is applied. */
export function checkoutQuantity(quantity: number, codeApplied: boolean): number {
  return codeApplied ? 1 : quantity;
}

/** Normalise like the server: trim, upper case, drop spaces and dashes. */
export function normaliseCode(code: string): string {
  return code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export interface CodeCheck {
  code: string;
  valid: true;
  tier: "squire";
  accountSize: number;
  priceUsd: 0;
}

const MESSAGES: Record<string, string> = {
  code_required: "Enter a code.",
  code_not_found: "That code is not valid.",
  code_expired: "This code has expired.",
  code_revoked: "This code has been revoked.",
  code_already_redeemed: "This wallet already redeemed that code.",
  code_exhausted: "This code has already been used.",
  code_squire_only: "Codes only work for the Squire challenge.",
  wallet_required: "Sign in to use a code.",
  unauthorized: "Sign in to use a code.",
  rate_limited: "Too many tries. Wait a minute and try again.",
  not_found: "Codes are not available right now.",
};

/** A clear message for a failed check or redeem. */
export function codeErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (MESSAGES[e.code]) return MESSAGES[e.code]!;
    if (e.status === 429) return MESSAGES.rate_limited!;
    if (e.status === 401) return MESSAGES.unauthorized!;
    return e.message || "That code could not be checked.";
  }
  return "That code could not be checked. Try again.";
}
