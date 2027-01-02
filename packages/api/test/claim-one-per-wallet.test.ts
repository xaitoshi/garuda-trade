import { describe, expect, it } from "vitest";
import { FakeKnights } from "@garuda/chain";
import { createMemoryDb, createTestDb, loadMigrations, migrate } from "@garuda/db";
import { buildApp } from "../src/app.js";
import { CLAIM_MINT_TTL_MS, ClaimCodeService, InMemoryClaimStore, PgClaimStore, WALLET_ALREADY_CLAIMED_MESSAGE, type ClaimStore } from "../src/claim-codes.js";
import { PaymentRequiredProvider } from "../src/purchases.js";
import { makeRig } from "./helpers.js";

const WALLET = "So11111111111111111111111111111111111111112";
const OTHER = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const MSG = "This wallet has already claimed a free account. To claim another code, sign in with a different wallet.";

function setup(o: { knights?: boolean; store?: ClaimStore } = {}) {
  const knights = new FakeKnights();
  const withKnights = o.knights ?? true;
  const rig = makeRig({ requirePayment: true, payments: new PaymentRequiredProvider(), ...(withKnights ? { knights, deferKnightMint: true } : {}) });
  const store = o.store ?? new InMemoryClaimStore();
  const codes = new ClaimCodeService(store, rig.svc, () => rig.clock.t, withKnights ? { knights, cluster: "mainnet-beta" } : {});
  const app = buildApp({ service: rig.svc, claimCodes: codes, rateLimits: false, now: () => rig.clock.t });
  const post = (url: string, code: string, wallet: string) => app.inject({ method: "POST", url, payload: { code, wallet } });
  return {
    rig, knights, store, codes, app,
    prepare: (code: string, wallet = WALLET) => post("/claim/prepare", code, wallet),
    confirm: (code: string, wallet = WALLET) => post("/claim/confirm", code, wallet),
    redeem: (code: string, wallet = WALLET) => post("/claim/redeem", code, wallet),
    check: (code: string, wallet = WALLET) => app.inject({ method: "POST", url: "/claim/check", payload: { code, wallet, tier: "squire" } }),
    /** Complete a whole claim: prepare, land the mint, confirm. */
    async claim(code: string, wallet = WALLET) {
      const p = await post("/claim/prepare", code, wallet);
      knights.landUserMint(p.json().asset);
      return post("/claim/confirm", code, wallet);
    },
  };
}

const expectBlocked = (res: { statusCode: number; json(): Record<string, unknown> }) => {
  expect(res.statusCode).toBe(409);
  expect(res.json()).toMatchObject({ error: "wallet_already_claimed", message: MSG });
};

