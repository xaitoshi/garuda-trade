const env = (import.meta as { env?: Record<string, string | undefined> }).env;

/**
 * Off unless the web build sets VITE_FARCASTER_WALLET=1.
 * This does not change checkout server logic or any live-money flag.
 */
export const FARCASTER_WALLET_ENABLED = env?.VITE_FARCASTER_WALLET === "1";
