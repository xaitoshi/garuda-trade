import { describe, expect, it } from "vitest";
import {
  accountBadge,
  asciiCharForLuma,
  ASCENDED_KNIGHT_SRC,
  formatShareRoe,
  closedFillSide,
  formatLeverage,
  isClosedTradeFill,
  newestClosedShare,
  reconstructEntry,
  shareInputFromFill,
  shareInputFromPosition,
  tradeRoe,
  tradeShareFilename,
  tradeShareView,
} from "../src/lib/tradeShareCard";
import type { ChallengeState, Fill, Position } from "../src/lib/types";

const ch = (o: Record<string, unknown> = {}): ChallengeState =>
  ({
    id: "ch_1",
    tier: "squire",
    stage: "evaluation",
    status: "active",
    lifecycle: "active",
    demo: false,
    knight: "Sir Pudding",
    account: { startingBalance: 5_000, requiredMargin: 200, grossNotional: 2_000, effectiveLeverage: 0.4 },
    positions: [],
    recentFills: [],
    risk: { startingBalance: 5_000 },
    ...o,
  }) as unknown as ChallengeState;

const pos = (o: Partial<Position> = {}): Position => ({
  symbol: "SOL",
  side: "long",
  size: 10,
  entryPrice: 140,
  markPrice: 147,
  notional: 1_470,
  unrealizedPnl: 70,
  leverageCap: 10,
  ...o,
});

const fill = (o: Partial<Fill> = {}): Fill => ({
  id: "f2",
  orderId: "o2",
  symbol: "SOL",
  side: "sell",
  price: 147,
  size: 10,
  notional: 1_470,
  fee: 0.5,
  realizedPnl: 70,
  forced: false,
  ts: Date.UTC(2026, 11, 23, 11, 2),
  closedSize: 10,
  closedDirection: "long",
  ...o,
});

describe("trade ROE", () => {
  it("computes ROE from notional and leverage", () => {
    // $70 PnL on $1,400 entry notional at 10x = $140 margin → +50%
    expect(tradeRoe(70, 1_400, 10)).toBeCloseTo(0.5);
  });

  it("prefers explicit margin when present", () => {
    expect(tradeRoe(70, 1_400, 10, 200)).toBeCloseTo(0.35);
  });

  it("falls back to unlevered PnL / notional when leverage is missing", () => {
    expect(tradeRoe(70, 1_400)).toBeCloseTo(0.05);
    expect(tradeRoe(70, 1_400, 0)).toBeCloseTo(0.05);
  });

  it("returns null when notional is missing", () => {
    expect(tradeRoe(70, 0)).toBeNull();
  });
});

describe("ascii knight ramp", () => {
  it("maps luminance onto the density ramp and uses the Ascended Knight asset", () => {
    expect(asciiCharForLuma(0)).toBe(" ");
    expect(asciiCharForLuma(1)).toBe("@");
    expect(asciiCharForLuma(0.5)).toMatch(/[:=\-+*#]/);
    expect(ASCENDED_KNIGHT_SRC).toBe("/art/knights/4-active.png");
    expect(formatShareRoe(-0.0004)).toBe("+0.0%");
    expect(formatShareRoe(0.032)).toBe("+3.2%");
  });
});

describe("share card labels", () => {
  it("formats leverage and omits it when missing", () => {
    expect(formatLeverage(10)).toBe("10x");
    expect(formatLeverage(4.96)).toBe("5x");
    expect(formatLeverage(undefined)).toBeNull();
    expect(formatLeverage(0)).toBeNull();
  });

  it("builds EVAL / FUNDED / DEMO badges from account size", () => {
    expect(accountBadge(ch())).toBe("EVAL · $5K");
    expect(accountBadge(ch({ stage: "funded", account: { startingBalance: 10_000 } }))).toBe("FUNDED · $10K");
    expect(accountBadge(ch({ demo: true, account: { startingBalance: 5_000 } }))).toBe("DEMO · $5K");
  });

  it("reconstructs a closed long from the fill", () => {
    const f = fill();
    expect(isClosedTradeFill(f)).toBe(true);
    expect(isClosedTradeFill(fill({ closedSize: 0, realizedPnl: 0, side: "buy" }))).toBe(false);
    expect(closedFillSide(f)).toBe("long");
    expect(reconstructEntry(f, "long")).toBeCloseTo(140);
  });

  it("shows USD PnL and notional when Show USD is on", () => {
    const input = shareInputFromPosition(ch(), pos(), undefined, Date.UTC(2026, 11, 23, 11, 2));
    const view = tradeShareView(input, true);
    expect(view.market).toBe("SOL-PERP");
    expect(view.sideLabel).toBe("LONG");
    expect(view.leverageLabel).toBe("10x");
    expect(view.statusLabel).toBe("OPEN");
    expect(view.roeLabel).toBe("+50.0%");
    expect(view.usdPnlLabel).toBe("+$70.00");
    expect(view.sizeLabel).toBe("$1,400.00");
    expect(view.markCaption).toBe("Mark");
    expect(view.tweetText).toContain("+$70.00");
    expect(view.filename).toBe("garuda-sol-long-open.png");
  });

  it("hides USD PnL and USD size when Show USD is off, keeping ROE", () => {
    const input = shareInputFromFill(ch(), fill(), { markets: [{ symbol: "SOL", class: "crypto", maxLeverage: 10 }] });
    const view = tradeShareView(input, false);
    expect(view.statusLabel).toBe("CLOSED");
    expect(view.markCaption).toBe("Exit");
    expect(view.roeLabel).toBe("+50.0%");
    expect(view.usdPnlLabel).toBeNull();
    expect(view.sizeLabel).toBe("10.00 SOL");
    expect(view.tweetText).not.toMatch(/\$/);
    expect(view.tweetText).toContain("+50.0%");
    expect(view.filename).toBe(tradeShareFilename("SOL", "long", "closed"));
  });

  it("picks the newest closing fill after a close", () => {
    const prev = ch({ recentFills: [fill({ id: "f1", closedSize: 0, realizedPnl: 0, side: "buy" })] });
    const next = ch({ recentFills: [...prev.recentFills, fill({ id: "f2" })] });
    const card = newestClosedShare(prev, next);
    expect(card?.status).toBe("closed");
    expect(card?.pnlUsd).toBe(70);
    expect(newestClosedShare(next, next)).toBeNull();
  });
});
