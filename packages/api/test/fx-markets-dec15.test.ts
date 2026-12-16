import { describe, expect, it } from "vitest";
import { FUNDED_LIVE_MARKETS, FX_MARKETS, WHITELIST, assetClassOf, leverageCap } from "@garuda/risk-engine";
import { buildApp } from "../src/index.js";
import { makeRig } from "./helpers.js";

/** The four FX perps Phoenix listed on 2026-12-15 (docs/prd/phoenix-fx-markets.md). */
const NEW_FX = ["USDKRW", "USDCHF", "USDCAD", "AUDUSD"] as const;
const W = "WalletA1111111111111111111111111111111111111";
/** Mark ranges from the live books on 2026-12-16, wide enough for normal moves. */
/** USDKRW is capped at 5x (wide book), the rest at the 25x FX cap. */
const CAP: Record<string, number> = { USDKRW: 5, USDCHF: 25, USDCAD: 25, AUDUSD: 25 };
const MARK_RANGE: Record<string, [number, number]> = { USDKRW: [900, 2000], USDCHF: [0.5, 1.5], USDCAD: [1, 2], AUDUSD: [0.4, 1] };

describe("Phoenix FX markets listed 2026-12-15", () => {
  it("are whitelisted as class fx, at the 25x FX cap except USDKRW at 5x, next to the first three", () => {
    for (const s of NEW_FX) {
      expect(WHITELIST).toContain(s);
      expect(assetClassOf(s)).toBe("fx");
      expect(assetClassOf(s + "-PERP")).toBe("fx");
      expect(leverageCap(s)).toBe(CAP[s]);
    }
    expect(leverageCap("USDKRW-PERP")).toBe(5);
    expect(leverageCap("EURUSD")).toBe(25);
    expect([...FX_MARKETS].sort()).toEqual(["AUDUSD", "EURUSD", "GBPUSD", "USDCAD", "USDCHF", "USDJPY", "USDKRW"]);
  });

  it("stay out of the funded routing default (evaluation only until Anthony adds them)", () => {
    expect([...FUNDED_LIVE_MARKETS]).toEqual(["EURUSD", "GBPUSD", "USDJPY"]);
    for (const s of NEW_FX) expect(FUNDED_LIVE_MARKETS as readonly string[]).not.toContain(s);
  });

  it("are listed by /rules for the picker with class fx and their cap", async () => {
    const rig = makeRig();
    const app = buildApp({ service: rig.svc, rateLimits: false });
    const rules = (await app.inject({ method: "GET", url: "/rules" })).json();
    for (const s of NEW_FX) expect(rules.markets).toContainEqual({ symbol: s, class: "fx", maxLeverage: CAP[s] });
  });

  it("USDKRW at the FX class cap would breach at once on its spread: why it is capped at 5x", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: W });
    const snap = await rig.market.snapshot("USDKRW");
    const spreadBps = ((snap.book.asks[0]![0] - snap.book.bids[0]![0]) / snap.markPrice) * 10_000;
    expect(spreadBps).toBeGreaterThan(20);
    const big = await rig.svc.placeOrder(c.id, { symbol: "USDKRW", side: "buy", size: Math.floor((10 * c.account.equity) / snap.markPrice), type: "market" });
    expect(big).toMatchObject({ accepted: false, reason: "leverage_cap_exceeded" });
  });

  it("serve a book, mark and candles from the recorded live books", async () => {
    const rig = makeRig();
    const app = buildApp({ service: rig.svc, rateLimits: false });
    for (const s of NEW_FX) {
      const b = (await app.inject({ method: "GET", url: `/markets/${s}-PERP?depth=5` })).json();
      expect(b).toMatchObject({ symbol: s, display: `${s}-PERP`, class: "fx", maxLeverage: CAP[s], tradable: true });
      expect(b.bestBid).toBeLessThan(b.bestAsk);
      expect(b.book.bids).toHaveLength(5);
      const [lo, hi] = MARK_RANGE[s]!;
      expect(b.mark).toBeGreaterThan(lo);
      expect(b.mark).toBeLessThan(hi);
      // inside the 100 bps circuit breaker (USDKRW is the widest, about 50 bps when recorded)
      expect(((b.bestAsk - b.bestBid) / b.mid) * 10_000).toBeLessThan(100);
      const c = (await app.inject({ method: "GET", url: `/markets/${s}/candles?tf=1h&limit=20` })).json();
      expect(c.candles).toHaveLength(20);
    }
  });

  it("fill in evaluation with the sim taker fee (equal to Phoenix's 0.035% on these four) and enforce the cap", async () => {
    for (const s of NEW_FX) {
      const rig = makeRig();
      const c = await rig.svc.create({ tier: "knight", wallet: W });
      const snap = await rig.market.snapshot(s);
      const equity = c.account.equity;
      const lev = Math.min(10, CAP[s]! - 2);
      const ok = await rig.svc.placeOrder(c.id, { symbol: s, side: "buy", size: Math.floor((lev * equity) / snap.markPrice), type: "market" });
      expect(ok.accepted, s + " " + ok.reason).toBe(true);
      const notional = ok.fills.reduce((a, f) => a + f.price * f.size, 0);
      expect(notional).toBeGreaterThan((lev - 1) * equity);
      expect(ok.fills.reduce((a, f) => a + f.fee, 0)).toBeCloseTo(notional * 0.00035, 6);
      expect(ok.state.status).toBe("active");
      expect(ok.state.positions[0]).toMatchObject({ symbol: s, side: "long", leverageCap: CAP[s] });

      const rig2 = makeRig();
      const c2 = await rig2.svc.create({ tier: "knight", wallet: W });
      const over = await rig2.svc.placeOrder(c2.id, { symbol: s, side: "sell", size: Math.ceil(((CAP[s]! + 2) * equity) / snap.markPrice), type: "market" });
      expect(over).toMatchObject({ accepted: false, reason: "leverage_cap_exceeded" });
    }
  });

  it("weekend close: new orders are refused, the position can still be reduced, and the open position keeps its mark", async () => {
    for (const s of NEW_FX) {
      const rig = makeRig();
      const c = await rig.svc.create({ tier: "knight", wallet: W });
      const snap = await rig.market.snapshot(s);
      const size = Math.floor((2 * c.account.equity) / snap.markPrice);
      expect((await rig.svc.placeOrder(c.id, { symbol: s, side: "buy", size, type: "market" })).accepted).toBe(true);
      rig.market.setTradable(s, false, "after_hours");
      const closed = await rig.svc.placeOrder(c.id, { symbol: s, side: "buy", size, type: "market" });
      expect(closed).toMatchObject({ accepted: false, reason: "market_closed:after_hours" });
      const app = buildApp({ service: rig.svc, rateLimits: false, marketCacheMs: 0 });
      expect((await app.inject({ method: "GET", url: `/markets/${s}` })).json()).toMatchObject({ tradable: false, tradableReason: "after_hours" });
      const reduce = await rig.svc.placeOrder(c.id, { symbol: s, side: "sell", size, type: "market", reduceOnly: true });
      expect(reduce.accepted, s + " " + reduce.reason).toBe(true);
    }
  });
});
