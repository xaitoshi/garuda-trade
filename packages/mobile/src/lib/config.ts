const DEFAULT_API = "https://garuda.markets/api";

/** API base URL. Override with EXPO_PUBLIC_GARUDA_API_URL (no trailing slash). */
export function apiBaseUrl(raw = process.env.EXPO_PUBLIC_GARUDA_API_URL): string {
  const value = (raw ?? DEFAULT_API).trim().replace(/\/$/, "");
  return value || DEFAULT_API;
}

export const API_URL = apiBaseUrl();

export const WEB_ORIGIN = "https://garuda.markets";
export const WEB_CHALLENGES = "https://garuda.markets/challenges";
export const WEB_SIGN_IN = "https://garuda.markets";

export const POLL = { marketsMs: 8_000, marketMs: 2_000, chartMs: 15_000, accountMs: 4_000 } as const;

export const TIMEFRAMES = ["15m", "1h", "4h", "1d"] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];
