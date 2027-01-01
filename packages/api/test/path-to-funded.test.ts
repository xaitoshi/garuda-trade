import { describe, expect, it } from "vitest";
import { FakeKnights } from "@garuda/chain";
import { DEFAULT_PAYOUT_POLICY } from "@garuda/risk-engine";
import { ServiceError, buildApp } from "../src/index.js";
import type { FundedLivePort } from "../src/funded-live-port.js";
import { DAY, makeRig, passEvaluation, type Rig } from "./helpers.js";
import { WALLET_A, makePayoutRig } from "./payout-helpers.js";

const A = "WalletA1111111111111111111111111111111111111";
const ADMIN = "admin-token-for-tests-0123456789abcdef";

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "ok";
  } catch (e) {
    if (e instanceof ServiceError) return `${e.status}:${e.code}`;
    throw e;
  }
}

/** One closed round trip in SOL on the current day. `move` sets the size of the win (or loss). */
async function roundTrip(rig: Rig, id: string, move: number, size?: number) {
  const start = (await rig.svc.getState(id, { refresh: false })).account.startingBalance;
  const sz = size ?? Math.round((start * 2400) / 25_000);
  const b = await rig.svc.placeOrder(id, { symbol: "SOL", side: "buy", size: sz, type: "market" });
  if (!b.accepted) throw new Error(`buy rejected: ${b.reason}`);
  rig.market.setMove("SOL", move);
  const s = await rig.svc.placeOrder(id, { symbol: "SOL", side: "sell", size: sz, type: "market", reduceOnly: true });
  rig.market.setMove("SOL", 0);
  if (!s.accepted) throw new Error(`sell rejected: ${s.reason}`);
  return s.state;
}

describe("Path to Funded: the four pass requirements (service)", () => {
  it("rule 1 + 2: +10% of OPEN profit does not pass and the position is NOT auto-closed", async () => {
    const r = makeRig();
    const c = await r.svc.create({ tier: "knight" });
    await r.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 960, type: "market" });
    r.market.setMove("SOL", 0.014);
    const st = await r.svc.tick(c.id);
    expect(st.account.equity).toBeGreaterThan(11_000);
    expect(st.status).toBe("active");
    expect(st.positions).toHaveLength(1);
    expect(st.pathToFunded).toMatchObject({ targetMet: false, flat: false, openPositions: 1, next: "trade" });
  });

  it("rule 3: the closed target on day one is not enough; three trading days are", async () => {
    const r = makeRig();
    const c = await r.svc.create({ tier: "knight" });
    // day 1: a big closed win already above +10%
    let st = await roundTrip(r, c.id, 0.016);
    expect(st.account.balance).toBeGreaterThan(11_000);
    expect(st.status).toBe("active");
    expect(st.pathToFunded).toMatchObject({ targetMet: true, flat: true, tradingDays: 1, daysMet: false, next: "trade" });
    // days 2 and 3 (non-consecutive is fine): comparable wins so the best-day rule also holds
    r.clock.t += DAY;
    st = await roundTrip(r, c.id, 0.016);
    expect(st.status).toBe("active");
    expect(st.pathToFunded!.tradingDays).toBe(2);
    r.clock.t += 3 * DAY;
    st = await roundTrip(r, c.id, 0.016);
    expect(st.pathToFunded!.tradingDays).toBe(3);
    expect(st.status).toBe("passed");
  });

  it("rule 4: one lucky day blocks the pass (soft gate, never a breach) until later days spread the profit", async () => {
    const r = makeRig();
    const c = await r.svc.create({ tier: "knight" });
    let st = await roundTrip(r, c.id, 0.016); // big day
    for (let d = 0; d < 2; d++) {
      r.clock.t += DAY;
      st = await roundTrip(r, c.id, 0.002); // small days
    }
    expect(st.pathToFunded).toMatchObject({ targetMet: true, flat: true, daysMet: true });
    expect(st.pathToFunded!.bestDay.ok).toBe(false);
    expect(st.pathToFunded!.bestDay.share!).toBeGreaterThan(0.5);
    expect(st.status).toBe("active"); // not wounded, not passed: keep trading
    for (let d = 0; d < 10 && st.status === "active"; d++) {
      r.clock.t += DAY;
      st = await roundTrip(r, c.id, 0.008);
    }
    expect(st.status).toBe("passed");
    expect(st.pathToFunded!.bestDay.share!).toBeLessThanOrEqual(0.5);
  });

  it("a loss can still breach while the soft gates are unmet (limits stay on equity)", async () => {
    const r = makeRig();
    const c = await r.svc.create({ tier: "knight" });
    await roundTrip(r, c.id, 0.016);
    await r.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 960, type: "market" });
    r.market.setMove("SOL", -0.08);
    const st = await r.svc.tick(c.id);
    expect(st.status).toBe("wounded");
  });
});

