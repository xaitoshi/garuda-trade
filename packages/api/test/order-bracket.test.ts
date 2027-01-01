import { describe, expect, it } from "vitest";
import { makeRig } from "./helpers.js";

const W = "WalletA1111111111111111111111111111111111111";

/** A bracket dragged onto a resting order is stored on that order and becomes working orders when it fills. */
describe("bracket on a resting order", () => {
  it("stores TP and SL before the fill, then places both when the entry fills", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: W });
    const mark = (await rig.market.snapshot("SOL")).markPrice;
    const entry = +(mark * 0.99).toFixed(2);
    const tp = +(mark * 1.02).toFixed(2);
    const sl = +(mark * 0.97).toFixed(2);
    const placed = await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 100, type: "limit", limitPrice: entry });
    expect(placed.accepted).toBe(true);
    const id = placed.order!.id;
    const set = await rig.svc.setOrderBracket(c.id, id, { takeProfit: tp, stopLoss: sl });
    expect(set.accepted).toBe(true);
    expect(set.order).toMatchObject({ id, limitPrice: entry, remaining: 100, takeProfit: tp, stopLoss: sl });
    expect(set.state.openOrders).toHaveLength(1);

    rig.market.setMove("SOL", -0.02);
    await rig.svc.onMarketUpdate(await rig.market.snapshot("SOL"));
    const st = await rig.svc.getState(c.id, { refresh: false });
    expect(st.positions[0]).toMatchObject({ side: "long", size: 100 });
    expect(st.openOrders.find((o) => o.type === "limit" && o.reduceOnly)).toMatchObject({ side: "sell", limitPrice: tp, size: 100 });
    expect(st.openOrders.find((o) => o.type === "stop" && o.reduceOnly)).toMatchObject({ side: "sell", triggerPrice: sl, size: 100 });
  });

  it("a wrong side writes nothing, and clearing one side leaves the other", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: W });
    const mark = (await rig.market.snapshot("SOL")).markPrice;
    const entry = +(mark * 0.99).toFixed(2);
    const tp = +(mark * 1.02).toFixed(2);
    const sl = +(entry * 0.98).toFixed(2);
    const placed = await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 20, type: "limit", limitPrice: entry });
    const id = placed.order!.id;
    const bad = await rig.svc.setOrderBracket(c.id, id, { takeProfit: +(entry * 0.99).toFixed(2) });
    expect(bad.accepted).toBe(false);
    expect(bad.reason).toBe("take_profit_wrong_side");
    expect(bad.state.openOrders[0]?.takeProfit).toBeUndefined();

    await rig.svc.setOrderBracket(c.id, id, { takeProfit: tp, stopLoss: sl });
    const cleared = await rig.svc.setOrderBracket(c.id, id, { takeProfit: null });
    expect(cleared.accepted).toBe(true);
    expect(cleared.order?.takeProfit).toBeUndefined();
    expect(cleared.order?.stopLoss).toBe(sl);
    expect(cleared.order?.limitPrice).toBe(entry);
  });

  it("rejects a reduce-only order and a missing order", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: W });
    const mark = (await rig.market.snapshot("SOL")).markPrice;
    await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 10, type: "market" });
    const exit = +(mark * 1.01).toFixed(2);
    const tp = await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "sell", size: 10, type: "limit", limitPrice: exit, reduceOnly: true });
    expect(tp.accepted).toBe(true);
    const rejected = await rig.svc.setOrderBracket(c.id, tp.order!.id, { stopLoss: +(mark * 0.98).toFixed(2) });
    expect(rejected.accepted).toBe(false);
    expect(rejected.reason).toBe("bracket_reduce_only");
    await expect(rig.svc.setOrderBracket(c.id, "ord_missing_1", { takeProfit: exit })).rejects.toMatchObject({ status: 404, code: "order_not_found" });
  });

  it("a short stop entry uses the trigger, and the bracket is placed when the stop fills", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: W });
    const mark = (await rig.market.snapshot("SOL")).markPrice;
    const trigger = +(mark * 0.98).toFixed(2);
    const tp = +(trigger * 0.97).toFixed(2);
    const sl = +(trigger * 1.02).toFixed(2);
    const placed = await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "sell", size: 40, type: "stop", triggerPrice: trigger });
    expect(placed.accepted).toBe(true);
    const id = placed.order!.id;
    const wrong = await rig.svc.setOrderBracket(c.id, id, { takeProfit: +(trigger * 1.01).toFixed(2) });
    expect(wrong.reason).toBe("take_profit_wrong_side");
    const set = await rig.svc.setOrderBracket(c.id, id, { takeProfit: tp, stopLoss: sl });
    expect(set.accepted).toBe(true);
    expect(set.state.openOrders).toHaveLength(1);

    rig.market.setMove("SOL", -0.03);
    await rig.svc.onMarketUpdate(await rig.market.snapshot("SOL"));
    const st = await rig.svc.getState(c.id, { refresh: false });
    expect(st.positions[0]).toMatchObject({ side: "short" });
    expect(st.openOrders.find((o) => o.type === "limit" && o.reduceOnly)).toMatchObject({ side: "buy", limitPrice: tp });
    expect(st.openOrders.find((o) => o.type === "stop" && o.reduceOnly)).toMatchObject({ side: "buy", triggerPrice: sl });
  });
});
