/** MoonPay card minimum is $20. Challenge prices can be $5 after a discount, so card buys at least this much. */
export const ONRAMP_MIN_USD = 20;

/** Privy does not say whether the provider takes its fee out of this amount, so buy 5% more than the order needs. */
export const CARD_FEE_MARGIN = 0.05;

export function cardFundAmountUsd(orderUsd: number, minUsd = ONRAMP_MIN_USD): { amountUsd: number; raisedToMinimum: boolean } {
  const need = Math.ceil(Math.max(0, orderUsd) * (1 + CARD_FEE_MARGIN) * 100 - 1e-6) / 100;
  if (need + 1e-9 >= minUsd) return { amountUsd: need, raisedToMinimum: false };
  return { amountUsd: minUsd, raisedToMinimum: true };
}

export function cardFundNote(orderUsd: number, fundUsd: number, raised: boolean): string {
  if (!raised) return `Buy $${fundUsd.toFixed(2)} USDC on Solana with your card. The small extra covers the card provider's fee, and anything left stays in your wallet. Checkout continues when the USDC arrives.`;
  return `Card purchases start at $${fundUsd.toFixed(2)}. This order is $${orderUsd.toFixed(2)}, so the extra USDC stays in your wallet.`;
}

export function isFundingCancel(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e ?? "");
  return /cancel|closed|exited|user.?exit|rejected|abort/i.test(msg);
}

export function quoteExpired(expiresAt: number, now = Date.now(), skewMs = 5_000): boolean {
  return now + skewMs >= expiresAt;
}

/** Poll until `read()` is at least `need`, the signal aborts, or `timeoutMs` passes. */
export async function waitForUsdc(read: () => Promise<bigint>, need: bigint, opts: { timeoutMs?: number; intervalMs?: number; signal?: AbortSignal } = {}): Promise<bigint> {
  const timeoutMs = opts.timeoutMs ?? 180_000;
  const intervalMs = opts.intervalMs ?? 2_000;
  const deadline = Date.now() + timeoutMs;
  let last = 0n;
  while (Date.now() < deadline) {
    if (opts.signal?.aborted) throw new Error("Stopped waiting. If your card was charged, the USDC will still arrive in your wallet: do not pay by card again.");
    try {
      last = await read();
      if (last >= need) return last;
    } catch {
      /* RPC blip: keep waiting */
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error("USDC has not arrived yet. If you finished the card payment, wait a minute and try Pay with card again. Do not pay twice.");
}