describe("Path to Funded: claim and risk review (no identity check)", () => {
  const manual = () => {
    const knights = new FakeKnights();
    const rig = makeRig({ knights, enforceGating: true, fundedReview: "manual" });
    return { ...rig, knights };
  };

  it("cannot claim before every rule is met", async () => {
    const r = manual();
    const c = await r.svc.create({ tier: "squire", wallet: A });
    expect(await code(r.svc.claimFunded(c.id, { actorWallet: A }))).toBe("409:not_eligible");
  });

  it("claim goes straight to risk review, then funded on approval; the pass never promotes the knight; the funded account opens at Lv.1 of its tier on the same knight", async () => {
    const r = manual();
    const c = await r.svc.create({ tier: "squire", wallet: A });
    const passed = await passEvaluation(r, c.id);
    expect(passed.pathToFunded).toMatchObject({ eligible: true, next: "claim" });
    // passed (rules 1 to 4 met): a win, no promotion, unlocked until the funded account opens
    expect(await r.knights.get(c.knightId!)).toMatchObject({ tier: "squire", level: 1, wins: 1, frozen: false });
    // no direct door to a funded account
    expect(await code(r.svc.create({ tier: "squire", stage: "funded", wallet: A, knightAsset: c.knightId }))).toBe("403:claim_required");

    let st = await r.svc.claimFunded(c.id, { actorWallet: A });
    expect(st.pathToFunded).toMatchObject({ next: "under_review", claim: { status: "under_review" } });
    expect(st.pathToFunded!.claim).not.toHaveProperty("kyc");
    expect(st.pathToFunded!.next).not.toBe("verify_identity");
    // idempotent
    expect((await r.svc.claimFunded(c.id, { actorWallet: A })).pathToFunded!.claim!.claimedAt).toBe(st.pathToFunded!.claim!.claimedAt);
    expect((await r.svc.listClaims("under_review")).map((x) => x.challengeId)).toEqual([c.id]);
    await r.svc.setReviewSettings({ minReviewHours: 0 });

    st = await r.svc.reviewClaim(c.id, { decision: "approve", actor: "ops" });
    expect(st.pathToFunded).toMatchObject({ next: "funded", claim: { status: "approved" } });
    const fundedId = st.pathToFunded!.claim!.fundedId!;
    const f = await r.svc.getState(fundedId, { refresh: false });
    // challenge profit is never carried over: the funded account starts at the same starting balance, no target
    expect(f).toMatchObject({ stage: "funded", status: "active", knightId: c.knightId, wallet: A, pathToFunded: null });
    expect(f.account.balance).toBe(5_000);
    expect(f.risk.targetEquity).toBeNull();
    expect(f.simulated).toBe(true);
    expect(await r.knights.get(c.knightId!)).toMatchObject({ status: "funded", frozen: true, tier: "squire", level: 1 });
  });

  it("a stored kyc_pending claim is already in the review queue and can be approved", async () => {
    const r = manual();
    const c = await r.svc.create({ tier: "squire", wallet: A });
    await passEvaluation(r, c.id);
    await r.svc.claimFunded(c.id, { actorWallet: A });
    const stored = await r.svc.store.get(c.id);
    stored!.claim!.status = "kyc_pending" as "under_review";
    await r.svc.store.save(stored!);
    const listed = await r.svc.listClaims("under_review");
    expect(listed.map((x) => x.challengeId)).toEqual([c.id]);
    expect(listed[0]!.claim.status).toBe("under_review");
    expect(listed[0]!.wallet).not.toBe(A);
    await r.svc.setReviewSettings({ minReviewHours: 0 });
    const st = await r.svc.reviewClaim(c.id, { decision: "approve", actor: "ops" });
    expect(st.pathToFunded!.claim!.status).toBe("approved");
  });

  it("review rejection ends the claim", async () => {
    const r = manual();
    const c1 = await r.svc.create({ tier: "squire", wallet: A });
    await passEvaluation(r, c1.id);
    await r.svc.claimFunded(c1.id, { actorWallet: A });
    const st1 = await r.svc.reviewClaim(c1.id, { decision: "reject", reason: "hedged across accounts" });
    expect(st1.pathToFunded).toMatchObject({ next: "rejected", claim: { status: "rejected", reason: "hedged across accounts" } });
    expect(await code(r.svc.claimFunded(c1.id, { actorWallet: A }))).toBe("409:claim_rejected");
    expect((await r.svc.list({ wallet: A })).filter((x) => x.stage === "funded")).toHaveLength(0);
  });

  it("only the knight holder can claim", async () => {
    const r = manual();
    const c = await r.svc.create({ tier: "squire", wallet: A });
    await passEvaluation(r, c.id);
    expect(await code(r.svc.claimFunded(c.id, { actorWallet: "WalletB1111111111111111111111111111111111111" }))).toBe("403:not_knight_owner");
  });

  it("an account funded before Path to Funded is recorded on claim, never opened twice", async () => {
    const knights = new FakeKnights();
    const r = makeRig({ knights, enforceGating: true });
    const c = await r.svc.create({ tier: "squire", wallet: A });
    await passEvaluation(r, c.id);
    const old = await r.svc.create({ tier: "squire", stage: "funded", wallet: A, knightAsset: c.knightId }); // the pre v1.1 door
    const st = await r.svc.claimFunded(c.id, { actorWallet: A });
    expect(st.pathToFunded).toMatchObject({ next: "funded", claim: { status: "approved", fundedId: old.id, reviewedBy: "legacy" } });
    expect((await r.svc.list({ wallet: A })).filter((x) => x.stage === "funded")).toHaveLength(1);
  });

  it("auto modes (dev, tests) open the funded account on claim", async () => {
    const r = makeRig();
    const c = await r.svc.create({ tier: "knight", wallet: A });
    await passEvaluation(r, c.id);
    const st = await r.svc.claimFunded(c.id);
    expect(st.pathToFunded).toMatchObject({ next: "under_review", claim: { status: "under_review" } });
    expect(st.pathToFunded!.claim).not.toHaveProperty("kyc");
    expect(st.pathToFunded!.claim?.reviewedBy).toBeUndefined();
  });
});

