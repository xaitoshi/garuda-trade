import { describe, expect, it } from "vitest";
import { buildApp, miniappTradingEnabled, type FundedLivePort } from "../src/index.js";
import { makeRig } from "./helpers.js";

function appFor(trading: boolean) {
  const rig = makeRig();
  const calls: string[] = [];
  const orig = rig.svc.placeOrder.bind(rig.svc);
  rig.svc.placeOrder = async (...args) => {
    calls.push(args[0]);
    return orig(...args);
  };
  const app = buildApp({ service: rig.svc, rateLimits: false, miniapp: { trading } });
  return { rig, app, calls };
}

async function open(app: ReturnType<typeof buildApp>, body: object) {
  const r = await app.inject({ method: "POST", url: "/challenges", payload: body });
  expect(r.statusCode).toBe(201);
  return r.json() as { id: string };
}

const market = { symbol: "SOL", side: "buy" as const, size: 1, type: "market" as const };

describe("mini app trading guard", () => {
  it("leaves the flag off unless MINIAPP_TRADING_ENABLED is 1 or true", () => {
    expect(miniappTradingEnabled({})).toBe(false);
    expect(miniappTradingEnabled({ MINIAPP_TRADING_ENABLED: "false" })).toBe(false);
    expect(miniappTradingEnabled({ MINIAPP_TRADING_ENABLED: "1" })).toBe(true);
    expect(miniappTradingEnabled({ MINIAPP_TRADING_ENABLED: "true" })).toBe(true);
  });

  it("rejects source miniapp on a funded account and does not call placeOrder", async () => {
    const { app, calls } = appFor(true);
    const funded = await open(app, { tier: "knight", stage: "funded", knight: "Pip" });
    const r = await app.inject({
      method: "POST",
      url: `/challenges/${funded.id}/orders`,
      payload: { ...market, source: "miniapp" },
    });
    expect(r.statusCode).toBe(403);
    expect(r.json()).toMatchObject({ error: "miniapp_funded_use_terminal" });
    expect(calls).toEqual([]);
    const st = await app.inject({ method: "GET", url: `/challenges/${funded.id}` });
    expect(st.json().positions).toEqual([]);
  });

  it("rejects source miniapp on an evaluation when the flag is off, and fills when it is on", async () => {
    const off = appFor(false);
    const evalOff = await open(off.app, { tier: "squire", stage: "evaluation", knight: "Pip" });
    const denied = await off.app.inject({
      method: "POST",
      url: `/challenges/${evalOff.id}/orders`,
      payload: { ...market, source: "miniapp" },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toMatchObject({ error: "miniapp_trading_off" });
    expect(off.calls).toEqual([]);

    const on = appFor(true);
    const evalOn = await open(on.app, { tier: "squire", stage: "evaluation", knight: "Pip" });
    const ok = await on.app.inject({
      method: "POST",
      url: `/challenges/${evalOn.id}/orders`,
      payload: { ...market, source: "miniapp" },
      headers: { "idempotency-key": "desk-1" },
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().accepted).toBe(true);
    const again = await on.app.inject({
      method: "POST",
      url: `/challenges/${evalOn.id}/orders`,
      payload: { ...market, source: "miniapp" },
      headers: { "idempotency-key": "desk-1" },
    });
    expect(again.statusCode).toBe(201);
    expect(on.calls).toEqual([evalOn.id]);
    const st = await on.app.inject({ method: "GET", url: `/challenges/${evalOn.id}` });
    expect(st.json().positions[0].size).toBe(1);
  });

  it("still fills a funded account when the terminal omits source", async () => {
    const { app, calls } = appFor(false);
    const funded = await open(app, { tier: "knight", stage: "funded", knight: "Pip" });
    const r = await app.inject({ method: "POST", url: `/challenges/${funded.id}/orders`, payload: market });
    expect(r.statusCode).toBe(201);
    expect(r.json().accepted).toBe(true);
    expect(calls).toEqual([funded.id]);
    const health = await app.inject({ method: "GET", url: "/health" });
    expect(health.json().miniappTrading).toBe(false);
  });

  it("with the flag on, demo and evaluation fill in the simulator and a funded account is refused", async () => {
    let liveSubmits = 0;
    const rig = makeRig({
      fundedLive: () => ({ mode: "live", submit: async () => { liveSubmits += 1; return { ok: false, reason: "should_not_route" }; } }) as unknown as FundedLivePort,
    });
    const calls: string[] = [];
    const orig = rig.svc.placeOrder.bind(rig.svc);
    rig.svc.placeOrder = async (...args) => {
      calls.push(args[0]);
      return orig(...args);
    };
    const app = buildApp({ service: rig.svc, rateLimits: false, miniapp: { trading: true } });
    const demo = await open(app, { tier: "demo", knight: "Pip" });
    const evaluation = await open(app, { tier: "squire", stage: "evaluation", knight: "Pip" });
    const funded = await open(app, { tier: "knight", stage: "funded", knight: "Pip" });
    for (const id of [demo.id, evaluation.id]) {
      const r = await app.inject({
        method: "POST",
        url: `/challenges/${id}/orders`,
        payload: { ...market, source: "miniapp" },
      });
      expect(r.statusCode).toBe(201);
      expect(r.json().accepted).toBe(true);
      expect((await app.inject({ method: "GET", url: `/challenges/${id}` })).json().positions[0].size).toBe(1);
    }
    const denied = await app.inject({
      method: "POST",
      url: `/challenges/${funded.id}/orders`,
      payload: { ...market, source: "miniapp" },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toMatchObject({ error: "miniapp_funded_use_terminal" });
    expect((await app.inject({ method: "GET", url: `/challenges/${funded.id}` })).json().positions).toEqual([]);
    expect(calls).toEqual([demo.id, evaluation.id]);
    expect(liveSubmits).toBe(0);
  });

  it("reports the flag on /health when the option is on, and a demo account can use source miniapp", async () => {
    const { app } = appFor(true);
    expect((await app.inject({ method: "GET", url: "/health" })).json().miniappTrading).toBe(true);
    const demo = await open(app, { tier: "demo", knight: "Pip" });
    const r = await app.inject({
      method: "POST",
      url: `/challenges/${demo.id}/orders`,
      payload: { ...market, source: "miniapp" },
    });
    expect(r.statusCode).toBe(201);
    expect(r.json().accepted).toBe(true);
  });
});