describe("one free claim code per wallet", () => {
  it("the message is the one Anthony asked for", () => {
    expect(WALLET_ALREADY_CLAIMED_MESSAGE).toBe(MSG);
  });

  it("a wallet with a finished claim is refused on prepare, confirm and check for another code, and the code stays unused", async () => {
    const { knights, codes, store, claim, prepare, confirm, check } = setup();
    const [a, b] = await codes.generate({ actor: "ops", count: 2 });
    expect((await claim(a!.code)).statusCode).toBe(201);
    const p = await prepare(b!.code);
    expectBlocked(p);
    expectBlocked(await confirm(b!.code));
    expectBlocked(await check(b!.code));
    expect(knights.userMintCalls).toBe(1); // only the first claim ever built a mint transaction
    const listed = await codes.list();
    expect(listed.find((c) => c.code === b!.code)).toMatchObject({ uses: 0, status: "unused" });
    // no hold was written for the refused code
    expect((await store.get(b!.code))!.redemptions).toHaveLength(0);
  });

  it("the refused code is still claimable by a different wallet", async () => {
    const { codes, claim, prepare } = setup();
    const [a, b] = await codes.generate({ actor: "ops", count: 2 });
    await claim(a!.code, WALLET);
    expectBlocked(await prepare(b!.code, WALLET));
    expect((await claim(b!.code, OTHER)).statusCode).toBe(201);
  });

  it("a live hold on one code blocks a second code until the hold lapses", async () => {
    const { rig, codes, prepare } = setup();
    const [a, b] = await codes.generate({ actor: "ops", count: 2 });
    expect((await prepare(a!.code)).statusCode).toBe(200);
    expectBlocked(await prepare(b!.code));
    rig.clock.t += CLAIM_MINT_TTL_MS + 1;
    expect((await prepare(b!.code)).statusCode).toBe(200);
  });

  it("same wallet and same code stays idempotent: re-prepare, minted, confirm and confirm again", async () => {
    const { knights, codes, prepare, confirm } = setup();
    const [a] = await codes.generate({ actor: "ops" });
    const first = (await prepare(a!.code)).json();
    const second = await prepare(a!.code);
    expect(second.statusCode).toBe(200);
    expect(second.json().asset).toBe(first.asset);
    knights.landUserMint(first.asset);
    expect((await prepare(a!.code)).json()).toMatchObject({ status: "minted" });
    expect((await confirm(a!.code)).statusCode).toBe(201);
    expect((await confirm(a!.code)).json()).toMatchObject({ replayed: true });
  });

  it("two codes prepared at the same moment for one wallet: exactly one gets a mint", async () => {
    const { knights, codes, prepare } = setup();
    const [a, b] = await codes.generate({ actor: "ops", count: 2 });
    const res = await Promise.all([prepare(a!.code), prepare(b!.code)]);
    expect(res.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(knights.userMintCalls).toBe(1);
  });

  it("the direct redeem (no knights: dev, stub) is limited the same way", async () => {
    const { codes, redeem, prepare } = setup({ knights: false });
    const [a, b, c] = await codes.generate({ actor: "ops", count: 3 });
    expect((await redeem(a!.code)).statusCode).toBe(201);
    expectBlocked(await redeem(b!.code));
    expectBlocked(await prepare(c!.code));
    expect((await redeem(b!.code, OTHER)).statusCode).toBe(201);
  });

  it("a multi-use code works once per wallet and a revoked code that was claimed still counts", async () => {
    const { codes, claim, prepare } = setup();
    const [multi] = await codes.generate({ actor: "ops", maxUses: 5 });
    const [other] = await codes.generate({ actor: "ops" });
    await claim(multi!.code, WALLET);
    await codes.revoke(multi!.code);
    expectBlocked(await prepare(other!.code, WALLET));
    expect((await prepare(other!.code, OTHER)).statusCode).toBe(200);
  });

  it("discount codes are not limited by the free-claim rule", async () => {
    const { codes, claim, check } = setup();
    const [free] = await codes.generate({ actor: "ops" });
    const [dc] = await codes.generate({ actor: "ops", kind: "usd_off", value: 5 });
    await claim(free!.code);
    const r = await codes.check(dc!.code, WALLET, "knight");
    expect(r).toMatchObject({ valid: true, kind: "usd_off" });
    expect((await check(dc!.code)).statusCode).toBe(200);
  });
});

describe("one free claim per wallet: Postgres store and migration", () => {
  it("claims run through the Postgres store and the unique index rejects a second used free claim for a wallet", async () => {
    const t = await createTestDb();
    const s = setup({ store: new PgClaimStore(t.db) });
    const [a, b] = await s.codes.generate({ actor: "ops", count: 2 });
    expect((await s.claim(a!.code)).statusCode).toBe(201);
    expectBlocked(await s.prepare(b!.code));
    const indexed = (await t.db.query<{ n: string }>("SELECT count(*) AS n FROM claim_redemptions WHERE free_claim_wallet = $1", [WALLET])).rows[0]!.n;
    expect(Number(indexed)).toBe(1);
    // the backstop: a raw second used free claim for the same wallet violates the index
    await expect(
      t.db.query("INSERT INTO claim_redemptions (id, code, wallet, challenge_id, created_at, status, free_claim_wallet) VALUES ('x1', $1, $2, 'c', 1, 'used', $2)", [b!.code, WALLET]),
    ).rejects.toThrow(/claim_redemptions_free_claim_wallet|unique|duplicate/i);
    // another wallet is fine
    expect((await s.claim(b!.code, OTHER)).statusCode).toBe(201);
  });

  it("migration 030 on data where one wallet already has two free claims: keeps the first indexed, skips the extra, never fails", async () => {
    const db = createMemoryDb();
    const all = loadMigrations();
    await migrate(db, all.filter((m) => m.id < "030"));
    const code = (c: string, kind: string) =>
      db.query("INSERT INTO claim_codes (code, max_uses, uses, created_at, created_by, kind) VALUES ($1, 1, 1, 1, 'ops', $2)", [c, kind]);
    await code("SQAAAAAAAA", "free_squire");
    await code("SQBBBBBBBB", "free_squire");
    await code("SQCCCCCCCC", "free_squire");
    await code("DCDDDDDDDD", "usd_off");
    const red = (id: string, c: string, w: string, at: number, status = "used") =>
      db.query("INSERT INTO claim_redemptions (id, code, wallet, challenge_id, created_at, status) VALUES ($1, $2, $3, 'c', $4, $5)", [id, c, w, at, status]);
    await red("r1", "SQAAAAAAAA", WALLET, 10); // the wallet's first free claim
    await red("r2", "SQBBBBBBBB", WALLET, 20); // legacy duplicate
    await red("r3", "SQCCCCCCCC", OTHER, 30);
    await red("r4", "DCDDDDDDDD", WALLET, 40); // discount use: never indexed
    const applied = await migrate(db, all);
    expect(applied).toEqual(["030_claim_one_per_wallet", "031_ai_agents", "032_chat_thread_title", "033_social_live_trades", "034_social_avatars", "035_wallet_profile_email", "037_journey_events", "038_action_log", "039_review_and_activation", "040_knight_name_holds"]);
    const rows = (await db.query<{ id: string; free_claim_wallet: string | null }>("SELECT id, free_claim_wallet FROM claim_redemptions ORDER BY id")).rows;
    expect(Object.fromEntries(rows.map((r) => [r.id, r.free_claim_wallet]))).toEqual({ r1: WALLET, r2: null, r3: OTHER, r4: null });
    // saving the legacy code again (revoke, a later use) must not trip the index on the old duplicate
    const store = new PgClaimStore(db);
    const old = (await store.get("SQBBBBBBBB"))!;
    old.revokedAt = 99;
    await store.save(old);
    expect((await store.get("SQBBBBBBBB"))!.revokedAt).toBe(99);
    expect((await migrate(db, all))).toEqual([]);
  });
});
