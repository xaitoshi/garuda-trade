import type { ParsedSpec } from "./chat.js";

const SYMBOLS = ["EURUSD", "GBPUSD", "USDJPY", "BTC", "ETH", "SOL", "JUP"];
const TIERS = ["pixel_knight", "squire", "knight", "paladin", "ascended"] as const;

export interface ParsedPrompt {
  args: {
    symbol: string;
    timeframe: string;
    tier: string;
    lastDays: number;
    template: Record<string, unknown>;
  };
  followUp: boolean;
}

/** Turn a plain-language sandbox prompt into run_backtest arguments. Follow-ups merge onto the last spec. */
export function parseStrategyPrompt(text: string, current?: ParsedSpec | null): ParsedPrompt {
  const raw = text.trim();
  const lower = raw.toLowerCase();
  const followUp = Boolean(current) && /stop|take profit|tighten|instead|now |try |use |add |same|again|rerun|%|leverage/.test(lower) && !SYMBOLS.some((s) => lower.includes(s.toLowerCase()) && !current?.symbol.toLowerCase().includes(s.toLowerCase()) && lower.split(/\s+/).length < 8);

  const symbol = SYMBOLS.find((s) => new RegExp(`\\b${s}\\b`, "i").test(raw)) ?? current?.symbol ?? "BTC";
  const tfHit = raw.match(/\b(5m|15m|30m|1h|4h|1d)\b/i);
  const timeframe = (tfHit?.[1]?.toLowerCase() ?? current?.timeframe ?? "1h") as string;
  const daysHit = lower.match(/last\s+(\d+)\s+days?/);
  const lastDays = daysHit ? Math.min(400, Math.max(1, Number(daysHit[1]))) : current?.lastDays ?? 30;
  const tier = TIERS.find((t) => lower.includes(t.replace("_", " ")) || lower.includes(t)) ?? current?.tier ?? "squire";

  const template: Record<string, unknown> = { ...(current?.template ?? {}) };
  if (/\brsi\b/.test(lower) || (!template.name && /rsi/.test(lower))) template.name = "rsi";
  else if (/breakout|lookback/.test(lower)) template.name = "breakout";
  else if (/ma cross|moving average|\bma\b/.test(lower)) template.name = "ma_cross";
  else if (!template.name) template.name = /\brsi\b/.test(lower) ? "rsi" : "rsi";

  if (template.name === "rsi") {
    template.period = numAfter(lower, /rsi\s*\(?\s*(\d+)/) ?? template.period ?? 14;
    const below = raw.match(/(?:rsi\s*)?(?:<|under|below)\s*(\d+)/i);
    const above = raw.match(/(?:rsi\s*)?(?:>|over|above)\s*(\d+)/i);
    if (below) template.entryBelow = Number(below[1]);
    else if (template.entryBelow === undefined) template.entryBelow = 30;
    if (above) template.entryAbove = Number(above[1]);
    if (/\bshort\b/.test(lower) && !/\blong\b/.test(lower)) template.side = "short";
    else if (/\bboth\b/.test(lower)) template.side = "both";
    else if (!template.side) template.side = "long";
  }
  if (template.name === "ma_cross") {
    const pair = raw.match(/(\d+)\s*\/\s*(\d+)/);
    if (pair) {
      template.fast = Number(pair[1]);
      template.slow = Number(pair[2]);
    } else {
      template.fast = template.fast ?? 10;
      template.slow = template.slow ?? 30;
    }
  }
  if (template.name === "breakout") {
    template.lookback = numAfter(lower, /(\d+)\s*(?:bar|lookback)/) ?? template.lookback ?? 20;
  }

  const stop = raw.match(/(\d+(?:\.\d+)?)\s*%\s*stop/) || raw.match(/stop(?:\s*loss)?(?:\s*(?:to|of|at))?\s*(\d+(?:\.\d+)?)\s*%/);
  if (stop) template.stopLossPct = Number(stop[1]);
  const tp = raw.match(/(\d+(?:\.\d+)?)\s*%\s*(?:take profit|tp)/) || raw.match(/(?:take profit|tp)(?:\s*(?:to|of|at))?\s*(\d+(?:\.\d+)?)\s*%/);
  if (tp) template.takeProfitPct = Number(tp[1]);

  return {
    followUp: Boolean(current) && followUp,
    args: { symbol, timeframe, tier, lastDays, template },
  };
}

function numAfter(text: string, re: RegExp): number | undefined {
  const m = text.match(re);
  return m ? Number(m[1]) : undefined;
}

export function titleFromPrompt(text: string): string {
  const t = text.trim().replace(/\s+/g, " ");
  return t.length <= 48 ? t : `${t.slice(0, 45)}…`;
}
