/** Solana wallets that belong to the Privy account (embedded, or an external one it signed in with). */
export function linkedSolanaAddresses(accounts: readonly { type: string }[] | undefined): string[] {
  return (accounts ?? []).flatMap((a) => {
    const w = a as { type: string; chainType?: string; address?: string };
    return w.type === "wallet" && w.chainType === "solana" && w.address ? [w.address] : [];
  });
}

/**
 * Create the embedded wallet of a new account. Privy's secure iframe may still be loading, and then creating fails, so try
 * for about 20 seconds. After every failure ask Privy whether the wallet exists after all: never make a second one.
 */
export async function createWalletWithRetry(o: { create: () => Promise<unknown>; refresh: () => Promise<boolean>; tries?: number; waitMs?: number; timeoutMs?: number }): Promise<boolean> {
  const { tries = 8, waitMs = 1500, timeoutMs = 15_000 } = o;
  for (let i = 0; i < tries; i++) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([o.create(), new Promise((_, no) => { timer = setTimeout(() => no(new Error("timeout")), timeoutMs); })]);
    } catch (e) {
      console.warn("[garuda] wallet not created yet:", e instanceof Error ? e.message : e);
    } finally {
      clearTimeout(timer);
    }
    if (await o.refresh().catch(() => false)) return true;
    if (i < tries - 1) await new Promise((r) => setTimeout(r, waitMs));
  }
  return false;
}

/** How long the Google or Discord page may take to open before the fallback. */
export const OAUTH_START_MS = 5_000;

/** True when the promise resolves in time. False when it fails or is still pending after `ms`. Never rejects. */
export function startsWithin(p: Promise<unknown>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), ms);
    p.then(() => resolve(true), () => resolve(false)).finally(() => clearTimeout(t));
  });
}
