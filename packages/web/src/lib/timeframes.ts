export const CANDLE_TF = ["1m", "5m", "15m", "30m", "1h", "4h", "1d"] as const;
export type Tf = (typeof CANDLE_TF)[number];
export const TF_MS: Record<Tf, number> = { "1m": 60_000, "5m": 300_000, "15m": 900_000, "30m": 1_800_000, "1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000 };
/** Candles back that count as "24h" for the header change chip. */
export const TF_BARS: Record<Tf, number> = { "1m": 1440, "5m": 288, "15m": 96, "30m": 48, "1h": 24, "4h": 6, "1d": 1 };

const KEY = "garuda.chartTf";
/** The time frame picked last time. */
export const readTf = (): Tf => {
  try {
    const v = globalThis.localStorage?.getItem(KEY);
    return CANDLE_TF.find((t) => t === v) ?? "1h";
  } catch {
    return "1h";
  }
};
export const writeTf = (tf: Tf): void => {
  try { globalThis.localStorage?.setItem(KEY, tf); } catch { /* private mode */ }
};
/** Time left until the bar closes: 04:59, or 03:04:59 from an hour up. */
export function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  return `${s >= 3600 ? `${two(Math.floor(s / 3600))}:` : ""}${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}
