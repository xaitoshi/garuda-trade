import { clamp } from "./format";

const QTY_DECIMALS: Record<string, number> = {
  H100: 3, H200: 3, B200: 3, B300: 3,
  OPENAI: 5, ANT: 3, DEEPSEEK: 4, DATABRICKS: 4, PERPLEXITY: 4, COGNITION: 4, CBRS: 4, UNITREE: 3,
};

function qtyDecimals(symbol?: string): number | undefined {
  if (!symbol) return undefined;
  return QTY_DECIMALS[symbol.trim().toUpperCase().replace(/-?(PERP|USD)$/, "")];
}

export function sizeStep(price: number, symbol?: string): number {
  const d = qtyDecimals(symbol);
  if (d !== undefined) return 1 / 10 ** d;
  if (!(price > 0)) return 0.01;
  return 10 ** Math.floor(Math.log10(1 / price));
}

export function roundSize(size: number, price: number, symbol?: string): number {
  const step = sizeStep(price, symbol);
  const dec = Math.max(0, Math.round(-Math.log10(step)));
  return Number((Math.floor(size / step + 1e-9) * step).toFixed(dec));
}

export function sizeForPct(pct: number, equity: number, leverage: number, price: number, symbol?: string): number {
  if (!(price > 0) || !(equity > 0)) return 0;
  return roundSize((pct * equity * leverage) / price, price, symbol);
}

export function marginFor(notional: number, cap: number): number {
  return cap > 0 ? notional / cap : notional;
}

/** Isolated-style liq estimate: long liq ≈ entry × (1 − 1/leverage), short ≈ entry × (1 + 1/leverage). */
export function estimateLiq(side: "long" | "short", entry: number, leverage: number): number | undefined {
  if (!(entry > 0) || !(leverage > 0)) return undefined;
  const px = side === "long" ? entry * (1 - 1 / leverage) : entry * (1 + 1 / leverage);
  return Math.max(0, px);
}

export function clampLeverage(n: number, max: number): number {
  return clamp(Math.round(n), 1, Math.max(1, max));
}

export const SIZE_PRESETS = [0.1, 0.25, 0.5, 1] as const;
