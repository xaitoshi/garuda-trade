import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { ClaimCodeService, InMemoryClaimStore } from "../src/claim-codes.js";
import { openedVia, statusLabel, matchesQuery, sortRows, type AdminAccountRow } from "../src/admin-accounts.js";
import { breach, makeRig, passEvaluation } from "./helpers.js";

const ADMIN = "a".repeat(24);
const headers = { authorization: `Bearer ${ADMIN}` };
const WALLET_A = "So11111111111111111111111111111111111111112";
const WALLET_B = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

async function seed() {
  const rig = makeRig({ requirePayment: true });
  const codes = new ClaimCodeService(new InMemoryClaimStore(), rig.svc, () => rig.clock.t);
  const [code] = await codes.generate({ actor: "ops" });
  const claimed = await codes.redeem(code!.code, WALLET_A, "Pip");
  const paid = await rig.svc.create({ tier: "knight", wallet: WALLET_B, knight: "Ember" }, { paid: { orderId: "o1", ref: "pay-1" } });
  await rig.svc.placeOrder(paid.id, { symbol: "SOL", side: "buy", size: 20, type: "market" });
  rig.clock.t += 60_000;
  const demo = await rig.svc.create({ tier: "demo", wallet: WALLET_A, knight: "Demo" });
  const failed = await rig.svc.create({ tier: "squire", wallet: WALLET_B, knight: "Gone" }, { paid: { orderId: "o2", ref: "pay-2" } });
  await breach(rig, failed.id);
  const app = buildApp({ service: rig.svc, claimCodes: codes, adminToken: ADMIN, rateLimits: false });
  return { rig, app, code: code!.code, claimedId: claimed.state.id, paidId: paid.id, demoId: demo.id, failedId: failed.id };
}

