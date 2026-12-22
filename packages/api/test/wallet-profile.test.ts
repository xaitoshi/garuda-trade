import { afterAll, describe, expect, it } from "vitest";
import { createMemoryDb, createTestDb, loadMigrations, migrate, stopEmbeddedPostgres } from "@garuda/db";
import {
  AuthService,
  EarlyAccessService,
  InMemoryEarlyStore,
  InMemoryTraderStore,
  MemorySocialStore,
  MemoryWalletProfileStore,
  PgEarlyStore,
  PgSocialStore,
  PgTraderStore,
  PgWalletProfileStore,
  WalletProfileService,
  buildApp,
  normalizeEmail,
  type EarlyStore,
  type SocialStore,
  type TraderStore,
  type WalletProfileStore,
} from "../src/index.js";
import { makeRig } from "./helpers.js";
import { bearer, newWallet, signIn } from "./http-helpers.js";

afterAll(() => stopEmbeddedPostgres());

describe("wallet profile email", () => {
  it("normalises like the early list and rejects a bad address", () => {
    expect(normalizeEmail("  Knight@Garuda.Markets ")).toBe("knight@garuda.markets");
    expect(normalizeEmail("not-an-email")).toBeUndefined();
  });

  it("saves, updates, clears, and refuses a duplicate on the memory store", async () => {
    const svc = new WalletProfileService(new MemoryWalletProfileStore(), () => 10);
    const a = await svc.save("wallet-a", "  Ada@Garuda.Markets ");
    expect(a).toEqual({ email: "ada@garuda.markets", promptDismissed: false, emailUpdatedAt: 10 });
    expect((await svc.save("wallet-a", "ada+2@garuda.markets")).email).toBe("ada+2@garuda.markets");
    await expect(svc.save("wallet-b", "ADA+2@garuda.markets")).rejects.toMatchObject({ status: 409, code: "email_taken" });
    expect((await svc.save("wallet-a", null)).email).toBeNull();
    await expect(svc.save("wallet-a", "nope")).rejects.toMatchObject({ status: 400, code: "invalid_email" });
  });

  it("records Skip for now so a later read stays dismissed", async () => {
    const svc = new WalletProfileService(new MemoryWalletProfileStore(), () => 20);
    expect(await svc.get("wallet-a")).toEqual({ email: null, promptDismissed: false, emailUpdatedAt: null });
    expect(await svc.dismiss("wallet-a")).toMatchObject({ email: null, promptDismissed: true });
    expect(await svc.get("wallet-a")).toMatchObject({ promptDismissed: true });
  });

  it("copies an early-claim email when the profile has none", async () => {
    const early = new InMemoryEarlyStore();
    await early.insert({ id: "c1", wallet: "wallet-a", email: "claim@garuda.markets", status: "waitlist", createdAt: 1, updatedAt: 1 });
    const svc = new WalletProfileService(new MemoryWalletProfileStore(), () => 30, early);
    expect(await svc.get("wallet-a")).toMatchObject({ email: "claim@garuda.markets" });
    await svc.save("wallet-a", "owner@garuda.markets");
    expect((await svc.get("wallet-a")).email).toBe("owner@garuda.markets");
  });
});

