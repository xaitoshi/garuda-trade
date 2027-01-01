import { describe, expect, it } from "vitest";
import { createTestDb } from "@garuda/db";
import { AuthService, InMemoryAuthStore, MemoryReferralStore, PgAuthStore, PgReferralStore, ReferralService, buildApp } from "../src/index.js";
import { buildWalletRows, filterAndSort, listWallets } from "../src/admin-wallets.js";
import { bearer, newWallet, signIn } from "./http-helpers.js";
import { makeRig } from "./helpers.js";

const ADMIN = "wallet-directory-admin-token-24";
const admin = bearer(ADMIN);

async function seed() {
  const rig = makeRig();
  const referrals = new ReferralService({ store: new MemoryReferralStore(), now: () => rig.clock.t });
  const auth = new AuthService({ store: new InMemoryAuthStore(), domain: "garuda", now: () => rig.clock.t });
  const app = buildApp({ service: rig.svc, auth, referrals, adminToken: ADMIN, rateLimits: false, now: () => rig.clock.t });
  const [a, b, c, d, e] = [newWallet(), newWallet(), newWallet(), newWallet(), newWallet()];
  const t0 = rig.clock.t;

  // c: has an account but never signed in: seen from the account's creation time, the oldest of anyone's.
  const old = await rig.svc.create({ tier: "squire", wallet: c.address, knight: "Old" });
  rig.clock.t += 1_000;

  // a: two sign-ins, one live squire and one demo.
  const ta = await signIn(app, a);
  rig.clock.t += 60_000;
  await signIn(app, a);
  const squire = await rig.svc.create({ tier: "squire", wallet: a.address, knight: "Pip" });
  await rig.svc.create({ tier: "demo", wallet: a.address, knight: "Demo" });

  // b: one sign-in later than a's, with a custom referral code of their own.
  rig.clock.t += 60_000;
  const tb = await signIn(app, b);
  const claimed = await app.inject({ method: "POST", url: "/account/referral/code", headers: bearer(tb), payload: { code: "ALPHA1" } });
  expect(claimed.statusCode).toBe(200);

  // e signs in through b's link.
  rig.clock.t += 60_000;
  const te = await signIn(app, e);
  const bound = await app.inject({ method: "POST", url: "/account/referral/bind", headers: bearer(te), payload: { code: "ALPHA1" } });
  expect(bound.json().bound).toBe(true);
  return { rig, app, referrals, a, b, c, d, e, ta, tb, squire, old, t0 };
}

const list = async (app: Awaited<ReturnType<typeof seed>>["app"], qs = "") => {
  const res = await app.inject({ method: "GET", url: `/admin/wallets${qs}`, headers: admin });
  expect(res.statusCode).toBe(200);
  return res.json();
};