describe("Path to Funded over HTTP", () => {
  it("POST /challenges/:id/claim lands in the admin review queue; approve opens a simulated funded account and reject records a reason", async () => {
    const assigned: { challengeId: string; accountSizeUsd: number }[] = [];
    const fundedPort: FundedLivePort = {
      mode: "disabled",
      healthLabel: () => "disabled",
      halted: () => false,
      submit: async () => ({ ok: false, reason: "funded_live_disabled" }),
      recordDryRun: async () => undefined,
      notePnl: async () => undefined,
      publicFills: async () => [],
      status: async () => ({ mode: "disabled", halted: false, markets: [], dailyPnlUsd: 0, exposureUsd: 0, accounts: [] }),
      halt: async () => undefined,
      resume: async () => undefined,
      assign: async (input) => {
        assigned.push(input);
        return { subaccountIndex: assigned.length, status: "awaiting_funding" };
      },
    };
    const rig = makeRig({ fundedReview: "manual", fundedLive: () => fundedPort });
    const app = buildApp({ service: rig.svc, adminToken: ADMIN, rateLimits: false });
    const admin = { authorization: `Bearer ${ADMIN}` };
    const c = await rig.svc.create({ tier: "knight", wallet: A });
    expect((await app.inject({ method: "POST", url: `/challenges/${c.id}/claim` })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: "/challenges", payload: { tier: "knight", stage: "funded" } })).json().error ?? "").toBeDefined();
    await passEvaluation(rig, c.id);
    const cl = await app.inject({ method: "POST", url: `/challenges/${c.id}/claim` });
    expect(cl.statusCode).toBe(200);
    expect(cl.json().pathToFunded.claim.status).toBe("under_review");
    expect(cl.json().pathToFunded.next).toBe("under_review");
    expect(JSON.stringify(cl.json().pathToFunded)).not.toMatch(/kyc|verify_identity/i);
    expect((await app.inject({ method: "GET", url: "/admin/claims" })).statusCode).toBe(401);
    const queue = await app.inject({ method: "GET", url: "/admin/claims?status=under_review", headers: admin });
    expect(queue.json().claims).toHaveLength(1);
    const row = queue.json().claims[0];
    expect(row.tier).toBe("knight");
    expect(row.accountSize).toBe(10_000);
    expect(row.tradingDays).toBeGreaterThanOrEqual(3);
    expect(row.closedProfitPct).toBeGreaterThanOrEqual(0.1);
    expect(row.bestDayShare).toBeLessThanOrEqual(0.5);
    expect(row.wallet).not.toBe(A);
    expect(row.wallet).toMatch(/^.{4}….{4}$/);
    expect(JSON.stringify(row)).not.toContain(A);
    expect(row.claimedAt).toEqual(expect.any(Number));
    expect((await app.inject({ method: "POST", url: `/admin/claims/${c.id}/kyc`, headers: admin, payload: { decision: "approve" } })).statusCode).toBe(404);
    const rejected = await rig.svc.create({ tier: "squire", wallet: A });
    await passEvaluation(rig, rejected.id);
    await app.inject({ method: "POST", url: `/challenges/${rejected.id}/claim` });
    const no = await app.inject({ method: "POST", url: `/admin/claims/${rejected.id}/reject`, headers: admin, payload: {} });
    expect(no.statusCode).toBe(400);
    const denied = await app.inject({ method: "POST", url: `/admin/claims/${rejected.id}/reject`, headers: { ...admin, "x-admin-actor": "ops@garuda" }, payload: { reason: "hedged across accounts" } });
    expect(denied.statusCode).toBe(200);
    expect(denied.json().pathToFunded).toMatchObject({ next: "rejected", claim: { status: "rejected", reason: "hedged across accounts" } });
    await rig.svc.setReviewSettings({ minReviewHours: 0 });
    const ok = await app.inject({ method: "POST", url: `/admin/claims/${c.id}/approve`, headers: { ...admin, "x-admin-actor": "ops@garuda" } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().pathToFunded.claim).toMatchObject({ status: "approved", reviewedBy: "ops@garuda" });
    const funded = await rig.svc.getState(ok.json().pathToFunded.claim.fundedId, { refresh: false });
    expect(funded).toMatchObject({ stage: "funded", status: "active", simulated: true });
    expect(assigned).toEqual([{ challengeId: funded.id, accountSizeUsd: 10_000 }]);
    const history = (await app.inject({ method: "GET", url: "/admin/claims", headers: admin })).json().claims as { claim: { status: string } }[];
    expect(history.map((x) => x.claim.status).sort()).toEqual(["approved", "rejected"]);
    const rules = (await app.inject({ method: "GET", url: "/rules" })).json();
    expect(rules.pathToFunded).toMatchObject({ targetCounts: "closed_balance", mustBeFlat: true, minTradingDays: 3, bestDayMaxShare: 0.5, riskReview: "manual", payoutWaitingPeriodDays: 0 });
    expect(rules.pathToFunded.bestDayMaxShareByTier).toMatchObject({ pixel_knight: 1, squire: 0.5, knight: 0.5 });
    expect(rules.pathToFunded).not.toHaveProperty("kyc");
  });

  it("POST /challenges with stage funded is refused (403 claim_required) when the claim gate is on", async () => {
    const rig = makeRig({ fundedReview: "manual" });
    const app = buildApp({ service: rig.svc, rateLimits: false });
    const r = await app.inject({ method: "POST", url: "/challenges", payload: { tier: "knight", stage: "funded" } });
    expect(r.statusCode).toBe(403);
    expect(r.json()).toMatchObject({ error: "claim_required" });
  });

  it("devnet test USDC airdrop is admin-only, capped, and absent when checkout is off", async () => {
    const rig = makeRig();
    const off = buildApp({ service: rig.svc, adminToken: ADMIN, rateLimits: false });
    const headers = { authorization: `Bearer ${ADMIN}` };
    const wallet = "So11111111111111111111111111111111111111112";
    expect((await off.inject({ method: "POST", url: "/admin/devnet-usdc/airdrop", headers, payload: { wallet, amountUsd: 25 } })).statusCode).toBe(404);
    const calls: { wallet: string; amount: bigint }[] = [];
    const app = buildApp({
      service: rig.svc,
      adminToken: ADMIN,
      rateLimits: false,
      devnetFaucet: {
        mint: "TestMint1111111111111111111111111111111111",
        airdrop: async (w, amount) => {
          calls.push({ wallet: w, amount });
          return { tokenAccount: "ata" };
        },
      },
    });
    expect((await app.inject({ method: "POST", url: "/admin/devnet-usdc/airdrop", payload: { wallet, amountUsd: 25 } })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/admin/devnet-usdc/airdrop", headers, payload: { wallet, amountUsd: 20_000 } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/admin/devnet-usdc/airdrop", headers, payload: { wallet: "not-a-wallet", amountUsd: 25 } })).statusCode).toBe(400);
    const ok = await app.inject({ method: "POST", url: "/admin/devnet-usdc/airdrop", headers, payload: { wallet, amountUsd: 25 } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ cluster: "devnet", amountUsd: 25, tokenAccount: "ata", wallet });
    expect(calls[0]!.amount).toBe(25_000_000n);
    const boom = buildApp({
      service: rig.svc,
      adminToken: ADMIN,
      rateLimits: false,
      devnetFaucet: { mint: "m", airdrop: async () => { throw new Error("mint authority mismatch"); } },
    });
    const failed = await boom.inject({ method: "POST", url: "/admin/devnet-usdc/airdrop", headers, payload: { wallet, amountUsd: 10 } });
    expect(failed.statusCode).toBe(409);
    expect(failed.json().error).toBe("airdrop_failed");
  });
});

