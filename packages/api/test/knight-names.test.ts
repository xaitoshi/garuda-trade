import { afterAll, describe, expect, it } from "vitest";
import { FakeUsdc } from "@garuda/chain";
import { createTestDb, stopEmbeddedPostgres } from "@garuda/db";
import {
  InMemoryChallengeStore,
  KnightNameService,
  PaymentRequiredProvider,
  PgChallengeStore,
  PgKnightNameHoldStore,
  PurchaseService,
  buildApp,
} from "../src/index.js";
import { makeRig } from "./helpers.js";

afterAll(() => stopEmbeddedPostgres());

const A = "WalletA1111111111111111111111111111111111111";
const B = "WalletB1111111111111111111111111111111111111";

function namesFor(store: InMemoryChallengeStore, extra: ConstructorParameters<typeof KnightNameService>[0] extends infer T ? Partial<T> : never = {}) {
  return new KnightNameService({
    listAccountNames: () => store.knightNames(),
    ...extra,
  });
}

describe("unique knight names", () => {
  it("the pool is large and never includes Sir Unnamed", async () => {
    const { KNIGHT_NAME_POOL } = await import("../src/knight-names.js");
    expect(KNIGHT_NAME_POOL.length).toBeGreaterThan(1000);
    expect(KNIGHT_NAME_POOL.every((n) => n.length <= 24)).toBe(true);
    expect(KNIGHT_NAME_POOL.map((n) => n.toLowerCase())).not.toContain("sir unnamed");
  });

  it("many suggestions in a row are all different", async () => {
    const store = new InMemoryChallengeStore();
    const names = namesFor(store);
    const seen = new Set<string>();
    for (let i = 0; i < 40; i++) {
      const s = await names.suggest(`h${i}`);
      expect(seen.has(s.name.toLowerCase())).toBe(false);
      seen.add(s.name.toLowerCase());
    }
  });

  it("skips a name already used by a challenge", async () => {
    const rig = makeRig();
    await rig.svc.create({ tier: "squire", wallet: A, knight: "Nightowl" });
    const names = new KnightNameService({ listAccountNames: () => rig.svc.store.knightNames() });
    for (let i = 0; i < 20; i++) {
      const s = await names.suggest(`skip${i}`);
      expect(s.name.toLowerCase()).not.toBe("nightowl");
    }
    const check = await names.check("Nightowl", "someone");
    expect(check.available).toBe(false);
    expect(check.alternative).toBeTruthy();
    expect(check.alternative!.toLowerCase()).not.toBe("nightowl");
  });

  it("two concurrent suggestions never share a name", async () => {
    const store = new InMemoryChallengeStore();
    const names = namesFor(store, { random: () => 0 });
    const [a, b] = await Promise.all([names.suggest("a"), names.suggest("b")]);
    expect(a.name.toLowerCase()).not.toBe(b.name.toLowerCase());
  });

  it("a custom name that is free is accepted", async () => {
    const store = new InMemoryChallengeStore();
    const names = namesFor(store);
    expect(await names.check("Sir Gawain", A)).toMatchObject({ name: "Sir Gawain", available: true });
  });

  it("an account opened with no name is not Sir Unnamed", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "squire", wallet: A });
    expect(c.knight).not.toBe("Sir Unnamed");
    expect(c.knight.trim().length).toBeGreaterThan(0);
    const d = await rig.svc.create({ tier: "demo", wallet: A });
    expect(d.knight).not.toBe("Sir Unnamed");
  });

  it("HTTP suggest skips an existing name and a taken custom name is refused at quote", async () => {
    const usdc = new FakeUsdc();
    const rig = makeRig({ requirePayment: true, payments: new PaymentRequiredProvider() });
    await rig.svc.create({ tier: "squire", wallet: A, knight: "Nightowl" }, { paid: { orderId: "seed-nightowl", ref: "seed" } });
    const purchases = new PurchaseService({ service: rig.svc, usdc, now: () => rig.clock.t });
    const app = buildApp({ service: rig.svc, purchases, rateLimits: false, now: () => rig.clock.t });
    const suggested = (await app.inject({ method: "GET", url: "/knights/suggest-name?holder=buyer-1" })).json();
    expect(suggested.name.toLowerCase()).not.toBe("nightowl");
    const taken = (await app.inject({ method: "GET", url: "/knights/name-available?name=Nightowl&holder=buyer-2" })).json();
    expect(taken).toMatchObject({ available: false });
    expect(taken.alternative).toBeTruthy();
    const quote = await app.inject({ method: "POST", url: "/purchases/challenge", payload: { tier: "squire", wallet: B, knightName: "Nightowl" } });
    expect(quote.statusCode).toBe(409);
    expect(quote.json()).toMatchObject({ error: "knight_name_taken" });
    expect(quote.json().detail.alternative).toBeTruthy();
  });

  it("fulfillment re-rolls when the quoted name was taken after the quote", async () => {
    const usdc = new FakeUsdc();
    const rig = makeRig({ requirePayment: true, payments: new PaymentRequiredProvider() });
    const store = rig.svc.store;
    const names = new KnightNameService({ listAccountNames: () => store.knightNames(), now: () => rig.clock.t });
    rig.svc.useKnightNames(names);
    const purchases = new PurchaseService({ service: rig.svc, usdc, now: () => rig.clock.t, knightNames: names });
    const q = await purchases.quoteChallenge({ wallet: A, tier: "squire", knightName: "Amber Owl" });
    await rig.svc.create({ tier: "knight", wallet: B, knight: "Amber Owl" }, { paid: { orderId: "seed-amber", ref: "seed" } });
    const sig = usdc.addPayment({ signature: "s".repeat(88), wallet: A, reference: q.reference, amountBaseUnits: BigInt(q.amountBaseUnits), at: rig.clock.t });
    const out = await purchases.confirm(q.orderId, { signature: sig, wallet: A });
    expect(out.status).toBe("fulfilled");
    const opened = await rig.svc.getState(out.order.challengeId!, { refresh: false });
    expect(opened.knight.toLowerCase()).not.toBe("amber owl");
    expect(opened.knight).not.toBe("Sir Unnamed");
  });
});

describe("knight name holds on Postgres", () => {
  it("migration keeps existing duplicate Nightowl rows and still reserves unique holds", async () => {
    const t = await createTestDb();
    try {
      await t.db.query(
        `INSERT INTO challenges (id, tier, stage, knight, created_at, starting_balance, status, lifecycle, last_activity_at, balance, state, updated_at)
         VALUES ('dup-1', 'squire', 'evaluation', 'Nightowl', 1, 5000, 'active', 'active', 1, 5000, '{}', 1),
                ('dup-2', 'squire', 'evaluation', 'Nightowl', 2, 5000, 'active', 'active', 2, 5000, '{}', 2)`,
      );
      const rows = (await t.db.query<{ knight: string }>("SELECT knight FROM challenges WHERE knight = 'Nightowl'")).rows;
      expect(rows).toHaveLength(2);
      const store = new PgChallengeStore(t.db);
      const names = new KnightNameService({
        holds: new PgKnightNameHoldStore(t.db),
        listAccountNames: () => store.knightNames(),
      });
      const [a, b] = await Promise.all([names.suggest("pg-a"), names.suggest("pg-b")]);
      expect(a.name.toLowerCase()).not.toBe("nightowl");
      expect(b.name.toLowerCase()).not.toBe("nightowl");
      expect(a.name.toLowerCase()).not.toBe(b.name.toLowerCase());
    } finally {
      await t.close();
    }
  });
});
