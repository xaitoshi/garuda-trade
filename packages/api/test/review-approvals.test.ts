import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import type { FundedLivePort } from "../src/funded-live-port.js";
import { makeRig, passEvaluation } from "./helpers.js";

const W = "WalletA1111111111111111111111111111111111111";
const HOUR = 3_600_000;

describe("manual claim approval", () => {
  it("keeps a claim under review for the default 24 hours, then approves, and never auto-approves", async () => {
    const rig = makeRig({ fundedReview: "auto" });
    const c = await rig.svc.create({ tier: "squire", wallet: W });
    await passEvaluation(rig, c.id);
    const claimed = await rig.svc.claimFunded(c.id);
    expect(claimed.pathToFunded).toMatchObject({ next: "under_review", claim: { status: "under_review" } });
    expect(claimed.pathToFunded?.claim?.reviewedBy).toBeUndefined();
    await expect(rig.svc.reviewClaim(c.id, { decision: "approve", actor: "anthony" })).rejects.toMatchObject({ code: "review_period" });
    rig.clock.t += 24 * HOUR;
    const ok = await rig.svc.reviewClaim(c.id, { decision: "approve", actor: "anthony" });
    expect(ok.pathToFunded?.claim).toMatchObject({ status: "approved", reviewedBy: "anthony" });
  });

  it("stores a reject reason and shows it to the trader", async () => {
    const rig = makeRig({ fundedReview: "manual" });
    const c = await rig.svc.create({ tier: "squire", wallet: W });
    await passEvaluation(rig, c.id);
    await rig.svc.claimFunded(c.id);
    const denied = await rig.svc.reviewClaim(c.id, { decision: "reject", reason: "hedged across accounts", actor: "anthony" });
    expect(denied.pathToFunded).toMatchObject({ next: "rejected", claim: { status: "rejected", reason: "hedged across accounts" } });
  });

  it("a pause stops a new claim and still allows a decision on one already in review", async () => {
    const rig = makeRig({ fundedReview: "manual" });
    const first = await rig.svc.create({ tier: "squire", wallet: W });
    await passEvaluation(rig, first.id);
    await rig.svc.claimFunded(first.id);
    await rig.svc.setReviewSettings({ claimsPaused: true, reviewTargetText: "1–3 business days" });
    const second = await rig.svc.create({ tier: "knight", wallet: "WalletB1111111111111111111111111111111111111" });
    await passEvaluation(rig, second.id);
    await expect(rig.svc.claimFunded(second.id)).rejects.toMatchObject({ code: "claims_paused" });
    await rig.svc.setReviewSettings({ minReviewHours: 0 });
    const decided = await rig.svc.reviewClaim(first.id, { decision: "approve", actor: "anthony" });
    expect(decided.pathToFunded?.claim?.status).toBe("approved");
    const settings = await rig.svc.reviewSettings();
    expect(settings.claimsPaused).toBe(true);
    expect(settings.reviewTargetText).toBe("1–3 business days");
  });

  it("maps a live order before activation to the setup message", async () => {
    const port: FundedLivePort = {
      mode: "live",
      healthLabel: () => "live",
      halted: () => false,
      async submit() {
        return { ok: false, reason: "funded_not_activated" };
      },
      async recordDryRun() {},
      async notePnl() {},
      async publicFills() {
        return [];
      },
      async status() {
        return { mode: "live", halted: false, markets: ["SOL"], dailyPnlUsd: 0, exposureUsd: 0 };
      },
      async halt() {},
      async resume() {},
    };
    const rig = makeRig({ fundedLive: () => port });
    const funded = await rig.svc.create({ tier: "squire", stage: "funded", wallet: W });
    const res = await rig.svc.placeOrder(funded.id, { symbol: "SOL", side: "buy", size: 1, type: "market" });
    expect(res.accepted).toBe(false);
    expect(res.reason).toBe("funded_not_activated");
    expect(res.message).toBe("Your funded account is being set up");
  });
});

describe("review settings over HTTP", () => {
  it("requires the admin token", async () => {
    const { svc } = makeRig();
    const app = buildApp({ service: svc, adminToken: "admin-token-for-tests-0123456789abcdef", rateLimits: false });
    expect((await app.inject({ method: "GET", url: "/admin/review-settings" })).statusCode).toBe(401);
    const headers = { authorization: "Bearer admin-token-for-tests-0123456789abcdef" };
    const got = await app.inject({ method: "GET", url: "/admin/review-settings", headers });
    expect(got.json()).toMatchObject({ minReviewHours: 24, claimsPaused: false });
    const saved = await app.inject({ method: "POST", url: "/admin/review-settings", headers, payload: { minReviewHours: 48, claimsPaused: true } });
    expect(saved.json()).toMatchObject({ minReviewHours: 48, claimsPaused: true });
  });
});
