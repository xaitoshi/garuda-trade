import { afterAll, describe, expect, it } from "vitest";
import { createTestDb, stopEmbeddedPostgres } from "@garuda/db";
import { ChallengeService, PgChallengeStore } from "../src/index.js";
import { makeRig } from "./helpers.js";

afterAll(() => stopEmbeddedPostgres());

const W = "WalletA1111111111111111111111111111111111111";
const SEC = 1_000;

// With a faster risk feed every tick moves marks, the funding clock and the monitor's last equity. Those are written
// at most every volatileSaveMs; ledger rows and status changes are written at once.
describe("PgChallengeStore volatile write throttle", () => {
  async function rig() {
    const t = await createTestDb();
    const base = makeRig();
    const store = new PgChallengeStore(t.db, { volatileSaveMs: 5 * SEC, now: () => base.clock.t });
    const svc = new ChallengeService({ market: base.market, now: () => base.clock.t, enforceGating: false, store });
    const row = async (id: string) => {
      const r = (await t.db.query<{ state: unknown; status: string; balance: number }>("SELECT state, status, balance FROM challenges WHERE id = $1", [id])).rows[0]!;
      const state = (typeof r.state === "string" ? JSON.parse(r.state) : r.state) as { marks: Record<string, number> };
      return { ...r, state };
    };
    return { t, svc, store, row, market: base.market, clock: base.clock };
  }

  it("holds mark-only updates for 5s, then writes them", async () => {
    const r = await rig();
    try {
      const c = await r.svc.create({ tier: "knight", wallet: W });
      const placed = await r.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 50, type: "market" });
      expect(placed.accepted).toBe(true); // a fill: written at once
      const m0 = (await r.row(c.id)).state.marks.SOL;
      expect(m0).toBeGreaterThan(0);

      r.clock.t += SEC;
      r.market.setMove("SOL", 0.005);
      await r.svc.tick(c.id);
      expect((await r.row(c.id)).state.marks.SOL).toBe(m0); // held

      r.clock.t += 5 * SEC;
      r.market.setMove("SOL", 0.01);
      await r.svc.tick(c.id);
      expect((await r.row(c.id)).state.marks.SOL).toBeGreaterThan(m0!); // written
    } finally {
      await r.t.close();
    }
  });

  it("writes a status change at once, inside the window", async () => {
    const r = await rig();
    try {
      const c = await r.svc.create({ tier: "knight", wallet: W });
      await r.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 400, type: "market" });
      r.clock.t += SEC;
      r.market.setMove("SOL", -0.1);
      const st = await r.svc.tick(c.id);
      expect(st.status).toBe("wounded");
      expect((await r.row(c.id)).status).toBe("wounded");
    } finally {
      await r.t.close();
    }
  });

  it("a restart inside the window restores a consistent account", async () => {
    const r = await rig();
    try {
      const c = await r.svc.create({ tier: "knight", wallet: W });
      await r.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 50, type: "market" });
      for (let i = 0; i < 20; i++) {
        r.clock.t += 700;
        r.market.setMove("SOL", 0.0001 * i);
        await r.svc.tick(c.id);
      }
      expect((await r.store.verifyLedger(c.id))!.ok).toBe(true);
      const store2 = new PgChallengeStore(r.t.db);
      const svc2 = new ChallengeService({ market: r.market, now: () => r.clock.t, enforceGating: false, store: store2 });
      await svc2.warm();
      const back = await svc2.getState(c.id, { refresh: false });
      expect(back.positions).toHaveLength(1);
      expect(back.status).toBe("active");
    } finally {
      await r.t.close();
    }
  });
});
