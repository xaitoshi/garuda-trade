/** Multi-account checkout: how many accounts one payment buys. The server enforces the same limits again. */
export const MAX_PER_CHECKOUT = 10;

/**
 * Most accounts the picker offers: 10 per checkout, no more than the Squire sale has left, and no more than the
 * wallet may still buy (per-wallet cap). Unknown limits are ignored. Never below 1 so the picker stays usable; the
 * server answers with the reason when even 1 is not possible.
 */
export function maxQuantity(o: { saleLeft?: number; walletLeft?: number } = {}): number {
  let max = MAX_PER_CHECKOUT;
  for (const lim of [o.saleLeft, o.walletLeft]) if (typeof lim === "number" && Number.isFinite(lim)) max = Math.min(max, Math.floor(lim));
  return Math.max(1, max);
}

/** A whole number in 1..max. Junk (NaN, fractions, out of range) is pulled back into range. */
export function clampQuantity(n: number, max = MAX_PER_CHECKOUT): number {
  const hi = Math.max(1, Math.min(MAX_PER_CHECKOUT, Math.floor(max)));
  if (!Number.isFinite(n)) return 1;
  return Math.min(hi, Math.max(1, Math.floor(n)));
}

/** Total in USD for `qty` accounts at `fee` each, rounded to cents. */
export function totalUsd(fee: number, qty: number): number {
  return Math.round(fee * clampQuantity(qty) * 100) / 100;
}

/** "Squire Trial" or "3 × Squire Trial". */
export function quantityLabel(name: string, qty: number): string {
  return qty > 1 ? `${qty} × ${name}` : name;
}
