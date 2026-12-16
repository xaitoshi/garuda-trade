import { describe, expect, it } from "vitest";
import { bracketPnl } from "../src/lib/bracketPnl";
import {
  EVAL_TARGET_LABEL,
  EVAL_TARGET_PRICE_SPAN,
  evalPassTargetForAccount,
  evalPassTargetPrice,
  evalTargetPlacement,
  evalTargetAccountFromChallenge,
  type EvalTargetAccount,
} from "../src/lib/evalPassTarget";
import type { ChallengeState } from "../src/lib/types";

const squire = (over: Partial<EvalTargetAccount> = {}): EvalTargetAccount => ({
  stage: "evaluation",
  status: "active",
  balance: 5_000,
  targetBalance: 5_500,
  targetMet: false,
  positions: [],
  ...over,
});

describe("eval pass target price", () => {
  it("puts a long above the entry and a short below it", () => {
    // 2 units, entry 100, $48.20 still to the target. Same dollars the TP tag would show.
    const long = evalPassTargetPrice({ side: "long", entry: 100, size: 2, gap: 48.2, mark: 100 });
    expect(long?.price).toBeCloseTo(124.1);
    expect(long?.gap).toBeCloseTo(48.2);
    expect(bracketPnl("long", 100, long!.price, 2)).toBeCloseTo(48.2);

    const short = evalPassTargetPrice({ side: "short", entry: 100, size: 2, gap: 21.1, mark: 100 });
    expect(short?.price).toBeCloseTo(89.45);
    expect(bracketPnl("short", 100, short!.price, 2)).toBeCloseTo(21.1);
    expect(short!.price).toBeLessThan(100);
    expect(long!.price).toBeGreaterThan(100);
  });

  it("uses the remaining gap when the account is already partly in closed profit", () => {
    // Squire target $5,500, closed balance already $5,200, so $300 is left. BTC short 0.05 at 100,000.
    const btc = evalPassTargetForAccount(
      squire({
        balance: 5_200,
        positions: [{ symbol: "BTC", side: "short", size: 0.05, entryPrice: 100_000, markPrice: 100_000 }],
      }),
      "BTC",
    );
    expect(btc?.gap).toBeCloseTo(300);
    expect(btc?.price).toBeCloseTo(94_000);
    expect(bracketPnl("short", 100_000, btc!.price, 0.05)).toBeCloseTo(300);

    const long = evalPassTargetForAccount(
      squire({
        balance: 5_200,
        positions: [{ symbol: "BTC", side: "long", size: 0.05, entryPrice: 100_000, markPrice: 99_000 }],
      }),
      "BTC",
    );
    expect(long?.price).toBeCloseTo(106_000);
  });

  it("hides the level when the profit target is already met", () => {
    const met = squire({
      balance: 5_500,
      targetMet: true,
      positions: [{ symbol: "BTC", side: "short", size: 0.1, entryPrice: 100_000, markPrice: 100_000 }],
    });
    expect(evalPassTargetForAccount(met, "BTC")).toBeUndefined();
    // Closed balance already past the target, even if the flag were stale.
    expect(
      evalPassTargetPrice({ side: "long", entry: 100, size: 1, gap: 5_500 - 5_600, mark: 100 }),
    ).toBeUndefined();
    expect(evalPassTargetPrice({ side: "short", entry: 100, size: 1, gap: 0, mark: 100 })).toBeUndefined();
  });

  it("hides the level when this market has no open position", () => {
    const ethOnly = squire({
      positions: [{ symbol: "ETH", side: "long", size: 2, entryPrice: 3_000, markPrice: 3_000 }],
    });
    expect(evalPassTargetForAccount(ethOnly, "BTC")).toBeUndefined();
    expect(evalPassTargetForAccount(squire(), "BTC")).toBeUndefined();
    expect(evalPassTargetPrice({ side: "long", entry: 100, size: 0, gap: 500, mark: 100 })).toBeUndefined();
  });

  it("ignores a position on another market, including a hedge that is already in profit", () => {
    const account = squire({
      positions: [
        { symbol: "BTC", side: "short", size: 0.05, entryPrice: 100_000, markPrice: 100_000 },
        { symbol: "ETH", side: "long", size: 50, entryPrice: 3_000, markPrice: 3_200 },
      ],
    });
    const onBtc = evalPassTargetForAccount(account, "BTC");
    expect(onBtc?.price).toBeCloseTo(90_000);
    expect(onBtc?.gap).toBeCloseTo(500);
    // The ETH leg is a different symbol. Charting ETH prices only that leg.
    expect(evalPassTargetForAccount(account, "ETH")?.price).toBeCloseTo(3_000 + 500 / 50);
  });

  it("hides a funded account, a passed account, and a wounded account", () => {
    const pos = [{ symbol: "SOL", side: "long" as const, size: 10, entryPrice: 100, markPrice: 100 }];
    expect(evalPassTargetForAccount(squire({ stage: "funded", targetBalance: null, positions: pos }), "SOL")).toBeUndefined();
    expect(evalPassTargetForAccount(squire({ status: "passed", targetMet: true, positions: pos }), "SOL")).toBeUndefined();
    expect(evalPassTargetForAccount(squire({ status: "wounded", positions: pos }), "SOL")).toBeUndefined();
  });

  it("hides a non-positive price and a price outside the 2× band", () => {
    // Short cannot reach a $150 gap from entry 100 with size 1: the price would be −50.
    expect(evalPassTargetPrice({ side: "short", entry: 100, size: 1, gap: 150, mark: 100 })).toBeUndefined();
    // Long would need 400, which is more than double the entry and the mark.
    expect(evalPassTargetPrice({ side: "long", entry: 100, size: 1, gap: 300, mark: 100 })).toBeUndefined();
    // Inclusive edge of the band is still shown.
    const edge = evalPassTargetPrice({ side: "long", entry: 100, size: 1, gap: 100, mark: 100 });
    expect(edge?.price).toBeCloseTo(100 * EVAL_TARGET_PRICE_SPAN);
    // Mark has run far past the level. The level is still near the entry, so it stays.
    const ran = evalPassTargetPrice({ side: "long", entry: 100, size: 10, gap: 50, mark: 20 });
    expect(ran?.price).toBeCloseTo(105);
  });

  it("reads the closed-balance target from the challenge, not equity", () => {
    const c = {
      stage: "evaluation",
      status: "active",
      account: { balance: 5_200, equity: 9_999 },
      pathToFunded: { targetBalance: 5_500, targetMet: false },
      risk: { targetEquity: 1, targetProgressPct: 0 },
      positions: [{ symbol: "EURUSD", side: "long", size: 10_000, entryPrice: 1.08, markPrice: 1.081 }],
    } as unknown as Pick<ChallengeState, "stage" | "status" | "account" | "pathToFunded" | "risk" | "positions">;
    const view = evalTargetAccountFromChallenge(c);
    expect(view.targetBalance).toBe(5_500);
    expect(view.balance).toBe(5_200);
    const q = evalPassTargetForAccount(view, "EURUSD", 1.082);
    expect(q?.gap).toBeCloseTo(300);
    expect(q?.price).toBeCloseTo(1.11);
    // A funded snapshot has no profit target even if the risk payload still carries a number.
    const funded = evalTargetAccountFromChallenge({ ...c, stage: "funded", pathToFunded: null } as typeof c);
    expect(funded.targetBalance).toBeNull();
    expect(evalPassTargetForAccount(funded, "EURUSD")).toBeUndefined();
  });

  it("prices an FX position with the same formula", () => {
    const eur = evalPassTargetPrice({ side: "short", entry: 1.08, size: 10_000, gap: 50, mark: 1.08 });
    expect(eur?.price).toBeCloseTo(1.075);
    expect(bracketPnl("short", 1.08, eur!.price, 10_000)).toBeCloseTo(50);
    expect(EVAL_TARGET_LABEL).toBe("Profit target");
  });
});

describe("eval target placement", () => {
  it("draws the line when the target sits inside the plot", () => {
    expect(evalTargetPlacement(0, 400)).toBe("line");
    expect(evalTargetPlacement(200, 400)).toBe("line");
    expect(evalTargetPlacement(400, 400)).toBe("line");
  });

  it("pins to the top when the target is above the plot and to the bottom when it is under it", () => {
    expect(evalTargetPlacement(-0.4, 400)).toBe("above");
    expect(evalTargetPlacement(-80, 400)).toBe("above");
    expect(evalTargetPlacement(400.2, 400)).toBe("below");
    expect(evalTargetPlacement(900, 400)).toBe("below");
  });

  it("waits until the plot has a height", () => {
    expect(evalTargetPlacement(10, 0)).toBeUndefined();
    expect(evalTargetPlacement(10, -1)).toBeUndefined();
    expect(evalTargetPlacement(Number.NaN, 400)).toBeUndefined();
    expect(evalTargetPlacement(10, Number.POSITIVE_INFINITY)).toBeUndefined();
  });
});
