/**
 * Seeds a fake approvals desk and serves it for a screenshot. Dev only. No mainnet.
 * Usage: tsx scripts/admin-approvals-shot.ts
 */
import { ClaimCodeService, InMemoryClaimStore, buildApp } from "@garuda/api";
import { FundedLiveRouter, InMemoryFundedLiveStore, MockFundedVenue, fundedLiveConfigFromEnv } from "@garuda/router";
import { makeRig, passEvaluation } from "../packages/api/test/helpers.ts";

const TOKEN = "admin-token-for-tests-0123456789abcdef";
const DAY = 86_400_000;

const venue = new MockFundedVenue();
const fundedLive = new FundedLiveRouter({
  config: fundedLiveConfigFromEnv({
    FUNDED_LIVE_ROUTING: "true",
    FUNDED_LIVE_DRY_RUN: "false",
    FUNDED_LIVE_API_URL: "https://perp-api.devnet.phoenix.trade",
    FUNDED_FIRM_AUTHORITY: "So11111111111111111111111111111111111111112",
  }),
  store: new InMemoryFundedLiveStore(),
  venue,
});

const rig = makeRig({ fundedReview: "manual", fundedLive: () => fundedLive });
const codes = new ClaimCodeService(new InMemoryClaimStore(), rig.svc, () => rig.clock.t);
const app = buildApp({
  service: rig.svc,
  adminToken: TOKEN,
  rateLimits: false,
  claimCodes: codes,
  fundedLive,
  corsOrigins: "*",
});

const waiting = await rig.svc.create({ tier: "knight", wallet: "Wa1t111111111111111111111111111111111111", knight: "Lady Ember" });
await passEvaluation(rig, waiting.id);
await rig.svc.claimFunded(waiting.id);
const fresh = await rig.svc.store.get(waiting.id);
if (fresh?.claim) {
  fresh.claim.claimedAt = Date.now() - 60_000;
  await rig.svc.store.save(fresh);
}

const ready = await rig.svc.create({ tier: "squire", wallet: "Re4dy11111111111111111111111111111111111", knight: "Sir Pudding" });
await passEvaluation(rig, ready.id);
await rig.svc.claimFunded(ready.id);
await rig.svc.setReviewSettings({ minReviewHours: 0 });
const approved = await rig.svc.reviewClaim(ready.id, { decision: "approve", actor: "Anthony" });
const fundedId = approved.pathToFunded?.claim?.fundedId;
if (fundedId) {
  const row = await fundedLive.account(fundedId);
  if (row) {
    venue.collateral[row.subaccountIndex] = row.accountSizeUsd;
    await fundedLive.reconcile();
  }
}
await rig.svc.setReviewSettings({ minReviewHours: 24, reviewTargetText: "1–3 business days", claimsPaused: false });

const port = 4599;
await app.listen({ port, host: "127.0.0.1" });
console.log(`ready http://127.0.0.1:${port} token set, claims seeded, ${DAY}`);