describe("admin wallet directory: list", () => {
  it("needs the admin token", async () => {
    const { app, a } = await seed();
    expect((await app.inject({ method: "GET", url: "/admin/wallets" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/admin/wallets", headers: { authorization: "Bearer nope" } })).statusCode).toBe(401);
    const post = { method: "POST" as const, url: `/admin/wallets/${a.address}/affiliate`, payload: { rateBps: 2000 } };
    expect((await app.inject(post)).statusCode).toBe(401);
    const rename = { method: "POST" as const, url: `/admin/wallets/${a.address}/referral-code`, payload: { code: "RENAME1" } };
    expect((await app.inject(rename)).statusCode).toBe(401);
    expect((await app.inject({ ...rename, headers: { authorization: "Bearer nope" } })).statusCode).toBe(401);
    // A signed-in trader's own session is not an admin session.
    const trader = await signIn(app, a);
    expect((await app.inject({ method: "GET", url: "/admin/wallets", headers: bearer(trader) })).statusCode).toBe(401);
    expect((await app.inject({ ...post, headers: bearer(trader) })).statusCode).toBe(401);
    expect((await app.inject({ ...rename, headers: bearer(trader) })).statusCode).toBe(401);
    // No admin token configured: the routes do not exist.
    const rig = makeRig();
    const open = buildApp({ service: rig.svc, referrals: new ReferralService(), rateLimits: false });
    expect((await open.inject({ method: "GET", url: "/admin/wallets" })).statusCode).toBe(404);
    expect((await open.inject(rename)).statusCode).toBe(404);
  });

  it("lists every wallet from sign-ins, accounts and referral codes with counts, newest sign-in first", async () => {
    const { app, a, b, c, d, e, squire, old, t0 } = await seed();
    const body = await list(app);
    expect(body.total).toBe(4);
    expect(body.page).toBe(1);
    expect(body.pageSize).toBe(25);
    expect(body.standardRateBps).toBe(1000);
    const addrs = body.wallets.map((w: { wallet: string }) => w.wallet);
    expect(addrs).toEqual([e.address, b.address, a.address, c.address]);
    expect(addrs).not.toContain(d.address);
    const row = (w: { address: string }) => body.wallets.find((r: { wallet: string }) => r.wallet === w.address);
    expect(row(a)).toMatchObject({ sessions: 2, accounts: 2, activeChallenges: 1, code: null, rateBps: null, referred: 0, firstSeen: t0 + 1_000, lastSeen: t0 + 61_000 });
    expect(row(a).accountIds).toContain(squire.id);
    expect(row(b)).toMatchObject({ sessions: 1, accounts: 0, activeChallenges: 0, code: "ALPHA1", rateBps: null, referred: 1 });
    expect(row(e)).toMatchObject({ sessions: 1, referred: 0, code: null });
    // c has an account and no sign-in: seen from the account's creation time.
    expect(row(c)).toMatchObject({ sessions: 0, accounts: 1, activeChallenges: 1, accountIds: [old.id] });
    expect(row(c).firstSeen).toBe(row(c).lastSeen);
    // The full address is returned, never a shortened one.
    expect(row(a).wallet).toBe(a.address);
  });

  it("searches by wallet substring and by referral code, case-insensitively, and filters affiliates", async () => {
    const { app, a, b } = await seed();
    const byWallet = await list(app, `?q=${a.address.slice(5, 14)}`);
    expect(byWallet.wallets.map((w: { wallet: string }) => w.wallet)).toEqual([a.address]);
    expect(byWallet.total).toBe(1);
    const byCode = await list(app, "?q=lpha");
    expect(byCode.wallets.map((w: { wallet: string }) => w.wallet)).toEqual([b.address]);
    expect((await list(app, "?q=alpha1")).total).toBe(1);
    expect((await list(app, "?q=zzzzzzzzzzzzzz")).wallets).toEqual([]);
    expect((await app.inject({ method: "POST", url: `/admin/wallets/${a.address}/affiliate`, headers: admin, payload: { rateBps: 2000 } })).statusCode).toBe(200);
    expect((await list(app, "?affiliate=yes")).wallets.map((w: { wallet: string }) => w.wallet)).toEqual([a.address]);
    expect((await list(app, "?affiliate=no")).total).toBe(3);
  });

  it("sorts and pages stably", async () => {
    const { app } = await seed();
    const p1 = await list(app, "?pageSize=3&page=1");
    const p2 = await list(app, "?pageSize=3&page=2");
    expect(p1.wallets).toHaveLength(3);
    expect(p2.wallets).toHaveLength(1);
    expect(p2.total).toBe(4);
    const all = [...p1.wallets, ...p2.wallets].map((w: { wallet: string }) => w.wallet);
    expect(new Set(all).size).toBe(4);
    const asc = await list(app, "?sort=lastSeen&dir=asc");
    expect(asc.wallets.map((w: { wallet: string }) => w.wallet)).toEqual((await list(app)).wallets.map((w: { wallet: string }) => w.wallet).reverse());
    const bySessions = await list(app, "?sort=sessions");
    expect(bySessions.wallets[0].sessions).toBe(2);
    const byRef = await list(app, "?sort=referred");
    expect(byRef.wallets[0].referred).toBe(1);
    expect((await app.inject({ method: "GET", url: "/admin/wallets?sort=bogus", headers: admin })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/admin/wallets?pageSize=1000", headers: admin })).statusCode).toBe(400);
  });
});

describe("admin wallet directory: make affiliate", () => {
  const make = (app: Awaited<ReturnType<typeof seed>>["app"], wallet: string, payload: unknown) =>
    app.inject({ method: "POST", url: `/admin/wallets/${wallet}/affiliate`, headers: admin, payload: payload as object });

  it("creates a random code when the wallet has none, and the rate shows in the list", async () => {
    const { app, a } = await seed();
    const res = await make(app, a.address, { rateBps: 2000 });
    expect(res.statusCode).toBe(200);
    const aff = res.json().affiliate;
    expect(aff).toMatchObject({ wallet: a.address, rateBps: 2000, codeCreated: true });
    expect(aff.code).toMatch(/^[A-Z0-9]{8}$/);
    const row = (await list(app, `?q=${a.address}`)).wallets[0];
    expect(row).toMatchObject({ code: aff.code, rateBps: 2000 });
    // The same code is what the trader sees in their own account menu.
    const dash = await app.inject({ method: "GET", url: "/admin/referrals", headers: admin });
    expect(dash.json().rates).toEqual([expect.objectContaining({ wallet: a.address, code: aff.code, rateBps: 2000 })]);
  });

  it("creates a custom code when asked, through claimCode's validation", async () => {
    const { app, a, d } = await seed();
    const res = await make(app, a.address, { rateBps: 1500, code: "  vip2026 " });
    expect(res.json().affiliate).toMatchObject({ code: "VIP2026", codeCreated: true, rateBps: 1500 });
    // A wallet that has never connected can still be made an affiliate by address.
    expect((await make(app, d.address, { rateBps: 1500 })).statusCode).toBe(200);
    const bad = await make(app, newWallet().address, { rateBps: 1500, code: "no!" });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe("bad_code");
  });

  it("refuses a code that someone else holds, and writes nothing", async () => {
    const { app, a, referrals } = await seed();
    const res = await make(app, a.address, { rateBps: 1500, code: "alpha1" });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("code_taken");
    expect(await referrals.store.getCodeByWallet(a.address)).toBeUndefined();
    expect(await referrals.store.getRate(a.address)).toBeUndefined();
  });

  it("renames an existing code, keeps the signup on that wallet, and search still finds the retired code", async () => {
    const { app, b } = await seed();
    const res = await app.inject({ method: "POST", url: `/admin/wallets/${b.address}/referral-code`, headers: admin, payload: { code: "beta99" } });
    expect(res.statusCode).toBe(200);
    expect(res.json().code).toMatchObject({ code: "BETA99", wallet: b.address, previousCode: "ALPHA1" });
    const row = (await list(app, `?q=${b.address}`)).wallets[0];
    expect(row).toMatchObject({ code: "BETA99", retiredCodes: ["ALPHA1"], referred: 1 });
    expect((await list(app, "?q=alpha1")).wallets.map((w: { wallet: string }) => w.wallet)).toEqual([b.address]);
    expect((await list(app, "?q=beta99")).total).toBe(1);
    // The old string no longer resolves, and it cannot be issued to someone else.
    const other = newWallet();
    expect((await app.inject({ method: "POST", url: "/admin/affiliates", headers: admin, payload: { query: "ALPHA1", rateBps: 2000 } })).statusCode).toBe(404);
    const taken = await app.inject({ method: "POST", url: `/admin/wallets/${other.address}/affiliate`, headers: admin, payload: { rateBps: 2000, code: "alpha1" } });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().error).toBe("code_retired");
    expect((await list(app, `?q=${b.address}`)).wallets[0]).toMatchObject({ code: "BETA99", referred: 1 });
  });

  it("keeps the existing code when the wallet already has one", async () => {
    const { app, b } = await seed();
    const res = await make(app, b.address, { rateBps: 1800 });
    expect(res.statusCode).toBe(200);
    expect(res.json().affiliate).toMatchObject({ code: "ALPHA1", codeCreated: false, rateBps: 1800 });
    // Passing the same code is fine. A different custom code is refused and nothing changes.
    expect((await make(app, b.address, { rateBps: 1900, code: "alpha1" })).json().affiliate).toMatchObject({ code: "ALPHA1", codeCreated: false, rateBps: 1900 });
    const clash = await make(app, b.address, { rateBps: 2500, code: "OTHER9" });
    expect(clash.statusCode).toBe(409);
    expect(clash.json().error).toBe("wallet_has_code");
    expect((await list(app, `?q=${b.address}`)).wallets[0]).toMatchObject({ code: "ALPHA1", rateBps: 1900 });
  });

  it("rejects a rate that is not above the standard rate, before creating a code", async () => {
    const { app, a, referrals } = await seed();
    for (const rateBps of [1000, 500, 0]) {
      const res = await make(app, a.address, { rateBps, code: "NEWONE" });
      expect(res.statusCode).toBe(400);
      expect(["rate_not_higher", "bad_rate"]).toContain(res.json().error);
    }
    expect((await make(app, a.address, { rateBps: 1000 })).json().error).toBe("rate_not_higher");
    expect((await make(app, a.address, { rateBps: 9000 })).json().error).toBe("bad_rate");
    expect((await make(app, a.address, { rateBps: 12.5 })).statusCode).toBe(400);
    expect(await referrals.store.getCodeByWallet(a.address)).toBeUndefined();
    expect(await referrals.store.getRate(a.address)).toBeUndefined();
    // Follows the configured standard rate.
    await referrals.setDefaultRate(1500);
    expect((await make(app, a.address, { rateBps: 1500 })).json().error).toBe("rate_not_higher");
    expect((await make(app, a.address, { rateBps: 1600 })).statusCode).toBe(200);
  });

  it("rejects a bad wallet and an unknown body", async () => {
    const { app, a } = await seed();
    expect((await make(app, "not-a-wallet", { rateBps: 2000 })).json().error).toBe("invalid_wallet");
    expect((await make(app, a.address, { rateBps: 2000, extra: 1 })).statusCode).toBe(400);
    expect((await make(app, a.address, {})).statusCode).toBe(400);
  });

  it("edit and revoke keep working through the existing routes, and the list follows", async () => {
    const { app, a } = await seed();
    const code = (await make(app, a.address, { rateBps: 2000 })).json().affiliate.code;
    const edited = await app.inject({ method: "POST", url: `/admin/affiliates/${a.address}/rate`, headers: admin, payload: { rateBps: 3000 } });
    expect(edited.statusCode).toBe(200);
    expect((await list(app, `?q=${a.address}`)).wallets[0]).toMatchObject({ code, rateBps: 3000 });
    const revoked = await app.inject({ method: "POST", url: `/admin/affiliates/${a.address}/revoke`, headers: admin, payload: {} });
    expect(revoked.statusCode).toBe(200);
    expect((await list(app, `?q=${a.address}`)).wallets[0]).toMatchObject({ code, rateBps: null });
    // Making them an affiliate again reuses the code.
    expect((await make(app, a.address, { rateBps: 2200 })).json().affiliate).toMatchObject({ code, codeCreated: false });
  });
});

describe("admin wallet directory: account page lookup", () => {
  it("finds the owner's row from an account id, and the account detail itself still shows only the short wallet", async () => {
    const { app, a, squire, old, c } = await seed();
    const mine = await list(app, `?account=${squire.id}`);
    expect(mine.total).toBe(1);
    expect(mine.wallets[0]).toMatchObject({ wallet: a.address, accounts: 2 });
    expect((await list(app, `?account=${old.id}`)).wallets[0].wallet).toBe(c.address);
    expect((await list(app, `?wallet=${a.address}`)).total).toBe(1);
    expect((await app.inject({ method: "GET", url: "/admin/wallets?account=ch_nope", headers: admin })).statusCode).toBe(404);
    const detail = await app.inject({ method: "GET", url: `/admin/accounts/${squire.id}`, headers: admin });
    expect(detail.body).not.toContain(a.address);
  });
});

describe("wallet row builder", () => {
  const base = { sessions: [], accounts: [], codes: [], rates: [], referred: new Map<string, number>(), standardRateBps: 1000 };

  it("joins referral-only wallets and sorts wallets with no last seen last", () => {
    const rows = buildWalletRows({
      ...base,
      sessions: [{ wallet: "W1", firstSeen: 10, lastSeen: 50, sessions: 3 }],
      codes: [{ code: "ONLY1234", wallet: "W2", createdAt: 5 }],
      rates: [{ wallet: "W3", rateBps: 2000 }],
    });
    expect(rows.map((r) => r.wallet).sort()).toEqual(["W1", "W2", "W3"]);
    expect(filterAndSort(rows, {}).map((r) => r.wallet)).toEqual(["W1", "W2", "W3"]);
    expect(filterAndSort(rows, { dir: "asc" }).map((r) => r.wallet)).toEqual(["W1", "W2", "W3"]);
    expect(rows.find((r) => r.wallet === "W2")).toMatchObject({ firstSeen: null, lastSeen: null, code: "ONLY1234", sessions: 0 });
  });

  it("merges sign-in and account times and caps the account ids, newest first", () => {
    const accounts = Array.from({ length: 25 }, (_, i) => ({ id: `acc${i}`, wallet: "W1", tier: "squire" as const, stage: "evaluation" as const, status: "active" as const, lifecycle: "active" as const, createdAt: 100 + i }));
    const [row] = buildWalletRows({ ...base, sessions: [{ wallet: "W1", firstSeen: 200, lastSeen: 300, sessions: 1 }], accounts });
    expect(row).toMatchObject({ accounts: 25, activeChallenges: 25, firstSeen: 100, lastSeen: 300 });
    expect(row!.accountIds).toHaveLength(20);
    expect(row!.accountIds[0]).toBe("acc24");
  });

  it("counts only live non-demo evaluations as active challenges", () => {
    const mk = (id: string, tier: "squire" | "demo", stage: "evaluation" | "funded", status: "active" | "passed" | "wounded", lifecycle: "active" | "archived") => ({ id, wallet: "W1", tier, stage, status, lifecycle, createdAt: 1 });
    const [row] = buildWalletRows({
      ...base,
      accounts: [mk("1", "squire", "evaluation", "active", "active"), mk("2", "demo", "evaluation", "active", "active"), mk("3", "squire", "evaluation", "wounded", "active"), mk("4", "squire", "funded", "active", "active"), mk("5", "squire", "evaluation", "active", "archived")],
    });
    expect(row).toMatchObject({ accounts: 5, activeChallenges: 1 });
    expect(listWallets({ ...base, accounts: [mk("1", "squire", "evaluation", "active", "active")] }, { q: "w1" }).total).toBe(1);
  });
});

describe("admin wallet directory: Postgres stores", () => {
  it("groups sign-ins per wallet and lists referral codes and referred counts", async () => {
    const t = await createTestDb();
    try {
      const rig = makeRig();
      const referrals = new ReferralService({ store: new PgReferralStore(t.db), now: () => rig.clock.t });
      const auth = new AuthService({ store: new PgAuthStore(t.db), domain: "garuda", now: () => rig.clock.t });
      const app = buildApp({ service: rig.svc, auth, referrals, adminToken: ADMIN, rateLimits: false, now: () => rig.clock.t });
      const [a, b] = [newWallet(), newWallet()];
      const t0 = rig.clock.t;
      const ta = await signIn(app, a);
      rig.clock.t += 5_000;
      await signIn(app, a);
      rig.clock.t += 5_000;
      const tb = await signIn(app, b);
      await app.inject({ method: "POST", url: "/account/referral/code", headers: bearer(ta), payload: { code: "PGCODE" } });
      await app.inject({ method: "POST", url: "/account/referral/bind", headers: bearer(tb), payload: { code: "PGCODE" } });
      const res = await app.inject({ method: "POST", url: `/admin/wallets/${a.address}/affiliate`, headers: admin, payload: { rateBps: 2000 } });
      expect(res.json().affiliate).toMatchObject({ code: "PGCODE", codeCreated: false, rateBps: 2000 });
      const body = (await app.inject({ method: "GET", url: "/admin/wallets", headers: admin })).json();
      expect(body.total).toBe(2);
      expect(body.wallets[0]).toMatchObject({ wallet: b.address, sessions: 1, lastSeen: t0 + 10_000, code: null, rateBps: null });
      expect(body.wallets[1]).toMatchObject({ wallet: a.address, sessions: 2, firstSeen: t0, lastSeen: t0 + 5_000, code: "PGCODE", rateBps: 2000, referred: 1 });
      expect((await app.inject({ method: "GET", url: "/admin/wallets?q=pgco", headers: admin })).json().total).toBe(1);
    } finally {
      await t.close();
    }
  });
});
