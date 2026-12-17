import { describe, expect, it, afterEach } from "vitest";
import type { L2Book } from "@garuda/sim-engine";
import { resetBookGuardWarnings } from "@garuda/sim-engine";
import type { MarketDataProvider, MarketSnapshot } from "@garuda/market-data";
import { ChallengeService } from "../src/index.js";

const W = "WalletA1111111111111111111111111111111111111";

function goldBook(mid: number, ts: number): L2Book {
  const bid = Math.round((mid - 0.1) * 10) / 10;
  const ask = Math.round((mid + 0.1) * 10) / 10;
  return {
    symbol: "GOLD",
    ts,
    bids: [[bid, 10], [+(bid - 0.1).toFixed(1), 10]],
    asks: [[ask, 10], [+(ask + 0.1).toFixed(1), 10]],
  };
}

class GoldFeed implements MarketDataProvider {
  name = "scripted";
  mode: "entry" | "stale" | "live" | "divergent" = "entry";
  now = Date.now();
  async snapshot(symbol: string): Promise<MarketSnapshot> {
    const mark = this.mode === "live" ? 3672 : this.mode === "entry" ? 3659.8 : 3652.2;
    const mid = this.mode === "stale" || this.mode === "divergent" ? 3704.52 : mark;
    return {
      symbol,
      book: { ...goldBook(mid, this.now), symbol },
      markPrice: mark,
      fundingRateHourly: 0,
      tradable: true,
      fetchedAt: this.now,
      source: "synthetic",
    };
  }
  listMarkets = async () => [];
  ping = async () => true;
  close = async () => {};
  invalidate(): void {}
}

function rig() {
  const feed = new GoldFeed();
  const svc = new ChallengeService({ market: feed, now: () => feed.now, enforceGating: false });
  return { feed, svc };
}

describe("stale gold book does not fire a stop", () => {
  const warns: string[] = [];
  const orig = console.warn;
  afterEach(() => {
    console.warn = orig;
    resetBookGuardWarnings();
  });

  it("reproduces the Pip stop: mark 3652, book 3704, stop 3671 does not fill; a real move does", async () => {
    console.warn = (...args: unknown[]) => {
      warns.push(args.map(String).join(" "));
    };
    const { feed, svc } = rig();
    const c = await svc.create({ tier: "knight", wallet: W, knight: "Pip" });
    const opened = await svc.placeOrder(c.id, { symbol: "GOLD", side: "sell", size: 4.6069, type: "market", stopLoss: 3671 });
    expect(opened.accepted).toBe(true);
    expect(opened.state.positions[0]?.side).toBe("short");
    expect(opened.state.positions[0]?.size).toBeCloseTo(4.6069, 6);
    const stop = opened.state.openOrders.find((o) => o.type === "stop");
    expect(stop).toMatchObject({ side: "buy", triggerPrice: 3671, reduceOnly: true });

    feed.mode = "stale";
    feed.now += 5_000;
    const stuck = await svc.onMarketUpdate(await feed.snapshot("GOLD"));
    expect(stuck.flatMap((r) => r.fills)).toHaveLength(0);
    const held = await svc.getState(c.id, { refresh: false });
    expect(held.positions[0]?.side).toBe("short");
    expect(held.positions[0]?.size).toBeCloseTo(4.6069, 6);
    expect(held.openOrders.some((o) => o.type === "stop" && o.triggerPrice === 3671)).toBe(true);
    expect(held.recentFills.some((f) => f.price > 3680)).toBe(false);
    expect(warns.some((w) => w.includes("market=GOLD") && w.includes("3704") && w.includes("3652.2") && w.includes("bookAgeMs="))).toBe(true);

    feed.mode = "live";
    feed.now += 5_000;
    await svc.onMarketUpdate(await feed.snapshot("GOLD"));
    const closed = await svc.getState(c.id, { refresh: false });
    expect(closed.positions).toHaveLength(0);
    const stopFills = closed.recentFills.filter((f) => f.orderId === stop!.id);
    const qty = stopFills.reduce((s, f) => s + f.size, 0);
    const avg = stopFills.reduce((s, f) => s + f.price * f.size, 0) / qty;
    expect(qty).toBeCloseTo(4.6069, 6);
    expect(Math.abs(avg - 3671)).toBeLessThanOrEqual(1.5);
  });

  it("rejects a market order when the book mid diverges from the mark", async () => {
    const { feed, svc } = rig();
    feed.mode = "divergent";
    const c = await svc.create({ tier: "knight", wallet: W, knight: "Pip" });
    const res = await svc.placeOrder(c.id, { symbol: "GOLD", side: "buy", size: 1, type: "market" });
    expect(res.accepted).toBe(false);
    expect(res.reason).toBe("book_mark_divergence");
    expect(res.fills).toHaveLength(0);
    expect((await svc.getState(c.id, { refresh: false })).positions).toHaveLength(0);
  });
});
