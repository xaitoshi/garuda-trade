import { describe, expect, it } from "vitest";
import { buildApp, ChallengeService } from "../src/index.js";
import { ReplayProvider, loadRecordedMarkets } from "@garuda/market-data";
import { makeRig } from "./helpers.js";

const W = "WalletA1111111111111111111111111111111111111";

describe("reverse position", () => {
  it("flips a long to a short of the same size and cancels the old reduce-only stop", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: W });
    const mark = (await rig.market.snapshot("SOL")).markPrice;
    const opened = await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 8, type: "market" });
    expect(opened.accepted).toBe(true);
    const sl = +(mark * 0.9).toFixed(2);
    const stop = await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "sell", size: 8, type: "stop", triggerPrice: sl, reduceOnly: true });
    expect(stop.accepted).toBe(true);

    const rev = await rig.svc.reversePosition(c.id, "SOL", { side: "long" });
    expect(rev.accepted).toBe(true);
    expect(rev).toMatchObject({ closed: true, reversed: true, fromSide: "long", toSide: "short", size: 8 });
    expect(rev.state.positions).toHaveLength(1);
    expect(rev.state.positions[0]).toMatchObject({ symbol: "SOL", side: "short" });
    expect(rev.state.positions[0]!.size).toBeCloseTo(8, 6);
    expect(rev.state.openOrders.filter((o) => o.reduceOnly)).toHaveLength(0);
  });

  it("flips a short to a long and leaves a non-reduce-only entry resting", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: W });
    const mark = (await rig.market.snapshot("SOL")).markPrice;
    await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "sell", size: 5, type: "market" });
    const rest = await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "sell", size: 1, type: "limit", limitPrice: +(mark * 1.2).toFixed(2) });
    expect(rest.accepted).toBe(true);
    const tp = await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 5, type: "limit", limitPrice: +(mark * 0.9).toFixed(2), reduceOnly: true });
    expect(tp.accepted).toBe(true);

    const rev = await rig.svc.reversePosition(c.id, "sol", { side: "short" });
    expect(rev.accepted).toBe(true);
    expect(rev.state.positions[0]).toMatchObject({ side: "long" });
    expect(rev.state.positions[0]!.size).toBeCloseTo(5, 6);
    expect(rev.state.openOrders.some((o) => o.id === rest.order!.id)).toBe(true);
    expect(rev.state.openOrders.some((o) => o.id === tp.order!.id)).toBe(false);
  });

  it("rejects a flat market and a stale side without opening anything", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: W });
    const flat = await rig.svc.reversePosition(c.id, "SOL", { side: "long" });
    expect(flat).toMatchObject({ accepted: false, reason: "no_position", closed: false, reversed: false });

    await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 4, type: "market" });
    const stale = await rig.svc.reversePosition(c.id, "SOL", { side: "short" });
    expect(stale).toMatchObject({ accepted: false, reason: "position_changed", reversed: false });
    const st = await rig.svc.getState(c.id, { refresh: false });
    expect(st.positions[0]).toMatchObject({ side: "long" });
  });

  it("does not open the opposite side when the close breaches the account", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: W });
    const opened = await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 1000, type: "market", stopLoss: 40 });
    expect(opened.accepted).toBe(true);
    // Still inside the daily buffer on the mark, but the close fill crosses it.
    rig.market.setMove("SOL", -0.002);
    const before = await rig.svc.getState(c.id, { refresh: true });
    expect(before.status).toBe("active");
    const rev = await rig.svc.reversePosition(c.id, "SOL", { side: "long" });
    expect(rev.accepted).toBe(false);
    expect(rev.reversed).toBe(false);
    expect(rev.closed).toBe(true);
    expect(rev.state.positions.filter((p) => p.symbol === "SOL")).toHaveLength(0);
    expect(rev.state.openOrders.filter((o) => o.reduceOnly)).toHaveLength(0);
    if (rev.state.status === "wounded") expect(rev.reason).toBe("challenge_not_active");
    else {
      expect(rev.state.status).toBe("active");
      expect(rev.state.dailyLocked).toBe(true);
      expect(["DAILY_LOSS_LOCKED", "reverse_open_rejected"]).toContain(rev.reason);
    }
  });

  it("stays flat and places no stop when the opposite side cannot open", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: W });
    // At the leverage cap the open fits, and the fees from closing it leave too little equity to reopen the same size.
    const opened = await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 1064, type: "market", stopLoss: 40 });
    expect(opened.accepted).toBe(true);
    expect(opened.state.openOrders.some((o) => o.reduceOnly)).toBe(true);
    const rev = await rig.svc.reversePosition(c.id, "SOL", { side: "long" });
    expect(rev.accepted).toBe(false);
    expect(rev.closed).toBe(true);
    expect(rev.reversed).toBe(false);
    expect(rev.reason).toBe("leverage_cap_exceeded");
    expect(rev.state.status).toBe("active");
    expect(rev.state.positions).toHaveLength(0);
    expect(rev.state.openOrders).toHaveLength(0);
  });

  it("replays a successful reverse for the same idempotency key", async () => {
    const market = new ReplayProvider(loadRecordedMarkets());
    const service = new ChallengeService({ market, enforceGating: false });
    const app = buildApp({ service });
    const created = await app.inject({ method: "POST", url: "/challenges", payload: { tier: "knight", wallet: W } });
    const id = created.json().id as string;
    const buy = await app.inject({ method: "POST", url: `/challenges/${id}/orders`, payload: { symbol: "SOL", side: "buy", size: 3, type: "market" } });
    expect(buy.statusCode).toBe(201);
    const first = await app.inject({
      method: "POST",
      url: `/challenges/${id}/positions/SOL/reverse`,
      headers: { "idempotency-key": "rev-1" },
      payload: { side: "long" },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().state.positions[0].side).toBe("short");
    const again = await app.inject({
      method: "POST",
      url: `/challenges/${id}/positions/SOL/reverse`,
      headers: { "idempotency-key": "rev-1" },
      payload: { side: "long" },
    });
    expect(again.statusCode).toBe(200);
    expect(again.json().state.positions[0].side).toBe("short");
    const missing = await app.inject({ method: "POST", url: `/challenges/${id}/positions/BTC/reverse`, payload: { side: "long" } });
    expect(missing.statusCode).toBe(422);
    expect(missing.json().reason).toBe("no_position");
    await app.close();
  });
});
