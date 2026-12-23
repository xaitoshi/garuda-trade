import { describe, expect, it } from "vitest";
import { ApiError, type BacktestStats, type ParsedSpec } from "../src/lib/api";
import { CHAT_EXAMPLES, CHAT_SOON, chatErrorText, exampleAt, ghostSuffix, specRows, statItems, suggestExamples } from "../src/lib/sandboxChat";
import { parseStrategyPrompt, titleFromPrompt } from "../src/lib/strategyParse";

const stats: BacktestStats = { startingBalance: 5000, endingBalance: 5123.45, pnl: 123.45, pnlPct: 2.47, roundTrips: 4, wins: 3, losses: 1, winRate: 0.75, fills: 8, fees: 12.3, maxDrawdown: 80.5, maxDrawdownPct: 1.6, funding: "unavailable", openPosition: false };

describe("sandbox chat helpers", () => {
  it("formats the headline stats", () => {
    const items = Object.fromEntries(statItems(stats).map((i) => [i.label, i]));
    expect(items["PnL"]!.value).toBe("+$123.45 (+2.47%)");
    expect(items["PnL"]!.tone).toBe("up");
    expect(items["Win rate"]!.value).toBe("75.0% (3 of 4)");
    expect(items["Max drawdown"]!.value).toBe("$80.50 (1.60%)");
    expect(items["Fees"]!.value).toBe("$12.30");
    expect(items["Funding"]!.value).toBe("Not in this data");
  });

  it("handles no closed trades and a loss", () => {
    const items = Object.fromEntries(statItems({ ...stats, pnl: -50, pnlPct: -1, winRate: null, roundTrips: 0, wins: 0, losses: 0, openPosition: true }).map((i) => [i.label, i]));
    expect(items["Win rate"]!.value).toBe("No closed trades");
    expect(items["PnL"]!.tone).toBe("dn");
    expect(items["Fills"]!.value).toContain("still open");
  });

  it("shows every field of the parsed strategy", () => {
    const spec: ParsedSpec = { symbol: "BTC", timeframe: "1h", tier: "squire", lastDays: 90, template: { name: "rsi", entryBelow: 30, stopLossPct: 2, takeProfitPct: 4 } };
    const rows = Object.fromEntries(specRows(spec));
    expect(rows["Market"]).toBe("BTC 1h");
    expect(rows["Range"]).toBe("Last 90 days");
    expect(rows["Entry"]).toBe("RSI(14), long below 30");
    expect(rows["Stop"]).toBe("2% from entry");
    expect(rows["Take profit"]).toBe("4% from entry");
    const short = Object.fromEntries(specRows({ ...spec, template: { name: "ma_cross", fast: 5, slow: 20, side: "short" } }));
    expect(short["Entry"]).toBe("short MA cross 5/20");
    expect(short["Stop"]).toBe("None");
  });

  it("explains errors in plain words", () => {
    expect(chatErrorText(new ApiError(503, "chat_disabled", "x"))).toBe(CHAT_SOON);
    expect(chatErrorText(new ApiError(401, "unauthorized", "x"))).toMatch(/Sign in/);
    expect(chatErrorText(new ApiError(429, "rate_limited", "Too many chat messages.", { retryAfterSeconds: 12 }))).toBe("Too many chat messages. Try again in 12s.");
    expect(chatErrorText(new ApiError(429, "chat_budget_exhausted", "Used today's allowance."))).toBe("Used today's allowance.");
  });

  it("ships the example prompt from the brief", () => {
    expect(CHAT_EXAMPLES[0]).toBe("Buy BTC when RSI < 30, 2% stop, 4% take profit, last 90 days");
  });

  it("rotates one example at a time and suggests as you type", () => {
    expect(exampleAt(0)).toBe(CHAT_EXAMPLES[0]);
    expect(exampleAt(4)).toBe(CHAT_EXAMPLES[0]);
    expect(exampleAt(-1)).toBe(CHAT_EXAMPLES[3]);
    expect(suggestExamples("")).toEqual([]);
    expect(suggestExamples("rsi").map((s) => s.includes("RSI"))).toEqual([true, true]);
    expect(suggestExamples(CHAT_EXAMPLES[0])).toEqual([]);
    expect(ghostSuffix("Buy BTC")).toBe(CHAT_EXAMPLES[0].slice("Buy BTC".length));
    expect(ghostSuffix("zzz")).toBe("");
    expect(ghostSuffix("")).toBe("");
  });

  it("titles a chat from the first prompt and parses a follow-up stop", () => {
    expect(titleFromPrompt("Buy BTC when RSI < 30, 2% stop, 4% take profit, last 90 days")).toMatch(/Buy BTC/);
    const first = parseStrategyPrompt("Buy BTC when RSI < 30, 2% stop, last 90 days");
    expect(first.symbol).toBe("BTC");
    expect(first.template.stopLossPct).toBe(2);
    const next = parseStrategyPrompt("add a 1% stop", { symbol: "BTC", timeframe: "1h", tier: "squire", lastDays: 90, template: { name: "rsi", entryBelow: 30, stopLossPct: 2 } });
    expect(next.template.stopLossPct).toBe(1);
  });
});
