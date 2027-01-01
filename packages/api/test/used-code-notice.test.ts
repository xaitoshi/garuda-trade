import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { ClaimCodeService, InMemoryClaimStore } from "../src/claim-codes.js";
import { FakeUsdc } from "@garuda/chain";
import { InMemoryOrderStore, PaymentRequiredProvider, PurchaseService } from "../src/index.js";
import { makeRig } from "./helpers.js";

/** docs/prd/used-code-notice.md: code failures carry a distinct reason for the checkout notice. */

const WALLET = "So11111111111111111111111111111111111111112";
const OTHER = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const THIRD = "SysvarC1ock11111111111111111111111111111111";
const HOUR = 3_600_000;

function setup() {
  const usdc = new FakeUsdc();
  const rig = makeRig({ requirePayment: true, payments: new PaymentRequiredProvider() });
  const now = () => rig.clock.t;
  const codes = new ClaimCodeService(new InMemoryClaimStore(), rig.svc, now);
  const purchases = new PurchaseService({ service: rig.svc, usdc, store: new InMemoryOrderStore(), now, claimCodes: codes });
  const app = buildApp({ service: rig.svc, claimCodes: codes, purchases, rateLimits: false, now });
  const check = (code: string, wallet = WALLET, tier = "squire") => app.inject({ method: "POST", url: "/claim/check", payload: { code, wallet, tier } });
  const redeem = (code: string, wallet = WALLET) => app.inject({ method: "POST", url: "/claim/redeem", payload: { code, wallet, tier: "squire" } });
  const quote = (wallet: string, code: string) => app.inject({ method: "POST", url: "/purchases/challenge", payload: { wallet, tier: "squire", code } });
  return { rig, codes, app, check, redeem, quote };
}

const dashed = (c: string) => c.slice(0, 6) + "-" + c.slice(6).toLowerCase();

describe("used-code notice: reason on code failures", () => {
  it("a single-use free Squire code used by someone else: reason used (also typed with a dash)", async () => {
    const { codes, check, redeem } = setup();
    const [c] = await codes.generate({ actor: "ops" });
    expect((await redeem(c!.code, OTHER)).statusCode).toBe(201);
    const res = await check(dashed(c!.code), WALLET);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: "code_exhausted", reason: "used" });
  });

  it("the wallet that redeemed a free Squire code: reason already_used_by_wallet", async () => {
    const { codes, check, redeem } = setup();
    const [c] = await codes.generate({ actor: "ops" });
    await redeem(c!.code, WALLET);
    const res = await check(c!.code, WALLET);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: "code_already_redeemed", reason: "already_used_by_wallet" });
    const again = await redeem(c!.code, WALLET);
    expect(again.json()).toMatchObject({ error: "code_already_redeemed", reason: "already_used_by_wallet" });
  });

  it("a multi-use code that ran out: reason exhausted", async () => {
    const { codes, check, redeem } = setup();
    const [c] = await codes.generate({ actor: "ops", maxUses: 2 });
    await redeem(c!.code, OTHER);
    await redeem(c!.code, THIRD);
    const res = await check(c!.code, WALLET);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: "code_exhausted", reason: "exhausted" });
  });

  it("expired, revoked and unknown codes: reasons expired, revoked, invalid", async () => {
    const { rig, codes, check } = setup();
    const [exp] = await codes.generate({ actor: "ops", expiresAt: rig.clock.t + HOUR });
    rig.clock.t += 2 * HOUR;
    expect((await check(exp!.code)).json()).toMatchObject({ error: "code_expired", reason: "expired" });
    const [rev] = await codes.generate({ actor: "ops" });
    await codes.revoke(rev!.code);
    expect((await check(rev!.code)).json()).toMatchObject({ error: "code_revoked", reason: "revoked" });
    const bad = await check("SQ-NOPE1234");
    expect(bad.statusCode).toBe(404);
    expect(bad.json()).toMatchObject({ error: "code_not_found", reason: "invalid" });
    const look = await setup().app.inject({ method: "GET", url: "/claim/lookup?code=SQNOPE1234" });
    expect(look.json()).toMatchObject({ reason: "invalid" });
  });

  it("discount codes: used, exhausted and already used by this wallet, on check and on the quote", async () => {
    const s = setup();
    const [single] = await s.codes.generate({ actor: "ops", kind: "pct_off", value: 10 });
    expect((await s.quote(OTHER, single!.code)).statusCode).toBe(201);
    // the live reservation by OTHER counts as a use, so the single-use code is taken
    expect((await s.check(dashed(single!.code), WALLET)).json()).toMatchObject({ error: "code_exhausted", reason: "used" });
    expect((await s.quote(WALLET, single!.code)).json()).toMatchObject({ error: "code_exhausted", reason: "used" });

    const [multi] = await s.codes.generate({ actor: "ops", kind: "usd_off", value: 5, maxUses: 1 + 1 });
    await s.quote(OTHER, multi!.code);
    await s.quote(THIRD, multi!.code);
    expect((await s.check(multi!.code, WALLET)).json()).toMatchObject({ error: "code_exhausted", reason: "exhausted" });
  });

  it("a valid code still checks fine and carries no reason", async () => {
    const { codes, check } = setup();
    const [c] = await codes.generate({ actor: "ops" });
    const res = await check(dashed(c!.code));
    expect(res.statusCode).toBe(200);
    expect(res.json().reason).toBeUndefined();
  });
});
