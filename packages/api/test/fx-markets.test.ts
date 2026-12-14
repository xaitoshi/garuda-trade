import { describe, expect, it } from "vitest";
import { FX_MARKETS, WHITELIST, assetClassOf, leverageCap } from "@garuda/risk-engine";
import { buildApp } from "../src/index.js";
import { makeRig } from "./helpers.js";

const W = "WalletA1111111111111111111111111111111111111";
const FX = ["EURUSD", "GBPUSD", "USDJPY"];

describe("Phoenix FX markets in the terminal", () => {
  it("are whitelisted as class fx at 25x", () => {
    for (const s of FX) {
      expect(WHITELIST).toContain(s);
      expect(assetClassOf(s)).toBe("fx");
      expect(leverageCap(s)).toBe(25);
    }
    expect([...FX_MARKETS].sort()).toEqual([...FX].sort());
  });

  it("are listed by /rules for the picker, with their class", async () => {
    const rig = makeRig();
    const app = buildApp({ service: rig.svc, rateLimits: false });
    const rules = (await app.inject({ method: "GET", url: "/rules" })).json();
    for (const s of FX) expect(rules.markets).toContainEqual({ symbol: s, class: "fx", maxLeverage: 25 });
  });

  it("serve a book, mark and candles from the offline recordings when Phoenix is unreachable", async () => {
    const rig = makeRig();
    const app = buildApp({ service: rig.svc, rateLimits: false });
    for (const s of FX) {
      const b = (await app.inject({ method: "GET", url: `/markets/${s}-PERP?depth=5` })).json();
      expect(b).toMatchObject({ symbol: s, display: `${s}-PERP`, class: "fx", maxLeverage: 25, tradable: true });
      expect(b.bestBid).toBeLessThan(b.bestAsk);
      expect(b.book.bids).toHaveLength(5);
      // FX spreads are tight: a few tenths of a basis point to about a basis point
      expect(((b.bestAsk - b.bestBid) / b.mid) * 10_000).toBeLessThan(5);
      const c = (await app.inject({ method: "GET", url: `/markets/${s}/candles?tf=1h&limit=20` })).json();
      expect(c.candles).toHaveLength(20);
    }
    const eur = (await app.inject({ method: "GET", url: "/markets/EURUSD" })).json();
    const jpy = (await app.inject({ method: "GET", url: "/markets/USDJPY" })).json();
    expect(eur.mark).toBeGreaterThan(0.5);
    expect(eur.mark).toBeLessThan(2);
    expect(jpy.mark).toBeGreaterThan(50);
  });

  it("fill in evaluation like any market: the recorded book, the taker fee, the 25x cap", async () => {
    for (const s of FX) {
      const rig = makeRig();
      const c = await rig.svc.create({ tier: "knight", wallet: W });
      const snap = await rig.market.snapshot(s);
      const equity = c.account.equity;
      const ok = await rig.svc.placeOrder(c.id, { symbol: s, side: "buy", size: Math.floor((20 * equity) / snap.markPrice), type: "market" });
      expect(ok.accepted, s + " " + ok.reason).toBe(true);
      expect(ok.fills.length).toBeGreaterThan(0);
      const notional = ok.fills.reduce((a, f) => a + f.price * f.size, 0);
      expect(ok.fills.reduce((a, f) => a + f.fee, 0)).toBeCloseTo(notional * 0.00035, 6);
      expect(ok.state.positions[0]).toMatchObject({ symbol: s, side: "long", leverageCap: 25 });

      const rig2 = makeRig();
      const c2 = await rig2.svc.create({ tier: "knight", wallet: W });
      const over = await rig2.svc.placeOrder(c2.id, { symbol: s, side: "buy", size: Math.ceil((27 * equity) / snap.markPrice), type: "market" });
      expect(over).toMatchObject({ accepted: false, reason: "leverage_cap_exceeded" });
    }
  });

  it("reject new orders while the market is closed, and still let a position be reduced", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: W });
    const snap = await rig.market.snapshot("EURUSD");
    const size = Math.floor((5 * c.account.equity) / snap.markPrice);
    expect((await rig.svc.placeOrder(c.id, { symbol: "EURUSD", side: "buy", size, type: "market" })).accepted).toBe(true);
    rig.market.setTradable("EURUSD", false, "after_hours");
    const closed = await rig.svc.placeOrder(c.id, { symbol: "EURUSD", side: "buy", size, type: "market" });
    expect(closed).toMatchObject({ accepted: false, reason: "market_closed:after_hours" });
    const app = buildApp({ service: rig.svc, rateLimits: false, marketCacheMs: 0 });
    expect((await app.inject({ method: "GET", url: "/markets/EURUSD" })).json()).toMatchObject({ tradable: false, tradableReason: "after_hours" });
    const reduce = await rig.svc.placeOrder(c.id, { symbol: "EURUSD", side: "sell", size, type: "market", reduceOnly: true });
    expect(reduce.accepted).toBe(true);
  });
});