describe("early_claims backfill migration", () => {
  it("copies matching claim emails once and leaves an existing profile email alone", async () => {
    const db = createMemoryDb();
    try {
      const all = loadMigrations();
      await migrate(db, all.filter((m) => m.id < "035"));
      await db.query(
        "INSERT INTO early_claims (id, wallet, email, status, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6), ($7,$8,$9,$10,$11,$12), ($13,$14,$15,$16,$17,$18)",
        ["c1", "W1", "one@garuda.markets", "waitlist", 1, 2, "c2", "W2", "two@garuda.markets", "minted", 1, 3, "c3", "W3", "three@garuda.markets", "waitlist", 1, 4],
      );
      await migrate(db, all);
      const first = (await db.query<{ wallet: string; email: string | null }>("SELECT wallet, email FROM wallet_profiles ORDER BY wallet")).rows;
      expect(first).toEqual([
        { wallet: "W1", email: "one@garuda.markets" },
        { wallet: "W2", email: "two@garuda.markets" },
        { wallet: "W3", email: "three@garuda.markets" },
      ]);
      await db.query("UPDATE wallet_profiles SET email = $1 WHERE wallet = $2", ["kept@garuda.markets", "W1"]);
      const backfill = all.find((m) => m.id === "035_wallet_profile_email")!.sql;
      // Re-run only the data statements: a second pass must not overwrite W1 or duplicate rows.
      await db.query(`
        INSERT INTO wallet_profiles (wallet, email, email_updated_at, email_prompt_dismissed_at, created_at, updated_at)
        SELECT wallet, lower(email), updated_at, NULL, created_at, updated_at
        FROM early_claims
        WHERE email IS NOT NULL
          AND wallet NOT IN (SELECT wallet FROM wallet_profiles)
          AND lower(email) NOT IN (SELECT lower(email) FROM wallet_profiles WHERE email IS NOT NULL)
      `);
      await db.query(`
        UPDATE wallet_profiles
        SET email = lower(early_claims.email), email_updated_at = early_claims.updated_at, updated_at = early_claims.updated_at
        FROM early_claims
        WHERE wallet_profiles.wallet = early_claims.wallet
          AND wallet_profiles.email IS NULL
          AND lower(early_claims.email) NOT IN (SELECT lower(email) FROM wallet_profiles WHERE email IS NOT NULL)
      `);
      const again = (await db.query<{ wallet: string; email: string | null }>("SELECT wallet, email FROM wallet_profiles ORDER BY wallet")).rows;
      expect(again.find((r) => r.wallet === "W1")?.email).toBe("kept@garuda.markets");
      expect(again).toHaveLength(3);
    } finally {
      await db.close();
    }
  });

  it("fills a profile row that already exists with a null email", async () => {
    const db = createMemoryDb();
    try {
      await migrate(db);
      await db.query("INSERT INTO wallet_profiles (wallet, email, created_at, updated_at) VALUES ($1,$2,$3,$4)", ["W9", null, 1, 1]);
      await db.query("INSERT INTO early_claims (id, wallet, email, status, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6)", ["c1", "W9", "nine@garuda.markets", "waitlist", 1, 8]);
      await db.query(`
        UPDATE wallet_profiles
        SET email = lower(early_claims.email), email_updated_at = early_claims.updated_at, updated_at = early_claims.updated_at
        FROM early_claims
        WHERE wallet_profiles.wallet = early_claims.wallet
          AND wallet_profiles.email IS NULL
          AND lower(early_claims.email) NOT IN (SELECT lower(email) FROM wallet_profiles WHERE email IS NOT NULL)
      `);
      const row = (await db.query<{ email: string }>("SELECT email FROM wallet_profiles WHERE wallet = $1", ["W9"])).rows[0];
      expect(row?.email).toBe("nine@garuda.markets");
    } finally {
      await db.close();
    }
  });
});

async function world(kind: "memory" | "pg") {
  const rig = makeRig();
  const alice = newWallet();
  const bob = newWallet();
  let profiles: WalletProfileStore;
  let social: SocialStore;
  let traders: TraderStore;
  let earlyStore: EarlyStore;
  let close = async () => {};
  if (kind === "pg") {
    const t = await createTestDb();
    profiles = new PgWalletProfileStore(t.db);
    social = new PgSocialStore(t.db);
    traders = new PgTraderStore(t.db);
    earlyStore = new PgEarlyStore(t.db);
    close = t.close;
  } else {
    profiles = new MemoryWalletProfileStore();
    social = new MemorySocialStore();
    traders = new InMemoryTraderStore();
    earlyStore = new InMemoryEarlyStore();
  }
  const early = new EarlyAccessService({
    store: earlyStore,
    enabled: false,
    priceUsd: 1,
    cluster: "devnet",
    metadataUri: "https://garuda.markets/early/metadata.json",
  });
  const auth = new AuthService({ domain: "garuda.test" });
  const app = buildApp({
    service: rig.svc,
    auth,
    traders,
    social: { store: social },
    walletProfiles: profiles,
    early,
    rateLimits: false,
    corsOrigins: ["https://garuda.markets"],
  });
  const tokens = { alice: await signIn(app, alice), bob: await signIn(app, bob) };
  return { app, alice, bob, tokens, earlyStore, close };
}

