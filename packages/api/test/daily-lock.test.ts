import { describe, expect, it } from "vitest";
import { PgChallengeStore } from "../src/index.js";
import { createTestDb, stopEmbeddedPostgres } from "@garuda/db";
import { afterAll } from "vitest";
import { DAY, dailyLock, makeRig } from "./helpers.js";

afterAll(() => stopEmbeddedPostgres());

const W = "WalletA1111111111111111111111111111111111111";

describe("soft daily loss lock", () => {
  it("flattens positions, cancels resting orders, and rejects new opens while the account stays active", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: W });
    const mark = (await rig.market.snapshot("SOL")).markPrice;
    await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 400, type: "market" });
    const rest = await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 10, type: "limit", limitPrice: +(mark * 0.9).toFixed(2) });
    expect(rest.accepted).toBe(true);
    rig.market.setMove("SOL", -0.012);
    const locked = await rig.svc.tick(c.id);
    expect(locked.status).toBe("active");
    expect(locked.dailyLocked).toBe(true);
    expect(locked.positions).toHaveLength(0);
    expect(locked.openOrders).toHaveLength(0);
    await expect(rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 1, type: "market" })).rejects.toMatchObject({
      status: 403,
      code: "DAILY_LOSS_LOCKED",
    });
  });

  it("unlocks after 00:00 UTC and allows trading again", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: W });
    await dailyLock(rig, c.id);
    rig.market.setMove("SOL", 0);
    rig.clock.t += DAY;
    const st = await rig.svc.tick(c.id);
    expect(st.status).toBe("active");
    expect(st.dailyLocked).toBe(false);
    expect(st.dailyLockedUntil).toBeNull();
    const open = await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 1, type: "market" });
    expect(open.accepted).toBe(true);
  });

  it("hard-breaches max drawdown even when daily loss is also hit", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: W });
    await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 400, type: "market" });
    rig.market.setMove("SOL", -0.1);
    const st = await rig.svc.tick(c.id);
    expect(st.status).toBe("wounded");
    expect(st.risk.breach?.rule).toBe("max_drawdown");
  });

  it("hydrates the daily lock across a Postgres restart", async () => {
    const t = await createTestDb();
    try {
      const store = new PgChallengeStore(t.db);
      const rig = makeRig({ store });
      const c = await rig.svc.create({ tier: "knight", wallet: W });
      await dailyLock(rig, c.id);
      const store2 = new PgChallengeStore(t.db);
      const { ChallengeService } = await import("../src/index.js");
      const svc2 = new ChallengeService({ market: rig.market, now: () => rig.clock.t, enforceGating: false, store: store2 });
      await svc2.warm();
      const again = await svc2.getState(c.id, { refresh: false });
      expect(again.status).toBe("active");
      expect(again.dailyLocked).toBe(true);
    } finally {
      await t.close();
    }
  });
});