describe("admin accounts", () => {
  it("both routes need the admin token", async () => {
    const { app, paidId } = await seed();
    expect((await app.inject({ method: "GET", url: "/admin/accounts" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: `/admin/accounts/${paidId}` })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/admin/accounts", headers: { authorization: "Bearer wrong" } })).statusCode).toBe(401);
    // No admin token configured: the routes do not exist.
    const rig = makeRig();
    const open = buildApp({ service: rig.svc, rateLimits: false });
    expect((await open.inject({ method: "GET", url: "/admin/accounts" })).statusCode).toBe(404);
  });

  it("default list is non-demo live accounts; shortens wallets; shows how each was opened and its position count", async () => {
    const { app, code, claimedId, paidId, failedId, demoId } = await seed();
    const res = await app.inject({ method: "GET", url: "/admin/accounts", headers });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const ids = body.accounts.map((a: AdminAccountRow) => a.id);
    expect(ids).toContain(claimedId);
    expect(ids).toContain(paidId);
    expect(ids).not.toContain(failedId);
    expect(ids).not.toContain(demoId);
    expect(body.total).toBe(2);
    const claimed = body.accounts.find((a: AdminAccountRow) => a.id === claimedId);
    expect(claimed).toMatchObject({ openedVia: "claim_code", claimCode: code, tier: "squire", statusLabel: "Active", openPositions: 0, startBalance: 5000, lastTradeAt: null });
    const paid = body.accounts.find((a: AdminAccountRow) => a.id === paidId);
    expect(paid).toMatchObject({ openedVia: "paid", tier: "knight", openPositions: 1 });
    expect(paid.lastTradeAt).toBeGreaterThan(0);
    expect(paid.dailyUsedPct).toBeGreaterThanOrEqual(0);
    expect(paid.drawdownUsedPct).toBeGreaterThanOrEqual(0);
    expect(paid.dailyLimitUsd).toBeGreaterThan(0);
    expect(paid.drawdownLimitUsd).toBeGreaterThan(0);
    expect(paid.targetProgressPct).not.toBeNull();
    // Wallets are shortened, never full.
    expect(JSON.stringify(body)).not.toContain(WALLET_A);
    expect(JSON.stringify(body)).not.toContain(WALLET_B);
    expect(paid.wallet).toBe("Toke…Q5DA");
  });

  it("filters (stage/status/tier/scope), sorts and paginates", async () => {
    const { app, failedId, demoId, paidId } = await seed();
    const get = async (q: string) => (await app.inject({ method: "GET", url: `/admin/accounts?${q}`, headers })).json();
    expect((await get("status=wounded")).accounts.map((a: AdminAccountRow) => a.id)).toEqual([failedId]);
    expect((await get("status=wounded")).accounts[0].statusLabel).toBe("Failed");
    expect((await get("tier=demo")).accounts.map((a: AdminAccountRow) => a.id)).toEqual([demoId]);
    expect((await get("scope=all")).total).toBe(4);
    expect((await get("stage=funded")).total).toBe(0);
    const byEquity = await get("sort=equity&dir=asc&scope=all");
    const eq = byEquity.accounts.map((a: AdminAccountRow) => a.equity);
    expect(eq).toEqual([...eq].sort((x: number, y: number) => x - y));
    const sortPos = await get("sort=openPositions&dir=desc");
    expect(sortPos.accounts[0].id).toBe(paidId);
    const p1 = await get("scope=all&pageSize=3&page=1");
    const p2 = await get("scope=all&pageSize=3&page=2");
    expect(p1.accounts).toHaveLength(3);
    expect(p2.accounts).toHaveLength(1);
    expect(p1.total).toBe(4);
    expect(new Set([...p1.accounts, ...p2.accounts].map((a: AdminAccountRow) => a.id)).size).toBe(4);
    expect((await app.inject({ method: "GET", url: "/admin/accounts?sort=wallet", headers })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/admin/accounts?pageSize=1000", headers })).statusCode).toBe(400);
  });

  it("detail shows positions with mark and PnL, risk metrics and fills; unknown id is 404", async () => {
    const { app, paidId, failedId } = await seed();
    const res = await app.inject({ method: "GET", url: `/admin/accounts/${paidId}`, headers });
    expect(res.statusCode).toBe(200);
    const d = res.json();
    expect(d.account.id).toBe(paidId);
    expect(d.positions).toHaveLength(1);
    expect(d.positions[0]).toMatchObject({ symbol: "SOL", side: "long", size: 20 });
    expect(d.positions[0].markPrice).toBeGreaterThan(0);
    expect(d.positions[0].entryPrice).toBeGreaterThan(0);
    expect(typeof d.positions[0].unrealizedPnl).toBe("number");
    expect(d.positions[0].leverage).toBeGreaterThan(0);
    expect(d.risk.breachFloor).toBeLessThan(d.money.startingBalance);
    expect(d.recentFills).toHaveLength(1);
    expect(d.closedTrades).toHaveLength(0);
    expect(JSON.stringify(d)).not.toContain(WALLET_B);
    const failed = (await app.inject({ method: "GET", url: `/admin/accounts/${failedId}`, headers })).json();
    expect(failed.account.statusLabel).toBe("Failed");
    expect(failed.closedTrades.length).toBeGreaterThan(0);
    expect((await app.inject({ method: "GET", url: "/admin/accounts/nope", headers })).statusCode).toBe(404);
  });

  it("a funded account is labelled Funded and opened by graduation", async () => {
    const rig = makeRig();
    const ev = await rig.svc.create({ tier: "knight", wallet: WALLET_A, knight: "Lady" });
    await passEvaluation(rig, ev.id);
    await rig.svc.claimFunded(ev.id, { actorWallet: WALLET_A });
    await rig.svc.setReviewSettings({ minReviewHours: 0 });
    const st = await rig.svc.reviewClaim(ev.id, { decision: "approve", actor: "ops" });
    const fundedId = st.pathToFunded?.claim?.fundedId;
    expect(fundedId).toBeTruthy();
    const app = buildApp({ service: rig.svc, adminToken: ADMIN, rateLimits: false });
    const list = (await app.inject({ method: "GET", url: "/admin/accounts", headers })).json();
    const f = list.accounts.find((a: AdminAccountRow) => a.id === fundedId);
    expect(f).toMatchObject({ statusLabel: "Funded", openedVia: "graduation", stage: "funded" });
    expect(f.targetProgressPct).toBeNull();
    expect(list.accounts.find((a: AdminAccountRow) => a.id === ev.id)).toBeUndefined();
    expect((await app.inject({ method: "GET", url: "/admin/accounts?status=passed", headers })).json().accounts[0].statusLabel).toBe("Passed");
  });

  it("pure helpers", () => {
    expect(statusLabel({ stage: "funded", status: "active", lifecycle: "dormant" })).toBe("Dormant");
    expect(statusLabel({ stage: "funded", status: "active", lifecycle: "archived" })).toBe("Archived");
    expect(statusLabel({ stage: "funded", status: "wounded", lifecycle: "active" })).toBe("Failed");
    expect(openedVia({ tier: "demo", stage: "evaluation" })).toEqual({ openedVia: "demo" });
    expect(openedVia({ tier: "squire", stage: "evaluation", paymentRef: "claim:SQABC" })).toEqual({ openedVia: "claim_code", claimCode: "SQABC" });
    expect(openedVia({ tier: "squire", stage: "evaluation", reviveOf: "x" })).toEqual({ openedVia: "revive" });
    expect(matchesQuery({ id: "1", tier: "squire", stage: "funded", status: "active", lifecycle: "archived" }, {})).toBe(false);
    const rows = [{ id: "a", createdAt: 1, lastTradeAt: null }, { id: "b", createdAt: 2, lastTradeAt: 5 }, { id: "c", createdAt: 3, lastTradeAt: 9 }] as unknown as AdminAccountRow[];
    expect(sortRows(rows, "lastTradeAt", "desc").map((r) => r.id)).toEqual(["c", "b", "a"]);
    expect(sortRows(rows, "lastTradeAt", "asc").map((r) => r.id)).toEqual(["b", "c", "a"]);
  });
});