for (const kind of ["memory", "pg"] as const) {
  describe(`wallet profile email API (${kind})`, () => {
    it("requires a session, saves a lowercased email, and persists dismissal", async () => {
      const w = await world(kind);
      try {
        expect((await w.app.inject({ method: "GET", url: "/account/email" })).statusCode).toBe(401);
        expect((await w.app.inject({ method: "PUT", url: "/account/email", payload: { email: "a@garuda.markets" } })).statusCode).toBe(401);
        expect((await w.app.inject({ method: "POST", url: "/account/email/dismiss" })).statusCode).toBe(401);

        const empty = await w.app.inject({ method: "GET", url: "/account/email", headers: bearer(w.tokens.alice) });
        expect(empty.statusCode).toBe(200);
        expect(empty.json()).toEqual({ email: null, promptDismissed: false, emailUpdatedAt: null });

        const bad = await w.app.inject({ method: "PUT", url: "/account/email", headers: bearer(w.tokens.alice), payload: { email: "not-an-email" } });
        expect(bad.statusCode).toBe(400);
        expect(bad.json().error).toBe("invalid_email");

        const saved = await w.app.inject({ method: "PUT", url: "/account/email", headers: bearer(w.tokens.alice), payload: { email: "  Alice@Garuda.Markets " } });
        expect(saved.statusCode).toBe(200);
        expect(saved.json().email).toBe("alice@garuda.markets");

        const updated = await w.app.inject({ method: "PUT", url: "/account/email", headers: bearer(w.tokens.alice), payload: { email: "alice2@garuda.markets" } });
        expect(updated.json().email).toBe("alice2@garuda.markets");

        const taken = await w.app.inject({ method: "PUT", url: "/account/email", headers: bearer(w.tokens.bob), payload: { email: "ALICE2@garuda.markets" } });
        expect(taken.statusCode).toBe(409);
        expect(taken.json().error).toBe("email_taken");
        expect(taken.json().message).toMatch(/already tied/i);

        const dismissed = await w.app.inject({ method: "POST", url: "/account/email/dismiss", headers: bearer(w.tokens.bob) });
        expect(dismissed.json()).toMatchObject({ email: null, promptDismissed: true });
        const again = await w.app.inject({ method: "GET", url: "/account/email", headers: bearer(w.tokens.bob) });
        expect(again.json().promptDismissed).toBe(true);

        const cleared = await w.app.inject({ method: "PUT", url: "/account/email", headers: bearer(w.tokens.alice), payload: { email: null } });
        expect(cleared.json().email).toBeNull();
      } finally {
        await w.close();
      }
    });

    it("answers the CORS preflight for PUT /account/email", async () => {
      const w = await world(kind);
      try {
        const pre = await w.app.inject({
          method: "OPTIONS",
          url: "/account/email",
          headers: { origin: "https://garuda.markets", "access-control-request-method": "PUT", "access-control-request-headers": "content-type,authorization" },
        });
        expect(pre.statusCode).toBe(204);
        expect(pre.headers["access-control-allow-origin"]).toBe("https://garuda.markets");
        expect(String(pre.headers["access-control-allow-methods"]).split(/,\s*/)).toContain("PUT");
        const other = await w.app.inject({ method: "OPTIONS", url: "/account/email", headers: { origin: "https://evil.example", "access-control-request-method": "PUT" } });
        expect(other.headers["access-control-allow-origin"]).toBeUndefined();
      } finally {
        await w.close();
      }
    });

    it("backfills from early_claims on read and never leaks email on public Social or leaderboard routes", async () => {
      const w = await world(kind);
      try {
        await w.earlyStore.insert({
          id: "claim-alice",
          wallet: w.alice.address,
          email: "claim-alice@garuda.markets",
          status: "waitlist",
          createdAt: 1,
          updatedAt: 1,
        });
        const me = await w.app.inject({ method: "GET", url: "/account/email", headers: bearer(w.tokens.alice) });
        expect(me.json().email).toBe("claim-alice@garuda.markets");

        await w.app.inject({ method: "POST", url: "/social/me", headers: bearer(w.tokens.alice), payload: { handle: "alicefox", displayName: "Alice" } });
        await w.app.inject({ method: "PUT", url: "/account/email", headers: bearer(w.tokens.alice), payload: { email: "secret-alice@garuda.markets" } });

        const publicPaths = [
          "/social/me",
          "/social/feed",
          "/social/profiles/alicefox",
          "/social/profiles/alicefox/posts",
          "/social/search?q=alice",
          "/leaderboard",
        ];
        for (const url of publicPaths) {
          const headers = url === "/social/me" ? bearer(w.tokens.alice) : undefined;
          const res = await w.app.inject({ method: "GET", url, headers });
          expect(res.statusCode).toBe(200);
          const body = res.body;
          expect(body).not.toMatch(/secret-alice@garuda\.markets/);
          expect(body).not.toMatch(/claim-alice@garuda\.markets/);
          expect(JSON.stringify(res.json())).not.toMatch(/"email"/);
        }

        const owner = await w.app.inject({ method: "GET", url: "/account/email", headers: bearer(w.tokens.alice) });
        expect(owner.json().email).toBe("secret-alice@garuda.markets");
        const other = await w.app.inject({ method: "GET", url: "/account/email", headers: bearer(w.tokens.bob) });
        expect(other.json().email).toBeNull();
      } finally {
        await w.close();
      }
    });
  });
}