describe("rule 8: first payout on demand with the best-day rule (rulebook default 0.5)", () => {
  it("one profitable day is refused (best_day_rule); after more comparable days it is payable at once", async () => {
    const rig = makePayoutRig({ deps: { payoutPolicy: DEFAULT_PAYOUT_POLICY } });
    const f = await rig.svc.create({ tier: "knight", stage: "funded", wallet: WALLET_A });
    await roundTrip(rig, f.id, 0.01, 100);
    let q = await rig.svc.payoutQuote(f.id);
    expect(q).toMatchObject({ eligible: false, reason: "best_day_rule" });
    await expect(rig.payouts.request(f.id, { actorWallet: WALLET_A })).rejects.toMatchObject({ code: "payout_not_eligible" });
    rig.clock.t += DAY;
    await roundTrip(rig, f.id, 0.01, 100);
    rig.clock.t += DAY; // no waiting period beyond the rule itself
    await roundTrip(rig, f.id, 0.01, 100);
    q = await rig.svc.payoutQuote(f.id);
    expect(q.bestDay, JSON.stringify(q.bestDay)).toMatchObject({ ok: true });
    expect(q.eligible).toBe(true);
    const res = await rig.payouts.request(f.id, { actorWallet: WALLET_A });
    expect(res.status).toMatch(/approved|sending|submitted|paid/);
  });
});
