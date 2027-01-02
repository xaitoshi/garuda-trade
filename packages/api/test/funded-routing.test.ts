import { describe, expect, it } from "vitest";
import type { FundedLiveOrder, FundedLivePort } from "../src/funded-live-port.js";
import { limitCrosses, nextTrigger, stopTriggered } from "../src/funded-exec.js";
import type { Order } from "@garuda/sim-engine";
import { makeRig, DAY } from "./helpers.js";

const DAY_MS = DAY;

function port(over: Partial<FundedLivePort> = {}): { port: FundedLivePort; submits: FundedLiveOrder[]; audits: FundedLiveOrder[]; halts: string[] } {
  const submits: FundedLiveOrder[] = [];
  const audits: FundedLiveOrder[] = [];
  const halts: string[] = [];
  const live: FundedLivePort = {
    mode: "live",
    healthLabel: () => "live",
    halted: () => false,
    async submit(o) {
      submits.push(o);
      return { ok: true, price: o.reduceOnly ? 80 : o.refPrice, size: o.size, signature: "sig", subaccountIndex: 3, liquidity: "taker" };
    },
    async recordDryRun(o) {
      audits.push(o);
    },
    async notePnl() {},
    async publicFills() {
      return [];
    },
    async status() {
      return { mode: "live", halted: false, markets: ["SOL"], dailyPnlUsd: 0, exposureUsd: 0 };
    },
    async halt() {},
    async resume() {},
    async haltAccount(id) {
      halts.push(id);
    },
    async assign() {
      return { subaccountIndex: 3, status: "awaiting_funding" };
    },
    ...over,
  };
  return { port: live, submits, audits, halts };
}

function order(over: Partial<Order> = {}): Order {
  return {
    id: "ord_1",
    symbol: "SOL",
    side: "sell",
    type: "stop",
    size: 2,
    remaining: 2,
    reduceOnly: true,
    postOnly: false,
    status: "open",
    createdAt: 0,
    updatedAt: 0,
    triggerPrice: 90,
    ...over,
  };
}

describe("trigger planning", () => {
  const book = { symbol: "SOL", ts: 1, bids: [[100, 5]] as [number, number][], asks: [[101, 5]] as [number, number][] };

  it("fires a sell stop at or below the trigger and a buy limit when the ask crosses", () => {
    expect(stopTriggered(order({ triggerPrice: 100 }), 100)).toBe(true);
    expect(stopTriggered(order({ triggerPrice: 90 }), 100)).toBe(false);
    expect(limitCrosses(order({ type: "limit", limitPrice: 100, triggerPrice: undefined, side: "buy" }), book)).toBe(false);
    expect(limitCrosses(order({ type: "limit", limitPrice: 101, triggerPrice: undefined, side: "buy" }), book)).toBe(true);
    const plan = nextTrigger([order({ triggerPrice: 100.5 })], book, 2);
    expect(plan?.size).toBe(2);
    expect(plan?.priceLimit).toBeUndefined();
    const lim = nextTrigger([order({ type: "limit", side: "buy", limitPrice: 101, triggerPrice: undefined, reduceOnly: false })], book, 0);
    expect(lim?.priceLimit).toBe(101);
    expect(lim?.size).toBe(2);
  });
});

