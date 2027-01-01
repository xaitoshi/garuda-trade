import { describe, expect, it } from "vitest";
import { makeRig } from "./helpers.js";

const W = "WalletA1111111111111111111111111111111111111";

describe("full-position stop resize", () => {
  it("grows a full long stop when a second long fills without its own stop, and the stop then flats the book", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: W });
    const mark = (await rig.market.snapshot("SOL")).markPrice;
    await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 16.31, type: "market" });
    const sl = +(mark * 0.9).toFixed(2);
    const stop = await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "sell", size: 16.31, type: "stop", triggerPrice: sl, reduceOnly: true });
    expect(stop.accepted).toBe(true);
    await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 16.35, type: "market" });
    const open = (await rig.svc.getState(c.id, { refresh: false })).openOrders.find((o) => o.id === stop.order!.id);
    expect(open).toMatchObject({ remaining: 32.66, size: 32.66 });

    rig.market.setMove("SOL", -0.12);
    const st = await rig.svc.tick(c.id);
    expect(st.positions.filter((p) => p.symbol === "SOL")).toHaveLength(0);
  });

  it("grows a full short stop when a second short fills", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: W });
    const mark = (await rig.market.snapshot("SOL")).markPrice;
    await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "sell", size: 8, type: "market" });
    const stop = await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 8, type: "stop", triggerPrice: +(mark * 1.1).toFixed(2), reduceOnly: true });
    await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "sell", size: 4, type: "market" });
    const open = (await rig.svc.getState(c.id, { refresh: false })).openOrders.find((o) => o.id === stop.order!.id);
    expect(open?.remaining).toBeCloseTo(12, 6);
    expect(open?.size).toBeCloseTo(12, 6);
  });

  it("does not resize a partial stop, staggered stops, or an add that brings its own stop", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: W });
    const mark = (await rig.market.snapshot("SOL")).markPrice;
    await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 10, type: "market" });
    const partial = await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "sell", size: 4, type: "stop", triggerPrice: +(mark * 0.9).toFixed(2), reduceOnly: true });
    await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 5, type: "market" });
    expect((await rig.svc.getState(c.id, { refresh: false })).openOrders.find((o) => o.id === partial.order!.id)?.remaining).toBeCloseTo(4, 6);

    await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "sell", size: 15, type: "market", reduceOnly: true });
    await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 10, type: "market" });
    const a = await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "sell", size: 6, type: "stop", triggerPrice: +(mark * 0.9).toFixed(2), reduceOnly: true });
    const b = await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "sell", size: 4, type: "stop", triggerPrice: +(mark * 0.88).toFixed(2), reduceOnly: true });
    await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 5, type: "market" });
    const stops = (await rig.svc.getState(c.id, { refresh: false })).openOrders;
    expect(stops.find((o) => o.id === a.order!.id)?.remaining).toBeCloseTo(6, 6);
    expect(stops.find((o) => o.id === b.order!.id)?.remaining).toBeCloseTo(4, 6);

    await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "sell", size: 15, type: "market", reduceOnly: true });
    await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 10, type: "market" });
    const full = await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "sell", size: 10, type: "stop", triggerPrice: +(mark * 0.9).toFixed(2), reduceOnly: true });
    await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 5, type: "market", stopLoss: +(mark * 0.85).toFixed(2) });
    const after = (await rig.svc.getState(c.id, { refresh: false })).openOrders;
    expect(after.find((o) => o.id === full.order!.id)?.remaining).toBeCloseTo(10, 6);
    expect(after.filter((o) => o.reduceOnly && o.type === "stop")).toHaveLength(2);
  });
});
