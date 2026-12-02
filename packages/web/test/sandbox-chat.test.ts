import { describe, expect, it } from "vitest";
import { ApiError, type BacktestStats, type ParsedSpec } from "../src/lib/api";
import {
  CHAT_EXAMPLES,
  CHAT_SOON,
  applySuggestion,
  chatErrorText,
  ghostSuffix,
  matchSuggestions,
  nextExampleIndex,
  placeholderPaused,
  reduceSuggestKey,
  specRows,
  statItems,
} from "../src/lib/sandboxChat";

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
});

describe("strategy placeholder", () => {
  it("walks the examples and then wraps", () => {
    expect(nextExampleIndex(0)).toBe(1);
    expect(nextExampleIndex(CHAT_EXAMPLES.length - 1)).toBe(0);
  });

  it("holds the example while the field is focused or not empty", () => {
    expect(placeholderPaused("", false)).toBe(false);
    expect(placeholderPaused("", true)).toBe(true);
    expect(placeholderPaused("btc", false)).toBe(true);
  });
});

describe("strategy suggestions", () => {
  it("returns nothing until the trader types", () => {
    expect(matchSuggestions("")).toEqual([]);
    expect(matchSuggestions("   ")).toEqual([]);
  });

  it("ranks a full example ahead of the matching phrase", () => {
    const btc = matchSuggestions("btc");
    expect(btc[0]?.label).toBe(CHAT_EXAMPLES[0]);
    expect(btc.map((s) => s.label)).not.toContain("BTC");
    expect(matchSuggestions("bt").map((s) => s.label)).toContain("BTC");
    expect(btc.length).toBeLessThanOrEqual(5);

    const eth = matchSuggestions("eth");
    expect(eth[0]?.label).toBe(CHAT_EXAMPLES[1]);
    expect(eth[0]?.label).toContain("Knight");

    expect(matchSuggestions("breakout")[0]?.label).toBe(CHAT_EXAMPLES[2]);
    expect(matchSuggestions("sol")[0]?.label).toBe(CHAT_EXAMPLES[3]);
    expect(matchSuggestions("knight")[0]?.label).toBe(CHAT_EXAMPLES[1]);
    expect(matchSuggestions("kn").some((s) => s.label === "Knight")).toBe(true);
    expect(matchSuggestions("rsi").filter((s) => s.kind === "example").map((s) => s.label)).toEqual([CHAT_EXAMPLES[0], CHAT_EXAMPLES[3]]);
    expect(matchSuggestions("zzzz")).toEqual([]);
  });

  it("hides a phrase the trader already wrote", () => {
    const labels = matchSuggestions("Buy BTC when RSI < 30").map((s) => s.label);
    expect(labels).not.toContain("BTC");
    expect(labels).not.toContain("RSI < 30");
  });

  it("ghosts only a continuation of the typed text", () => {
    const example = CHAT_EXAMPLES[0];
    expect(ghostSuffix("Buy BTC", { id: "e", label: example, kind: "example" })).toBe(example.slice("Buy BTC".length));
    expect(ghostSuffix("zzz", { id: "e", label: example, kind: "example" })).toBe("");
    expect(ghostSuffix("", { id: "e", label: example, kind: "example" })).toBe("");
  });

  it("replaces with an example and completes a phrase", () => {
    const example = { id: "e", label: CHAT_EXAMPLES[1], kind: "example" as const };
    expect(applySuggestion("eth", example)).toBe(CHAT_EXAMPLES[1]);
    expect(applySuggestion("Buy BTC when rs", { id: "p", label: "RSI < 30", kind: "phrase" })).toBe("Buy BTC when RSI < 30");
    expect(applySuggestion("ETH, 1h", { id: "p", label: "Knight", kind: "phrase" })).toBe("ETH, 1h, Knight");
    expect(applySuggestion("ETH, 1h, ", { id: "p", label: "Knight", kind: "phrase" })).toBe("ETH, 1h, Knight");
  });

  it("moves, accepts, dismisses, and sends from the keyboard", () => {
    const open = { open: true, index: 0, count: 3, text: "btc" };
    expect(reduceSuggestKey(open, "ArrowDown").index).toBe(1);
    expect(reduceSuggestKey({ ...open, index: 2 }, "ArrowDown").index).toBe(0);
    expect(reduceSuggestKey(open, "ArrowUp").index).toBe(2);
    const accepted = reduceSuggestKey(open, "Enter");
    expect(accepted).toMatchObject({ accept: "suggestion", prevent: true });
    expect(accepted.submit).toBeUndefined();
    expect(reduceSuggestKey(open, "Tab")).toMatchObject({ accept: "suggestion" });
    expect(reduceSuggestKey(open, "Tab", true).accept).toBeUndefined();
    expect(reduceSuggestKey(open, "Escape")).toMatchObject({ dismiss: true, open: false });
    expect(reduceSuggestKey(open, "Enter", true).submit).toBeUndefined();
    expect(reduceSuggestKey({ open: false, index: 0, count: 0, text: "" }, "Tab")).toMatchObject({ accept: "example", prevent: true });
    const submit = reduceSuggestKey({ open: false, index: 0, count: 0, text: "" }, "Enter");
    expect(submit.submit).toBe(true);
    expect(submit.accept).toBeUndefined();
    expect(reduceSuggestKey({ open: false, index: 0, count: 0, text: "btc" }, "Tab").prevent).toBe(false);
  });
});