describe("funded fills go through Phoenix from every path", () => {
  it("leaves evaluations and the demo on the simulator", async () => {
    const p = port();
    const rig = makeRig({ fundedLive: () => p.port });
    const evaln = await rig.svc.create({ tier: "knight", wallet: "w-eval" });
    const demo = await rig.svc.create({ tier: "demo", wallet: "w-demo" });
    const mark = (await rig.market.snapshot("SOL")).markPrice;
    expect((await rig.svc.placeOrder(evaln.id, { symbol: "SOL", side: "buy", size: 1, type: "market" })).accepted).toBe(true);
    expect((await rig.svc.placeOrder(demo.id, { symbol: "SOL", side: "buy", size: 1, type: "market" })).accepted).toBe(true);
    await rig.svc.placeOrder(evaln.id, { symbol: "SOL", side: "buy", size: 1, type: "limit", limitPrice: +(mark * 0.99).toFixed(2) });
    rig.market.setMove("SOL", -0.02);
    await rig.svc.onMarketUpdate(await rig.market.snapshot("SOL"));
    expect(p.submits).toHaveLength(0);
    expect(p.audits).toHaveLength(0);
  });

  it("rests a live stop and fills it at the Phoenix price when the mark crosses", async () => {
    const p = port();
    const rig = makeRig({ fundedLive: () => p.port });
    const funded = await rig.svc.create({ tier: "knight", stage: "funded", wallet: "w" });
    const mark = (await rig.market.snapshot("SOL")).markPrice;
    const entry = await rig.svc.placeOrder(funded.id, { symbol: "SOL", side: "buy", size: 2, type: "market" });
    expect(entry.fills[0]?.price).toBeCloseTo(mark, 6);
    const stop = await rig.svc.placeOrder(funded.id, { symbol: "SOL", side: "sell", size: 2, type: "stop", triggerPrice: +(mark * 0.98).toFixed(2), reduceOnly: true });
    expect(stop.accepted).toBe(true);
    expect(stop.order?.status).toBe("open");
    expect(p.submits).toHaveLength(1);
    rig.market.setMove("SOL", -0.03);
    await rig.svc.onMarketUpdate(await rig.market.snapshot("SOL"));
    expect(p.submits).toHaveLength(2);
    expect(p.submits[1]).toMatchObject({ type: "market", side: "sell", reduceOnly: true, source: "trigger", size: 2 });
    const st = await rig.svc.getState(funded.id, { refresh: false });
    expect(st.positions).toHaveLength(0);
    expect(st.recentFills.at(-1)?.price).toBe(80);
  });

  it("cancels a failed entry trigger and halts a failed reduce-only trigger without simulating", async () => {
    const submits: FundedLiveOrder[] = [];
    const halts: string[] = [];
    let failReduce = true;
    const p = port({
      async submit(o) {
        submits.push(o);
        if (!o.reduceOnly) return { ok: false, reason: "venue_failed" };
        if (failReduce) return { ok: false, reason: "venue_failed" };
        return { ok: true, price: 80, size: o.size, signature: "sig", subaccountIndex: 3, liquidity: "taker" };
      },
      async haltAccount(id) {
        halts.push(id);
      },
    });
    const rig = makeRig({ fundedLive: () => p.port });
    const funded = await rig.svc.create({ tier: "knight", stage: "funded", wallet: "w" });
    const mark = (await rig.market.snapshot("SOL")).markPrice;
    const stop = await rig.svc.placeOrder(funded.id, { symbol: "SOL", side: "buy", size: 1, type: "stop", triggerPrice: +(mark * 1.01).toFixed(2) });
    expect(stop.accepted).toBe(true);
    rig.market.setMove("SOL", 0.02);
    await rig.svc.onMarketUpdate(await rig.market.snapshot("SOL"));
    const afterFail = await rig.svc.getState(funded.id, { refresh: false });
    expect(afterFail.positions).toHaveLength(0);
    expect(afterFail.openOrders).toHaveLength(0);
    expect(halts).toEqual([]);
    expect(submits[0]?.source).toBe("trigger");

    const held = port({
      async submit(o) {
        submits.push(o);
        if (o.reduceOnly && failReduce) return { ok: false, reason: "venue_failed" };
        return { ok: true, price: o.reduceOnly ? 80 : o.refPrice, size: o.size, signature: "sig", subaccountIndex: 3, liquidity: "taker" };
      },
      async haltAccount(id) {
        halts.push(id);
      },
    });
    const rig2 = makeRig({ fundedLive: () => held.port });
    const f2 = await rig2.svc.create({ tier: "knight", stage: "funded", wallet: "w2" });
    const mark2 = (await rig2.market.snapshot("SOL")).markPrice;
    await rig2.svc.placeOrder(f2.id, { symbol: "SOL", side: "buy", size: 2, type: "market" });
    await rig2.svc.placeOrder(f2.id, { symbol: "SOL", side: "sell", size: 2, type: "stop", triggerPrice: +(mark2 * 0.98).toFixed(2), reduceOnly: true });
    rig2.market.setMove("SOL", -0.03);
    await rig2.svc.onMarketUpdate(await rig2.market.snapshot("SOL"));
    const open = await rig2.svc.getState(f2.id, { refresh: false });
    expect(open.positions).toHaveLength(1);
    expect(open.positions[0]?.size).toBe(2);
    expect(halts).toEqual([f2.id]);
    const key = submits.at(-1)?.clientOrderId;
    failReduce = false;
    await rig2.svc.onMarketUpdate(await rig2.market.snapshot("SOL"));
    expect(submits.at(-1)?.clientOrderId).toBe(key);
    expect((await rig2.svc.getState(f2.id, { refresh: false })).positions).toHaveLength(0);
  });

  it("sends a triggered take-profit as a price-capped market and keeps a partial stop fill", async () => {
    const submits: FundedLiveOrder[] = [];
    const p = port({
      async submit(o) {
        submits.push(o);
        const size = o.reduceOnly && o.source === "trigger" && o.priceLimit === undefined ? o.size / 2 : o.size;
        return { ok: true, price: o.reduceOnly ? 80 : o.refPrice, size, signature: "sig", subaccountIndex: 3, liquidity: "taker" };
      },
    });
    const rig = makeRig({ fundedLive: () => p.port });
    const funded = await rig.svc.create({ tier: "knight", stage: "funded", wallet: "w" });
    const mark = (await rig.market.snapshot("SOL")).markPrice;
    const tp = +(mark * 1.02).toFixed(2);
    const placed = await rig.svc.placeOrder(funded.id, { symbol: "SOL", side: "buy", size: 4, type: "market", takeProfit: tp, stopLoss: +(mark * 0.97).toFixed(2) });
    expect(placed.accepted).toBe(true);
    expect(placed.state.openOrders.map((o) => o.type).sort()).toEqual(["limit", "stop"]);
    expect(submits).toHaveLength(1);
    rig.market.setMove("SOL", 0.03);
    await rig.svc.onMarketUpdate(await rig.market.snapshot("SOL"));
    const exit = submits.find((o) => o.reduceOnly && o.priceLimit !== undefined);
    expect(exit).toMatchObject({ type: "market", side: "sell", source: "trigger", priceLimit: tp });
    expect((await rig.svc.getState(funded.id, { refresh: false })).positions).toHaveLength(0);

    const rig3 = makeRig({ fundedLive: () => p.port });
    const f3 = await rig3.svc.create({ tier: "knight", stage: "funded", wallet: "w3" });
    const mark3 = (await rig3.market.snapshot("SOL")).markPrice;
    await rig3.svc.placeOrder(f3.id, { symbol: "SOL", side: "buy", size: 4, type: "market" });
    await rig3.svc.placeOrder(f3.id, { symbol: "SOL", side: "sell", size: 4, type: "stop", triggerPrice: +(mark3 * 0.98).toFixed(2), reduceOnly: true });
    rig3.market.setMove("SOL", -0.03);
    await rig3.svc.onMarketUpdate(await rig3.market.snapshot("SOL"));
    const st = await rig3.svc.getState(f3.id, { refresh: false });
    expect(st.positions[0]?.size).toBeCloseTo(2);
    expect(st.openOrders).toHaveLength(0);
    expect(st.recentFills.at(-1)?.price).toBe(80);
  });

  it("closes a breach on Phoenix, escalates a partial, and halts when the venue will not", async () => {
    const submits: FundedLiveOrder[] = [];
    const halts: string[] = [];
    const ok = port({
      async submit(o) {
        submits.push(o);
        if (o.source === "breach" && o.clientOrderId.endsWith("_a")) {
          return { ok: true, price: 50, size: o.size / 2, signature: "half", subaccountIndex: 3, liquidity: "taker" };
        }
        return { ok: true, price: o.reduceOnly ? 50 : o.refPrice, size: o.size, signature: "sig", subaccountIndex: 3, liquidity: "taker" };
      },
      async haltAccount(id) {
        halts.push(id);
      },
    });
    const rig = makeRig({ fundedLive: () => ok.port });
    const funded = await rig.svc.create({ tier: "squire", stage: "funded", wallet: "w" });
    await rig.svc.placeOrder(funded.id, { symbol: "SOL", side: "buy", size: 20, type: "market" });
    // 20 SOL through a 25% drop is past the 6% static floor on a 5,000 account. A 10% drop only daily-locks.
    rig.market.setMove("SOL", -0.25);
    const st = await rig.svc.tick(funded.id);
    expect(st.status).toBe("wounded");
    expect(st.positions).toHaveLength(0);
    const closes = submits.filter((o) => o.source === "breach");
    expect(closes.map((o) => o.clientOrderId.slice(-2))).toEqual(["_a", "sc"]);
    expect(closes.every((o) => o.reduceOnly && o.type === "market")).toBe(true);
    expect(st.recentFills.filter((f) => f.forced).every((f) => f.price === 50)).toBe(true);
    expect(halts).toEqual([]);

    const down = port({
      async submit(o) {
        if (o.reduceOnly) return { ok: false, reason: "venue_failed" };
        return { ok: true, price: o.refPrice, size: o.size, signature: "sig", subaccountIndex: 3, liquidity: "taker" };
      },
      async haltAccount(id) {
        halts.push(id);
      },
    });
    const rig2 = makeRig({ fundedLive: () => down.port });
    const f2 = await rig2.svc.create({ tier: "squire", stage: "funded", wallet: "w2" });
    await rig2.svc.placeOrder(f2.id, { symbol: "SOL", side: "buy", size: 20, type: "market" });
    rig2.market.setMove("SOL", -0.25);
    const wounded = await rig2.svc.tick(f2.id);
    expect(wounded.status).toBe("wounded");
    expect(wounded.positions).toHaveLength(1);
    expect(halts).toContain(f2.id);
    expect(wounded.recentFills.some((f) => f.forced)).toBe(false);
  });

  it("flattens an archive on Phoenix", async () => {
    const submits: FundedLiveOrder[] = [];
    const p = port({
      async submit(o) {
        submits.push(o);
        return { ok: true, price: o.reduceOnly ? 70 : o.refPrice, size: o.size, signature: "sig", subaccountIndex: 3, liquidity: "taker" };
      },
    });
    const rig = makeRig({ fundedLive: () => p.port });
    const funded = await rig.svc.create({ tier: "knight", stage: "funded", wallet: "w" });
    await rig.svc.placeOrder(funded.id, { symbol: "SOL", side: "buy", size: 2, type: "market" });
    rig.clock.t += 91 * DAY_MS;
    await rig.svc.sweepLifecycle();
    rig.clock.t += 365 * DAY_MS;
    const changes = await rig.svc.sweepLifecycle();
    expect(changes.some((c) => c.to === "archived")).toBe(true);
    expect(submits.some((o) => o.source === "archive" && o.reduceOnly)).toBe(true);
    const st = await rig.svc.getState(funded.id, { refresh: false });
    expect(st.positions).toHaveLength(0);
    expect(st.recentFills.some((f) => f.forced && f.price === 70)).toBe(true);
  });

  it("writes a dry-run audit for a resting trigger and a breach, then still simulates", async () => {
    const audits: FundedLiveOrder[] = [];
    const p = port({
      mode: "dry_run",
      healthLabel: () => "dry_run",
      async submit() {
        throw new Error("dry run must not submit");
      },
      async recordDryRun(o) {
        audits.push(o);
      },
      async status() {
        return { mode: "dry_run", halted: false, markets: ["SOL"], dailyPnlUsd: 0, exposureUsd: 0 };
      },
    });
    const rig = makeRig({ fundedLive: () => p.port });
    const funded = await rig.svc.create({ tier: "knight", stage: "funded", wallet: "w" });
    const mark = (await rig.market.snapshot("SOL")).markPrice;
    const limit = +(mark * 0.99).toFixed(2);
    const placed = await rig.svc.placeOrder(funded.id, { symbol: "SOL", side: "buy", size: 1, type: "limit", limitPrice: limit });
    expect(placed.order?.status).toBe("open");
    expect(audits.some((o) => o.source === "place")).toBe(false);
    const before = audits.length;
    rig.market.setMove("SOL", -0.02);
    await rig.svc.onMarketUpdate(await rig.market.snapshot("SOL"));
    expect(audits.slice(before).some((o) => o.source === "trigger" && o.type === "market" && o.clientOrderId.startsWith("trig_"))).toBe(true);
    expect((await rig.svc.getState(funded.id, { refresh: false })).positions.length).toBeGreaterThan(0);

    rig.market.setMove("SOL", 0);
    const f2 = await rig.svc.create({ tier: "squire", stage: "funded", wallet: "w2" });
    await rig.svc.placeOrder(f2.id, { symbol: "SOL", side: "buy", size: 20, type: "market" });
    rig.market.setMove("SOL", -0.25);
    const wounded = await rig.svc.tick(f2.id);
    expect(wounded.status).toBe("wounded");
    expect(wounded.positions).toHaveLength(0);
    expect(audits.some((o) => o.source === "breach" && o.reduceOnly)).toBe(true);
  });

  it("books a full, partial, and zero Phoenix fill at the venue price", async () => {
    const submits: FundedLiveOrder[] = [];
    const p = port({
      async submit(o) {
        submits.push(o);
        if (o.size === 3) return { ok: true, price: 97.5, size: 3, signature: "full", subaccountIndex: 3, liquidity: "taker" };
        if (o.size === 4) return { ok: true, price: 96.25, size: 1.5, signature: "part", subaccountIndex: 3, liquidity: "taker" };
        return { ok: true, price: 0, size: 0, signature: "zero", subaccountIndex: 3, liquidity: "taker" };
      },
    });
    const rig = makeRig({ fundedLive: () => p.port });
    const fullAcct = await rig.svc.create({ tier: "knight", stage: "funded", wallet: "full" });
    const full = await rig.svc.placeOrder(fullAcct.id, { symbol: "SOL", side: "buy", size: 3, type: "market" });
    expect(full.accepted).toBe(true);
    expect(full.fills[0]).toMatchObject({ size: 3, price: 97.5 });
    expect((await rig.svc.getState(fullAcct.id, { refresh: false })).positions[0]?.size).toBeCloseTo(3);

    const partAcct = await rig.svc.create({ tier: "knight", stage: "funded", wallet: "part" });
    const part = await rig.svc.placeOrder(partAcct.id, { symbol: "SOL", side: "buy", size: 4, type: "market" });
    expect(part.accepted).toBe(true);
    expect(part.fills[0]).toMatchObject({ size: 1.5, price: 96.25 });
    expect((await rig.svc.getState(partAcct.id, { refresh: false })).positions[0]?.size).toBeCloseTo(1.5);

    const zeroAcct = await rig.svc.create({ tier: "knight", stage: "funded", wallet: "zero" });
    const zero = await rig.svc.placeOrder(zeroAcct.id, { symbol: "SOL", side: "buy", size: 2, type: "market" });
    expect(zero.accepted).toBe(false);
    expect(zero.reason).toBe("venue_no_fill");
    expect((await rig.svc.getState(zeroAcct.id, { refresh: false })).positions).toHaveLength(0);
    expect(submits).toHaveLength(3);
  });

  it("rests a live limit until the book crosses, then fills the Phoenix size", async () => {
    const submits: FundedLiveOrder[] = [];
    const p = port({
      async submit(o) {
        submits.push(o);
        return { ok: true, price: o.reduceOnly ? 80 : 94.5, size: o.size, signature: "sig", subaccountIndex: 3, liquidity: "taker" };
      },
    });
    const rig = makeRig({ fundedLive: () => p.port });
    const funded = await rig.svc.create({ tier: "knight", stage: "funded", wallet: "lim" });
    const mark = (await rig.market.snapshot("SOL")).markPrice;
    const limit = +(mark * 0.99).toFixed(2);
    const placed = await rig.svc.placeOrder(funded.id, { symbol: "SOL", side: "buy", size: 2, type: "limit", limitPrice: limit });
    expect(placed.accepted).toBe(true);
    expect(placed.order?.status).toBe("open");
    expect(placed.fills).toEqual([]);
    expect(submits).toHaveLength(0);
    expect((await rig.svc.getState(funded.id, { refresh: false })).positions).toHaveLength(0);

    rig.market.setMove("SOL", -0.02);
    await rig.svc.onMarketUpdate(await rig.market.snapshot("SOL"));
    expect(submits).toHaveLength(1);
    expect(submits[0]).toMatchObject({ type: "market", side: "buy", source: "trigger", priceLimit: limit, size: 2 });
    const st = await rig.svc.getState(funded.id, { refresh: false });
    expect(st.positions[0]?.size).toBeCloseTo(2);
    expect(st.recentFills.at(-1)?.price).toBe(94.5);
  });

  it("cancels a resting live limit without sending to Phoenix", async () => {
    const p = port();
    const rig = makeRig({ fundedLive: () => p.port });
    const funded = await rig.svc.create({ tier: "knight", stage: "funded", wallet: "cx" });
    const mark = (await rig.market.snapshot("SOL")).markPrice;
    const placed = await rig.svc.placeOrder(funded.id, { symbol: "SOL", side: "buy", size: 1, type: "limit", limitPrice: +(mark * 0.99).toFixed(2) });
    expect(placed.order?.status).toBe("open");
    const cancelled = await rig.svc.cancelOrder(funded.id, placed.order!.id);
    expect(cancelled.status).toBe("cancelled");
    rig.market.setMove("SOL", -0.02);
    await rig.svc.onMarketUpdate(await rig.market.snapshot("SOL"));
    expect(p.submits).toHaveLength(0);
    expect((await rig.svc.getState(funded.id, { refresh: false })).positions).toHaveLength(0);
  });

  it("does not audit a dry-run stop or resting limit until live mode would send", async () => {
    const audits: FundedLiveOrder[] = [];
    const p = port({
      mode: "dry_run",
      healthLabel: () => "dry_run",
      async submit() {
        throw new Error("dry run must not submit");
      },
      async recordDryRun(o) {
        audits.push(o);
      },
      async status() {
        return { mode: "dry_run", halted: false, markets: ["SOL"], dailyPnlUsd: 0, exposureUsd: 0 };
      },
    });
    const rig = makeRig({ fundedLive: () => p.port });
    const funded = await rig.svc.create({ tier: "knight", stage: "funded", wallet: "dry" });
    const mark = (await rig.market.snapshot("SOL")).markPrice;
    await rig.svc.placeOrder(funded.id, { symbol: "SOL", side: "buy", size: 2, type: "market" });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ type: "market", source: "place" });

    const stop = await rig.svc.placeOrder(funded.id, { symbol: "SOL", side: "sell", size: 2, type: "stop", triggerPrice: +(mark * 0.98).toFixed(2), reduceOnly: true });
    expect(stop.order?.status).toBe("open");
    const limit = await rig.svc.placeOrder(funded.id, { symbol: "SOL", side: "sell", size: 2, type: "limit", limitPrice: +(mark * 1.05).toFixed(2), reduceOnly: true });
    expect(limit.order?.status).toBe("open");
    expect(audits).toHaveLength(1);

    rig.market.setMove("SOL", -0.03);
    await rig.svc.onMarketUpdate(await rig.market.snapshot("SOL"));
    const triggers = audits.filter((o) => o.source === "trigger");
    expect(triggers.length).toBeGreaterThan(0);
    expect(triggers.every((o) => o.type === "market" && o.reduceOnly)).toBe(true);
    expect(audits.some((o) => o.type === "limit")).toBe(false);
  });

  it("gives every close its own key, waits between refused ones, and finishes a breach left open", async () => {
    const submits: FundedLiveOrder[] = [];
    let down = true;
    const p = port({
      async submit(o) {
        submits.push(o);
        if (o.reduceOnly && down) return { ok: false, reason: "venue_failed" };
        return { ok: true, price: o.reduceOnly ? 50 : o.refPrice, size: o.size, signature: "sig", subaccountIndex: 0, liquidity: "taker" };
      },
    });
    const rig = makeRig({ fundedLive: () => p.port });
    const ch = await rig.svc.create({ tier: "squire", stage: "funded", wallet: "left" });
    await rig.svc.placeOrder(ch.id, { symbol: "SOL", side: "buy", size: 20, type: "market" });
    rig.market.setMove("SOL", -0.25);
    expect((await rig.svc.tick(ch.id)).status).toBe("wounded");
    const closes = () => submits.filter((o) => o.reduceOnly);
    expect(closes()).toHaveLength(2);
    expect(await rig.svc.closeLeftovers()).toEqual([ch.id]);
    expect(closes()).toHaveLength(2);
    down = false;
    rig.clock.t += 60_000;
    await rig.svc.closeLeftovers();
    expect(closes()).toHaveLength(3);
    expect(new Set(closes().map((o) => o.clientOrderId)).size).toBe(3);
    expect((await rig.svc.getState(ch.id, { refresh: false })).positions).toHaveLength(0);
    expect(await rig.svc.closeLeftovers()).toEqual([]);
  });

  it("never reuses a market order key after an order that did not fill", async () => {
    const keys: string[] = [];
    const p = port({
      async submit(o) {
        keys.push(o.clientOrderId);
        return { ok: true, price: 0, size: 0, signature: "s", subaccountIndex: 0, liquidity: "taker" };
      },
    });
    const rig = makeRig({ fundedLive: () => p.port });
    const ch = await rig.svc.create({ tier: "knight", stage: "funded", wallet: "keys" });
    await rig.svc.placeOrder(ch.id, { symbol: "SOL", side: "buy", size: 1, type: "market" });
    rig.clock.t += 1;
    await rig.svc.placeOrder(ch.id, { symbol: "ETH", side: "buy", size: 1, type: "market" });
    expect(new Set(keys).size).toBe(2);
  });
});
