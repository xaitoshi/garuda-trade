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

  it("stays locked 23h59m after a hit at an arbitrary time, and unlocks at 24h", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: W });
    rig.clock.t += 3 * 3_600_000 + 7 * 60_000; // 09:07, not a day boundary
    const hitAt = rig.clock.t;
    await dailyLock(rig, c.id);
    const locked = await rig.svc.getState(c.id, { refresh: false });
    expect(locked.dailyLockedUntil).toBe(new Date(hitAt + DAY).toISOString());
    rig.market.setMove("SOL", 0);
    rig.clock.t = hitAt + DAY - 60_000;
    const still = await rig.svc.tick(c.id);
    expect(still.dailyLocked).toBe(true);
    await expect(rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 1, type: "market" })).rejects.toMatchObject({ code: "DAILY_LOSS_LOCKED" });
    rig.clock.t = hitAt + DAY;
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
      rig.clock.t += DAY - 60_000;
      const mid = await svc2.getState(c.id, { refresh: false });
      expect(mid.dailyLocked).toBe(true);
    } finally {
      await t.close();
    }
  });

  it("migrates a v1.8 day-key lock to hit time plus 24h when the hit is known", async () => {
    const t = await createTestDb();
    try {
      const store = new PgChallengeStore(t.db);
      const rig = makeRig({ store });
      const c = await rig.svc.create({ tier: "knight", wallet: W });
      const hitAt = rig.clock.t;
      await dailyLock(rig, c.id);
      const row = (await t.db.query<{ state: unknown }>("SELECT state FROM challenges WHERE id = $1", [c.id])).rows[0]!;
      const state = (typeof row.state === "string" ? JSON.parse(row.state) : row.state) as { risk: Record<string, unknown> };
      delete state.risk.dailyLockedUntil;
      delete state.risk.dailyLockedAt;
      delete state.risk.windowStartedAt;
      delete state.risk.lockOnFlatArmed;
      state.risk.dailyLockedDayKey = state.risk.dayKey;
      await t.db.query("UPDATE challenges SET state = $1 WHERE id = $2", [JSON.stringify(state), c.id]);
      const store2 = new PgChallengeStore(t.db);
      const { ChallengeService } = await import("../src/index.js");
      const svc2 = new ChallengeService({ market: rig.market, now: () => rig.clock.t, enforceGating: false, store: store2 });
      await svc2.warm();
      const again = await svc2.getState(c.id, { refresh: false });
      expect(again.dailyLocked).toBe(true);
      expect(again.dailyLockedUntil).toBe(new Date(hitAt + DAY).toISOString());
    } finally {
      await t.close();
    }
  });

  it("migrates a v1.8 day-key lock with no hit time to the next UTC midnight", async () => {
    const { RiskMonitor, limitsForTier } = await import("@garuda/risk-engine");
    const hitDay = Date.UTC(2026, 10, 4, 21, 7, 0);
    const m = new RiskMonitor({
      limits: limitsForTier("knight"),
      createdAt: hitDay,
      restore: { dailyLockedDayKey: "2026-11-04", dayKey: "2026-11-04", lastTs: hitDay, startOfDayBalance: 10_000, lastBalance: 9_700, lastEquity: 9_700 },
    });
    expect(m.dailyLocked).toBe(true);
    expect(m.dailyLockedUntil(hitDay)).toBe(Date.UTC(2026, 10, 5));
  });

  it("closes a funded account on a daily-loss hit and keeps it active", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", stage: "funded", wallet: W });
    const locked = await dailyLock(rig, c.id);
    expect(locked.stage).toBe("funded");
    expect(locked.status).toBe("active");
    expect(locked.positions).toHaveLength(0);
    expect(locked.dailyLocked).toBe(true);
  });
});

