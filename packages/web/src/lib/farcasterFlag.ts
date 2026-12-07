const env = (import.meta as { env?: Record<string, string | undefined> }).env;

/** Off unless the web build sets VITE_FARCASTER_WALLET=1. Does not change checkout or any live-money flag. */
export function farcasterWalletEnabled(flag: string | undefined): boolean {
  return flag === "1";
}

export const FARCASTER_WALLET_ENABLED = farcasterWalletEnabled(env?.VITE_FARCASTER_WALLET);

/** Off unless the web build sets VITE_MINIAPP_TRADING=1. Does not change checkout or any live-money flag. */
export const MINIAPP_TRADING = env?.VITE_MINIAPP_TRADING === "1";

/** Which wallet provider the shell mounts. The Farcaster provider is only for the flagged mini-app routes. */
export function usesFarcasterWallet(pathname: string, flags: { wallet: boolean; trading: boolean }): boolean {
  return (flags.wallet && pathname.startsWith("/m/start")) || (flags.trading && pathname.startsWith("/m/desk"));
}
