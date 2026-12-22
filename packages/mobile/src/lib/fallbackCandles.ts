import type { Candle } from "./types";

/** Deterministic preview candles so the Trade chart never renders as a blank box. */
export function fallbackCandles(symbol: string, bars = 64, now = Date.now()): Candle[] {
  const seed = [...symbol].reduce((s, c) => s + c.charCodeAt(0), 0);
  const start = symbol === "BTC" ? 45_000 : symbol === "ETH" ? 3_200 : symbol === "SOL" ? 140 : 100;
  const step = 60 * 60 * 1000;
  const out: Candle[] = [];
  let price = start;
  for (let i = bars - 1; i >= 0; i--) {
    const t = now - i * step;
    const wave = Math.sin((seed + i) * 0.37) * start * 0.008;
    const drift = Math.cos((seed + i) * 0.11) * start * 0.004;
    const open = price;
    const close = Math.max(0.0001, open + wave + drift);
    const high = Math.max(open, close) + Math.abs(wave) * 0.45;
    const low = Math.min(open, close) - Math.abs(drift) * 0.45;
    out.push({ time: t, open, high, low, close, volume: 10 + ((seed + i) % 40) });
    price = close;
  }
  return out;
}

export function normalizeCandles(raw: unknown): Candle[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { candles?: unknown }).candles)
      ? (raw as { candles: unknown[] }).candles
      : [];
  return list
    .map((row) => {
      const c = row as Partial<Candle> & { t?: number };
      const time = Number(c.time ?? c.t);
      const open = Number(c.open);
      const high = Number(c.high);
      const low = Number(c.low);
      const close = Number(c.close);
      if (![time, open, high, low, close].every(Number.isFinite)) return null;
      return { time, open, high, low, close, volume: Number(c.volume) || 0 };
    })
    .filter((c): c is Candle => c !== null);
}