describe("admin lock-on-flat", () => {
  it("arms without closing, allows a reduce, rejects an increase, and starts a 24h lock when flat", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: W });
    await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 10, type: "market" });
    const armed = await rig.svc.armLockOnFlat(c.id);
    expect(armed.lockOnFlatArmed).toBe(true);
    expect(armed.dailyLocked).toBe(false);
    expect(armed.positions).toHaveLength(1);
    await expect(rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 1, type: "market" })).rejects.toMatchObject({
      status: 403,
      code: "LOCK_ON_FLAT",
    });
    const reduced = await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "sell", size: 4, type: "market", reduceOnly: true });
    expect(reduced.accepted).toBe(true);
    expect(reduced.state.positions[0]?.size).toBeCloseTo(6, 6);
    const flatAt = rig.clock.t;
    const closed = await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "sell", size: 6, type: "market", reduceOnly: true });
    expect(closed.accepted).toBe(true);
    expect(closed.state.positions).toHaveLength(0);
    expect(closed.state.lockOnFlatArmed).toBe(false);
    expect(closed.state.dailyLocked).toBe(true);
    expect(closed.state.dailyLockedUntil).toBe(new Date(flatAt + DAY).toISOString());
  });

  it("survives a restart while armed, and works for funded dry-run and live", async () => {
    const t = await createTestDb();
    try {
      const store = new PgChallengeStore(t.db);
      const submits: { reduceOnly: boolean }[] = [];
      const dry = makeRig({
        store,
        fundedLive: () => ({
          mode: "dry_run",
          healthLabel: () => "dry_run",
          halted: () => false,
          async submit() {
            throw new Error("dry run must not submit");
          },
          async recordDryRun() {},
          async notePnl() {},
          async publicFills() {
            return [];
          },
          async status() {
            return { mode: "dry_run", halted: false, markets: ["SOL"], dailyPnlUsd: 0, exposureUsd: 0 };
          },
          async halt() {},
          async resume() {},
        }),
      });
      const funded = await dry.svc.create({ tier: "knight", stage: "funded", wallet: W });
      await dry.svc.placeOrder(funded.id, { symbol: "SOL", side: "buy", size: 2, type: "market" });
      await dry.svc.armLockOnFlat(funded.id);
      const store2 = new PgChallengeStore(t.db);
      const { ChallengeService } = await import("../src/index.js");
      const svc2 = new ChallengeService({
        market: dry.market,
        now: () => dry.clock.t,
        enforceGating: false,
        store: store2,
        fundedLive: () => ({
          mode: "dry_run",
          healthLabel: () => "dry_run",
          halted: () => false,
          async submit() {
            throw new Error("dry run must not submit");
          },
          async recordDryRun() {},
          async notePnl() {},
          async publicFills() {
            return [];
          },
          async status() {
            return { mode: "dry_run", halted: false, markets: ["SOL"], dailyPnlUsd: 0, exposureUsd: 0 };
          },
          async halt() {},
          async resume() {},
        }),
      });
      await svc2.warm();
      const again = await svc2.getState(funded.id, { refresh: false });
      expect(again.lockOnFlatArmed).toBe(true);
      expect(again.positions).toHaveLength(1);
      await expect(svc2.placeOrder(funded.id, { symbol: "SOL", side: "buy", size: 1, type: "market" })).rejects.toMatchObject({ code: "LOCK_ON_FLAT" });
      const closed = await svc2.placeOrder(funded.id, { symbol: "SOL", side: "sell", size: 2, type: "market", reduceOnly: true });
      expect(closed.state.dailyLocked).toBe(true);
      expect(closed.state.positions).toHaveLength(0);

      const live = makeRig({
        fundedLive: () => ({
          mode: "live",
          healthLabel: () => "live",
          halted: () => false,
          async submit(o) {
            submits.push({ reduceOnly: o.reduceOnly });
            return { ok: true, price: o.refPrice, size: o.size, signature: "sig", subaccountIndex: 1, liquidity: "taker" as const };
          },
          async recordDryRun() {},
          async notePnl() {},
          async publicFills() {
            return [];
          },
          async status() {
            return { mode: "live", halted: false, markets: ["SOL"], dailyPnlUsd: 0, exposureUsd: 0 };
          },
          async halt() {},
          async resume() {},
        }),
      });
      const liveAcct = await live.svc.create({ tier: "squire", stage: "funded", wallet: "WalletB111111111111111111111111111111111111" });
      await live.svc.placeOrder(liveAcct.id, { symbol: "SOL", side: "buy", size: 2, type: "market" });
      await live.svc.armLockOnFlat(liveAcct.id);
      const before = submits.length;
      await expect(live.svc.placeOrder(liveAcct.id, { symbol: "SOL", side: "buy", size: 1, type: "market" })).rejects.toMatchObject({ code: "LOCK_ON_FLAT" });
      expect(submits.length).toBe(before);
      const liveClose = await live.svc.placeOrder(liveAcct.id, { symbol: "SOL", side: "sell", size: 2, type: "market", reduceOnly: true });
      expect(liveClose.accepted).toBe(true);
      expect(liveClose.state.dailyLocked).toBe(true);
    } finally {
      await t.close();
    }
  });

  it("the admin route needs the admin token and does not take a clock time", async () => {
    const { buildApp } = await import("../src/app.js");
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: W });
    await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 2, type: "market" });
    const token = "a".repeat(24);
    const app = buildApp({ service: rig.svc, adminToken: token, rateLimits: false });
    expect((await app.inject({ method: "POST", url: `/admin/accounts/${c.id}/lock-on-flat` })).statusCode).toBe(401);
    const ok = await app.inject({ method: "POST", url: `/admin/accounts/${c.id}/lock-on-flat`, headers: { authorization: `Bearer ${token}` }, payload: {} });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().lockOnFlatArmed).toBe(true);
    expect(ok.json().positions).toHaveLength(1);
  });
});
