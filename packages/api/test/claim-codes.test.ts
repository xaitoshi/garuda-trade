import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { ClaimCodeService, InMemoryClaimStore, truncateWallet } from "../src/claim-codes.js";
import { makeRig } from "./helpers.js";

const WALLET = "So11111111111111111111111111111111111111112";
const OTHER = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

function setup() {
  const rig = makeRig({ requirePayment: true });
  const codes = new ClaimCodeService(new InMemoryClaimStore(), rig.svc, () => rig.clock.t);
  return { rig, codes };
}

describe("claim codes", () => {
  it("opens a Squire evaluation at $5,000 and refuses a second redeem", async () => {
    const { codes } = setup();
    const [code] = await codes.generate({ actor: "ops", label: "beta" });
    expect(code!.status).toBe("unused");
    const first = await codes.redeem(code!.code, WALLET, "Pip");
    expect(first.state).toMatchObject({ tier: "squire", stage: "evaluation", simulated: true });
    expect(first.state.account.startingBalance).toBe(5_000);
    expect(first.state.ceremonies[0]).toMatchObject({ kind: "unlock", toTier: "squire", toSize: 5_000 });
    expect(first.state.ceremonies[0]!.seenAt).toBeUndefined();
    await expect(codes.redeem(code!.code, WALLET)).rejects.toMatchObject({ code: "code_already_redeemed", status: 409 });
    await expect(codes.redeem(code!.code, OTHER)).rejects.toMatchObject({ code: "code_exhausted", status: 409 });
    const listed = await codes.list();
    expect(listed[0]!.status).toBe("claimed");
    expect(JSON.stringify(listed)).not.toContain(WALLET);
    expect(listed[0]!.claimers[0]!.wallet).toBe(truncateWallet(WALLET));
  });

  it("two parallel redeems of a single-use code produce one account", async () => {
    const { codes } = setup();
    const [code] = await codes.generate({ actor: "ops" });
    const results = await Promise.allSettled([codes.redeem(code!.code, WALLET), codes.redeem(code!.code, OTHER)]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const bad = results.filter((r) => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(bad).toHaveLength(1);
  });

  it("honours expiry, revoke, and max uses", async () => {
    const { rig, codes } = setup();
    const [expiring] = await codes.generate({ actor: "ops", expiresAt: rig.clock.t + 1_000 });
    rig.clock.t += 2_000;
    await expect(codes.redeem(expiring!.code, WALLET)).rejects.toMatchObject({ code: "code_expired" });
    const [live] = await codes.generate({ actor: "ops", maxUses: 2 });
    await codes.revoke(live!.code);
    await expect(codes.redeem(live!.code, WALLET)).rejects.toMatchObject({ code: "code_revoked" });
  });

  it("the admin HTTP routes are invisible without a token and export CSV without wallets", async () => {
    const { rig, codes } = setup();
    const [code] = await codes.generate({ actor: "ops" });
    await codes.redeem(code!.code, WALLET);
    const open = buildApp({ service: rig.svc, rateLimits: false });
    const hidden = await open.inject({ method: "POST", url: "/admin/claim-codes", payload: { count: 1 } });
    expect(hidden.statusCode).toBe(404);
    const app = buildApp({ service: rig.svc, claimCodes: codes, adminToken: "a".repeat(24), rateLimits: false });
    const denied = await app.inject({ method: "GET", url: "/admin/claim-codes" });
    expect(denied.statusCode).toBe(401);
    const csv = await app.inject({ method: "GET", url: "/admin/claim-codes.csv", headers: { authorization: `Bearer ${"a".repeat(24)}` } });
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain(code!.code);
    expect(csv.body).not.toContain(WALLET);
    const overview = await app.inject({ method: "GET", url: "/admin/overview", headers: { authorization: `Bearer ${"a".repeat(24)}` } });
    expect(overview.json().codes.claimed).toBe(1);
    expect(overview.json().accountsByTier.squire).toBe(1);
    expect(overview.json().fundedLive.mode).toBe("disabled");
  });

  it("GET /claim/lookup maps an unknown code to 404, not 500", async () => {
    const { rig, codes } = setup();
    const app = buildApp({ service: rig.svc, claimCodes: codes, rateLimits: false });
    const missing = await app.inject({ method: "GET", url: "/claim/lookup?code=NOTACODE" });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ error: "code_not_found" });
    const empty = await app.inject({ method: "GET", url: "/claim/lookup?code=" });
    expect(empty.statusCode).toBe(404);
    expect(empty.json().error).toBe("code_not_found");
    const [code] = await codes.generate({ actor: "ops" });
    const found = await app.inject({ method: "GET", url: `/claim/lookup?code=${code!.code}` });
    expect(found.statusCode).toBe(200);
    expect(found.json().code).toBe(code!.code);
  });
});
