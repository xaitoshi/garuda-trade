import type { ParsedSpec } from "./api";

const SYMBOLS = ["EURUSD", "GBPUSD", "USDJPY", "BTC", "ETH", "SOL", "JUP"];
const TIERS = ["pixel_knight", "squire", "knight", "paladin", "ascended"] as const;

export function titleFromPrompt(text: string): string {
  const t = text.trim().replace(/\s+/g, " ");
  return t.length <= 48 ? t : `${t.slice(0, 45)}…`;
}

/** Local parser used when the server chat is off (`pnpm api` without OPENROUTER_API_KEY). */
export function parseStrategyPrompt(text: string, current?: ParsedSpec | null): { symbol: string; timeframe: string; tier: string; lastDays: number; template: Record<string, unknown> } {
  const raw = text.trim();
  const lower = raw.toLowerCase();
  const symbol = SYMBOLS.find((s) => new RegExp(`\\b${s}\\b`, "i").test(raw)) ?? current?.symbol ?? "BTC";
  const tfHit = raw.match(/\b(5m|15m|30m|1h|4h|1d)\b/i);
  const timeframe = tfHit?.[1]?.toLowerCase() ?? current?.timeframe ?? "1h";
  const daysHit = lower.match(/last\s+(\d+)\s+days?/);
  const lastDays = daysHit ? Math.min(400, Math.max(1, Number(daysHit[1]))) : current?.lastDays ?? 30;
  const tier = TIERS.find((t) => lower.includes(t.replace("_", " ")) || lower.includes(t)) ?? current?.tier ?? "squire";
  const template: Record<string, unknown> = { ...(current?.template ?? {}) };
  if (/\brsi\b/.test(lower)) template.name = "rsi";
  else if (/breakout|lookback/.test(lower)) template.name = "breakout";
  else if (/ma cross|moving average/.test(lower)) template.name = "ma_cross";
  else if (!template.name) template.name = "rsi";
  if (template.name === "rsi") {
    template.period = template.period ?? 14;
    const below = raw.match(/(?:rsi\s*)?(?:<|under|below)\s*(\d+)/i);
    const above = raw.match(/(?:rsi\s*)?(?:>|over|above)\s*(\d+)/i);
    if (below) template.entryBelow = Number(below[1]);
    else if (template.entryBelow === undefined) template.entryBelow = 30;
    if (above) template.entryAbove = Number(above[1]);
    if (/\bshort\b/.test(lower) && !/\blong\b/.test(lower)) template.side = "short";
    else if (!template.side) template.side = "long";
  }
  if (template.name === "ma_cross") {
    const pair = raw.match(/(\d+)\s*\/\s*(\d+)/);
    template.fast = pair ? Number(pair[1]) : template.fast ?? 10;
    template.slow = pair ? Number(pair[2]) : template.slow ?? 30;
  }
  if (template.name === "breakout") template.lookback = template.lookback ?? 20;
  const stop = raw.match(/(\d+(?:\.\d+)?)\s*%\s*stop/) || raw.match(/stop(?:\s*loss)?(?:\s*(?:to|of|at))?\s*(\d+(?:\.\d+)?)\s*%/);
  if (stop) template.stopLossPct = Number(stop[1]);
  const tp = raw.match(/(\d+(?:\.\d+)?)\s*%\s*(?:take profit|tp)/) || raw.match(/(?:take profit|tp)(?:\s*(?:to|of|at))?\s*(\d+(?:\.\d+)?)\s*%/);
  if (tp) template.takeProfitPct = Number(tp[1]);
  return { symbol, timeframe, tier, lastDays, template };
}

export function backtestBodyFromPrompt(text: string, current?: ParsedSpec | null, now = Date.now()) {
  const parsed = parseStrategyPrompt(text, current);
  return {
    symbol: parsed.symbol,
    timeframe: parsed.timeframe,
    tier: parsed.tier,
    from: now - parsed.lastDays * 86_400_000,
    to: now,
    template: parsed.template,
  };
}
