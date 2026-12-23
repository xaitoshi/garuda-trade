import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { ClaimCodeService, InMemoryClaimStore } from "../src/claim-codes.js";
import { AuthService } from "../src/auth.js";
import { makeRig } from "./helpers.js";
import { bearer, newWallet, signIn } from "./http-helpers.js";

const WALLET = "So11111111111111111111111111111111111111112";
const OTHER = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const HOUR = 3_600_000;

function setup() {
  const rig = makeRig({ requirePayment: true });
  const store = new InMemoryClaimStore();
  const codes = new ClaimCodeService(store, rig.svc, () => rig.clock.t);
  const app = buildApp({ service: rig.svc, claimCodes: codes, rateLimits: false, now: () => rig.clock.t });
  const check = (code: string, wallet = WALLET, tier?: string) => app.inject({ method: "POST", url: "/claim/check", payload: { code, wallet, ...(tier ? { tier } : {}) } });
  const redeem = (code: string, wallet = WALLET, extra: Record<string, unknown> = {}) => app.inject({ method: "POST", url: "/claim/redeem", payload: { code, wallet, ...extra } });
  return { rig, store, codes, app, check, redeem };
}

describe("checkout claim code: POST /claim/check", () => {
  it("a valid code checks as valid at $0 and consumes nothing", async () => {
    const { codes, check, redeem } = setup();
    const [code] = await codes.generate({ actor: "ops" });
    const res = await check(code!.code.toLowerCase(), WALLET, "squire");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ code: code!.code, valid: true, tier: "squire", accountSize: 5_000, priceUsd: 0 });
    expect((await codes.list())[0]).toMatchObject({ uses: 0, status: "unused" });
    // still redeemable afterwards, and it opens a named Squire
    const r = await redeem(code!.code, WALLET, { knight: "Pip", tier: "squire" });
    expect(r.statusCode).toBe(201);
    expect(r.json().state).toMatchObject({ tier: "squire", stage: "evaluation", knight: "Pip" });
    expect(r.json().state.account.startingBalance).toBe(5_000);
  });

  it("an invalid or unknown code fails closed with 404", async () => {
    const { check } = setup();
    const res = await check("SQNOPE1234");
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: "code_not_found" });
    const blank = await check("---");
    expect(blank.statusCode).toBe(400);
    expect(blank.json()).toMatchObject({ error: "code_required" });
  });

  it("an expired code fails closed with 410", async () => {
    const { rig, codes, check, redeem } = setup();
    const [code] = await codes.generate({ actor: "ops", expiresAt: rig.clock.t + 1_000 });
    rig.clock.t += 2_000;
    const res = await check(code!.code);
    expect(res.statusCode).toBe(410);
    expect(res.json()).toMatchObject({ error: "code_expired" });
    expect((await redeem(code!.code)).statusCode).toBe(410);
  });

  it("a revoked code fails closed with 410", async () => {
    const { codes, check, redeem } = setup();
    const [code] = await codes.generate({ actor: "ops", maxUses: 3 });
    await codes.revoke(code!.code);
    const res = await check(code!.code);
    expect(res.statusCode).toBe(410);
    expect(res.json()).toMatchObject({ error: "code_revoked" });
    expect((await redeem(code!.code)).statusCode).toBe(410);
    expect((await codes.list())[0]!.uses).toBe(0);
  });

  it("a wallet that already redeemed gets 409, while another wallet on a used single-use code gets exhausted", async () => {
    const { codes, check, redeem } = setup();
    const [code] = await codes.generate({ actor: "ops" });
    expect((await redeem(code!.code, WALLET)).statusCode).toBe(201);
    const again = await check(code!.code, WALLET);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: "code_already_redeemed" });
    const other = await check(code!.code, OTHER);
    expect(other.statusCode).toBe(409);
    expect(other.json()).toMatchObject({ error: "code_exhausted" });
  });

  it("a multi-use code stays valid for a wallet that has not redeemed it", async () => {
    const { codes, check, redeem } = setup();
    const [code] = await codes.generate({ actor: "ops", maxUses: 2 });
    await redeem(code!.code, WALLET);
    expect((await check(code!.code, OTHER)).statusCode).toBe(200);
  });

  it("a non-Squire tier is refused on check and on redeem, and nothing is consumed", async () => {
    const { codes, check, redeem } = setup();
    const [code] = await codes.generate({ actor: "ops" });
    for (const tier of ["knight", "paladin", "ascended", "demo"]) {
      const c = await check(code!.code, WALLET, tier);
      expect(c.statusCode).toBe(400);
      expect(c.json()).toMatchObject({ error: "code_squire_only" });
      const r = await redeem(code!.code, WALLET, { tier });
      expect(r.statusCode).toBe(400);
      expect(r.json()).toMatchObject({ error: "code_squire_only" });
    }
    expect((await codes.list())[0]!.uses).toBe(0);
    // /claim sends no tier: unchanged
    expect((await redeem(code!.code, OTHER)).statusCode).toBe(201);
  });

  it("needs sign-in when auth is on, and uses the session wallet", async () => {
    const rig = makeRig({ requirePayment: true });
    const codes = new ClaimCodeService(new InMemoryClaimStore(), rig.svc, () => rig.clock.t);
    const app = buildApp({ service: rig.svc, claimCodes: codes, auth: new AuthService({ now: () => rig.clock.t, sessionTtlMs: 7 * 24 * HOUR }), rateLimits: false });
    const [code] = await codes.generate({ actor: "ops" });
    const anon = await app.inject({ method: "POST", url: "/claim/check", payload: { code: code!.code, wallet: WALLET } });
    expect(anon.statusCode).toBe(401);
    const w = newWallet();
    const token = await signIn(app, w);
    const ok = await app.inject({ method: "POST", url: "/claim/check", headers: bearer(token), payload: { code: code!.code, tier: "squire" } });
    expect(ok.statusCode).toBe(200);
    await app.inject({ method: "POST", url: "/claim/redeem", headers: bearer(token), payload: { code: code!.code } });
    const again = await app.inject({ method: "POST", url: "/claim/check", headers: bearer(token), payload: { code: code!.code } });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: "code_already_redeemed" });
  });

  it("shares the existing claim rate limit (8 per minute)", async () => {
    const { codes, check, redeem } = setup();
    const [code] = await codes.generate({ actor: "ops" });
    const statuses: number[] = [];
    for (let i = 0; i < 9; i++) statuses.push((await check(code!.code)).statusCode);
    expect(statuses.slice(0, 8).every((s) => s === 200)).toBe(true);
    expect(statuses[8]).toBe(429);
    // redeem draws on the same per-wallet bucket
    expect((await redeem(code!.code)).statusCode).toBe(429);
  });
});
