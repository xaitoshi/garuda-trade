import { describe, expect, it } from "vitest";
import { correctionsFromAdjustments, dailyLedger } from "@garuda/risk-engine";
import { SimAccount } from "@garuda/sim-engine";
import { buildApp } from "../src/app.js";
import { ServiceError } from "../src/index.js";
import { makeRig } from "./helpers.js";

const ADMIN = "a".repeat(24);
const W = "WalletA1111111111111111111111111111111111111";
const REASON = "Balance correction: stale-book stop fill 16 Dec, restated at mark +$240.64";
const REF = "ord_pip_gold_stop";

describe("trade corrections", () => {
  it("credits the balance, attributes the UTC day, is not a payout, and rejects the same reference", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: W, knight: "Pip" });
    const before = (await rig.svc.getState(c.id, { refresh: false })).account;
    const room = (await rig.svc.getState(c.id, { refresh: false })).risk.drawdownRemaining;
    const applied = await rig.svc.applyTradeCorrection(c.id, { amount: 240.6379, day: "2026-12-16", reason: REASON, reference: REF });
    expect(applied.applied).toBe(true);
    expect(applied.balance).toBeCloseTo(before.balance + 240.6379, 6);
    expect(applied.id).toBe(`trade_correction:${REF}`);
    expect(applied.state.account.paidOut).toBe(0);
    expect(applied.state.risk.drawdownRemaining).toBeGreaterThan(room + 240);
    expect(applied.state.combatLog.some((e) => e.text === REASON)).toBe(true);
    expect(applied.state.pathToFunded?.tradingDays).toBe(0);

    const ch = await rig.svc.store.get(c.id);
    const back = SimAccount.restore({
      id: c.id,
      startingBalance: ch!.account.startingBalance,
      orders: [...ch!.account.orders.values()],
      fills: ch!.account.fills,
      fundingPayments: ch!.account.fundingPayments,
      adjustments: ch!.account.adjustments,
    });
    expect(back.balance).toBeCloseTo(applied.balance, 6);
    expect(back.payoutsSwept()).toBe(0);
    const ledger = dailyLedger(back.fills, back.fundingPayments, undefined, correctionsFromAdjustments(back.adjustments));
    expect(ledger.dayPnl["2026-12-16"]).toBeCloseTo(240.6379, 6);
    expect(ledger.tradingDays).toEqual([]);

    await expect(rig.svc.applyTradeCorrection(c.id, { amount: 240.6379, day: "2026-12-16", reason: REASON, reference: REF })).rejects.toBeInstanceOf(ServiceError);
    await expect(rig.svc.applyTradeCorrection(c.id, { amount: 1, day: "2026-12-16", reason: REASON, reference: REF })).rejects.toMatchObject({ code: "correction_exists" });
    expect((await rig.svc.getState(c.id, { refresh: false })).account.balance).toBeCloseTo(applied.balance, 6);
  });

  it("the admin route requires the admin token", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: W, knight: "Pip" });
    const app = buildApp({ service: rig.svc, adminToken: ADMIN, rateLimits: false, now: () => rig.clock.t });
    const payload = { amount: 240.6379, day: "2026-12-16", reason: REASON, reference: REF };
    expect((await app.inject({ method: "POST", url: `/admin/challenges/${c.id}/corrections`, payload })).statusCode).toBe(401);
    const ok = await app.inject({ method: "POST", url: `/admin/challenges/${c.id}/corrections`, headers: { authorization: `Bearer ${ADMIN}` }, payload });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().balance).toBeCloseTo(10_000 + 240.6379, 4);
    const again = await app.inject({ method: "POST", url: `/admin/challenges/${c.id}/corrections`, headers: { authorization: `Bearer ${ADMIN}` }, payload });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe("correction_exists");
  });
});
