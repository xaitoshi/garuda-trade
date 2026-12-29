import { ApiError } from "./api";
import type { TierId } from "./types";

/** Checkout "Have a code?" (docs/prd/checkout-claim-code.md). Free Squire codes and discount codes ($ off, % off). */

/** The code box shows on every paid tier (never the Demo). */
export function codeBoxFor(tier: TierId | undefined): boolean {
  return tier !== undefined && tier !== "demo";
}

/** A free Squire code opens one account: quantity is 1 while it is applied. A discount code keeps the quantity. */
export function checkoutQuantity(quantity: number, freeCodeApplied: boolean): number {
  return freeCodeApplied ? 1 : quantity;
}

/** Normalise like the server: trim, upper case, drop spaces and dashes. */
export function normaliseCode(code: string): string {
  return code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export interface FreeCodeCheck {
  code: string;
  valid: true;
  kind?: "free_squire";
  tier: "squire";
  accountSize: number;
  priceUsd: 0;
}

/** A discount code, priced by the server for this tier and quantity. The whole order gets the discount once. */
export interface DiscountCodeCheck {
  code: string;
  valid: true;
  kind: "usd_off" | "pct_off";
  value: number;
  tier: TierId;
  quantity: number;
  /** Tier fee x quantity before the code. */
  listUsd: number;
  discountUsd: number;
  totalUsd: number;
}

export type CodeCheck = FreeCodeCheck | DiscountCodeCheck;

export const isDiscountCode = (c: CodeCheck | null | undefined): c is DiscountCodeCheck => c?.kind === "usd_off" || c?.kind === "pct_off";

const money = (n: number) => "$" + n.toFixed(2);

/** "$20.00 off" or "15% off ($5.85)". */
export function discountSummary(c: DiscountCodeCheck): string {
  return c.kind === "pct_off" ? c.value + "% off (" + money(c.discountUsd) + ")" : money(c.discountUsd) + " off";
}

/** One free Squire claim per wallet (docs/prd/claim-one-per-wallet.md). Same wording as the API message. */
export const WALLET_ALREADY_CLAIMED_TEXT = "This wallet has already claimed a free account. To claim another code, sign in with a different wallet.";

export const isWalletAlreadyClaimed = (e: unknown): boolean => e instanceof ApiError && e.code === "wallet_already_claimed";

const MESSAGES: Record<string, string> = {
  code_required: "Enter a code.",
  code_not_found: "That code is not valid.",
  code_expired: "This code has expired.",
  code_revoked: "This code has been revoked.",
  code_already_redeemed: "You've already used this code.",
  code_exhausted: "This code has already been used.",
  code_squire_only: "That is a free Squire code. It only works on the Squire challenge.",
  code_is_free_squire: "That is a free Squire code. It only works on the Squire challenge.",
  wallet_already_claimed: WALLET_ALREADY_CLAIMED_TEXT,
  wallet_required: "Sign in to use a code.",
  unauthorized: "Sign in to use a code.",
  rate_limited: "Too many tries. Wait a minute and try again.",
  not_found: "Codes are not available right now.",
};

/** Why the API refused a code (docs/prd/used-code-notice.md). */
const REASONS: Record<string, string> = {
  used: "This code has already been used.",
  exhausted: "This code has already been used.",
  already_used_by_wallet: "You've already used this code.",
  expired: "This code has expired.",
  revoked: "This code has been revoked.",
  invalid: "That code is not valid.",
};

/**
 * Pay-step alert. A claim failure stays visible after it happens, including when the code was cleared.
 * Paid checkout still shows `buy.error` once that claim line has been cleared.
 */
export function checkoutPayError(claimErr: string | null, buyError: string | null, freeCodeApplied: boolean): string | null {
  if (claimErr) return claimErr;
  return freeCodeApplied ? null : buyError;
}

/** A clear message for a failed check or redeem. */
export function codeErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (isWalletAlreadyClaimed(e)) return WALLET_ALREADY_CLAIMED_TEXT;
    if (e.reason && REASONS[e.reason]) return REASONS[e.reason]!;
    if (MESSAGES[e.code]) return MESSAGES[e.code]!;
    if (e.status === 429) return MESSAGES.rate_limited!;
    if (e.status === 401) return MESSAGES.unauthorized!;
    return e.message || "That code could not be checked.";
  }
  return "That code could not be checked. Try again.";
}
