import { afterAll, describe, expect, it } from "vitest";
import { createTestDb, loadMigrations, realPostgresRequested, stopEmbeddedPostgres } from "../src/index.js";

afterAll(() => stopEmbeddedPostgres());

const HOUR = 3_600_000;
const H0 = 1_700_002_800_000; // start of a UTC hour

// 036_compact_funding is pg-only (TRUNCATE, temp tables, window functions), so it needs a real Postgres.
describe.skipIf(!realPostgresRequested())("036_compact_funding", () => {
  it("folds per-tick funding rows into one row per symbol, hour and size, keeping totals and order", async () => {
    const t = await createTestDb();
    try {
      const ch = async (id: string, state: object) =>
        t.db.query("INSERT INTO challenges (id, tier, stage, knight, created_at, starting_balance, status, lifecycle, last_activity_at, balance, state, updated_at) VALUES ($1,'squire','evaluation','K',0,5000,'active','active',0,5000,$2,0)", [id, JSON.stringify(state)]);
      await ch("a", {});
      await ch("keep", { scaling: { fundingFrom: 3 } });
      let seq = 0;
      const ins = (id: string, s: number, symbol: string, amount: number, size: number, ts: number) =>
        t.db.query("INSERT INTO funding_payments (challenge_id, seq, symbol, amount, rate_hourly, mark_price, position_size, ts) VALUES ($1,$2,$3,$4,0.0001,100,$5,$6)", [id, s, symbol, amount, size, ts]);
      // challenge a: 2 hours of per-second SOL ticks (size 10), then size 20 inside hour 2, plus BTC in hour 1
      for (let i = 1; i <= 7200; i += 10) await ins("a", seq++, "SOL", 0.001, 10, H0 + i * 1000);
      await ins("a", seq++, "BTC", 0.5, 1, H0 + HOUR + 5000);
      for (let i = 0; i < 30; i++) await ins("a", seq++, "SOL", 0.002, 20, H0 + HOUR + 1_800_000 + i * 1000);
      for (let i = 0; i < 6; i++) await ins("keep", i, "SOL", 0.01, 5, H0 + i * 1000);

      const before = (await t.db.query<{ id: string; n: string; s: number }>("SELECT challenge_id AS id, count(*) AS n, sum(amount) AS s FROM funding_payments GROUP BY 1 ORDER BY 1")).rows;
      const m = loadMigrations().find((x) => x.id === "036_compact_funding")!;
      await t.db.tx(async (q) => { await q.query(m.sql); });
      const after = (await t.db.query<{ id: string; n: string; s: number }>("SELECT challenge_id AS id, count(*) AS n, sum(amount) AS s FROM funding_payments GROUP BY 1 ORDER BY 1")).rows;

      expect(Number(before.find((r) => r.id === "a")!.n)).toBe(751);
      const a = after.find((r) => r.id === "a")!;
      expect(Number(a.n)).toBe(4); // SOL h0, SOL h1 size 10, BTC h1, SOL h1 size 20
      expect(Number(a.s)).toBeCloseTo(Number(before.find((r) => r.id === "a")!.s), 9);
      expect(Number(after.find((r) => r.id === "keep")!.n)).toBe(6); // funded scaling cursor: untouched
      const seqs = (await t.db.query<{ seq: number; symbol: string; position_size: number }>("SELECT seq, symbol, position_size FROM funding_payments WHERE challenge_id = 'a' ORDER BY seq")).rows;
      expect(seqs.map((r) => r.seq)).toEqual([0, 1, 2, 3]);
      expect(seqs.map((r) => `${r.symbol}:${r.position_size}`)).toEqual(["SOL:10", "SOL:10", "BTC:1", "SOL:20"]);
      // still append-only afterwards
      await expect(t.db.query("DELETE FROM funding_payments WHERE challenge_id = 'a'")).rejects.toThrow(/append-only/);
    } finally {
      await t.close();
    }
  }, 120_000);
});
