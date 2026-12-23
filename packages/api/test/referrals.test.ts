import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { FakeUsdc } from "@garuda/chain";
import { createTestDb } from "@garuda/db";
import { ReplayProvider, loadRecordedMarkets } from "@garuda/market-data";
import {
  AuthService,
  InMemoryAuthStore,
  MemoryReferralStore,
  MemoryTradingStore,
  PgReferralStore,
  PurchaseService,
  ReferralService,
  TradingService,
  buildApp,
  commissionUsd,
  hashSecret,
} from "../src/index.js";
import { bearer, newWallet, signIn } from "./http-helpers.js";
import { makeRig } from "./helpers.js";

const ADMIN = "referral-admin-token-24chars";
const SIG = "5".repeat(88);

function build() {
  const rig = makeRig();
  const usdc = new FakeUsdc();
  const referrals = new ReferralService({ store: new MemoryReferralStore(), now: () => rig.clock.t });
  const purchases = new PurchaseService({
    service: rig.svc,
    usdc,
    now: () => rig.clock.t,
    onFulfilled: async (o) => {
      await referrals.recordPurchase({ orderId: o.id, wallet: o.wallet, kind: o.kind, amountUsd: o.amountUsd });
    },
  });
  const store = new MemoryTradingStore();
  const trading = new TradingService({ store, market: new ReplayProvider(loadRecordedMarkets()), challenges: rig.svc, now: () => rig.clock.t });
  const auth = new AuthService({ store: new InMemoryAuthStore(), domain: "garuda" });
  const app = buildApp({
    service: rig.svc,
    auth,
    purchases,
    referrals,
    trading,
    adminToken: ADMIN,
    rateLimits: false,
    now: () => rig.clock.t,
  });
  return { app, usdc, referrals, store, rig };
}

async function buy(app: ReturnType<typeof build>["app"], usdc: FakeUsdc, token: string, wallet: string) {
  const q = await app.inject({ method: "POST", url: "/purchases/challenge", headers: bearer(token), payload: { tier: "squire" } });
  expect(q.statusCode).toBe(201);
  const order = q.json() as { orderId: string; reference: string; amountBaseUnits: string; amountUsd: number };
  const signature = randomBytes(48).toString("base64url");
  usdc.addPayment({ signature, wallet, reference: order.reference, amountBaseUnits: BigInt(order.amountBaseUnits), at: Date.now() });
  const c = await app.inject({ method: "POST", url: `/purchases/${order.orderId}/confirm`, headers: bearer(token), payload: { signature } });
  expect(c.statusCode).toBe(200);
  expect(c.json().status).toBe("fulfilled");
  return order;
}

describe("commission math", () => {
  it("uses basis points", () => {
    expect(commissionUsd(39, 1000)).toBe(3.9);
    expect(commissionUsd(39, 2000)).toBe(7.8);
    expect(commissionUsd(79, 1500)).toBe(11.85);
  });
});

describe("referrals", () => {
  it("attributes the first code at sign-in, counts a click once, and ignores self-referral", async () => {
    const { app } = build();
    const referrer = newWallet();
    const buyer = newWallet();
    const tokenR = await signIn(app, referrer);
    const claimed = await app.inject({ method: "POST", url: "/account/referral/code", headers: bearer(tokenR), payload: { code: "garuda1" } });
    expect(claimed.statusCode).toBe(200);
    expect(claimed.json().code).toBe("GARUDA1");

    const click = await app.inject({ method: "POST", url: "/referrals/click", payload: { code: "garuda1", visitorId: "visitor-1" } });
    expect(click.json()).toEqual({ counted: true });
    const again = await app.inject({ method: "POST", url: "/referrals/click", payload: { code: "GARUDA1", visitorId: "visitor-1" } });
    expect(again.json()).toEqual({ counted: false });

    const self = await app.inject({ method: "POST", url: "/account/referral/bind", headers: bearer(tokenR), payload: { code: "GARUDA1" } });
    expect(self.json()).toMatchObject({ bound: false, reason: "self" });

    const n = await app.inject({ method: "POST", url: "/auth/nonce", payload: { wallet: buyer.address } });
    const { nonce, message } = n.json();
    const v = await app.inject({
      method: "POST",
      url: "/auth/verify",
      payload: { wallet: buyer.address, nonce, signature: buyer.signMessage(message), ref: "garuda1", capturedAt: 10 },
    });
    expect(v.statusCode).toBe(200);
    const tokenB = v.json().token as string;
    const dash = await app.inject({ method: "GET", url: "/account/referral", headers: bearer(tokenR) });
    expect(dash.json().stats).toMatchObject({ clicks: 1, signups: 1, purchases: 0 });

    const other = newWallet();
    const tokenO = await signIn(app, other);
    await app.inject({ method: "POST", url: "/account/referral/code", headers: bearer(tokenO), payload: { code: "OTHER1" } });
    const stuck = await app.inject({ method: "POST", url: "/account/referral/bind", headers: bearer(tokenB), payload: { code: "OTHER1" } });
    expect(stuck.json()).toMatchObject({ bound: true, already: true, code: "GARUDA1" });
  });

  it("pays the default rate, then a custom affiliate rate, and lets an admin change both", async () => {
    const { app, usdc } = build();
    const referrer = newWallet();
    const buyer = newWallet();
    const buyer2 = newWallet();
    const tokenR = await signIn(app, referrer);
    await app.inject({ method: "POST", url: "/account/referral/code", headers: bearer(tokenR), payload: { code: "RATE10" } });
    const tokenB = await signIn(app, buyer);
    await app.inject({ method: "POST", url: "/account/referral/bind", headers: bearer(tokenB), payload: { code: "RATE10" } });

    const order = await buy(app, usdc, tokenB, buyer.address);
    const ledger = await app.inject({ method: "GET", url: "/admin/referrals", headers: bearer(ADMIN) });
    expect(ledger.statusCode).toBe(200);
    const first = ledger.json().commissions[0];
    expect(first.amountUsd).toBe(order.amountUsd);
    expect(first.rateBps).toBe(1000);
    expect(first.commissionUsd).toBe(commissionUsd(order.amountUsd, 1000));
    expect(first.status).toBe("pending");

    const gone = await app.inject({ method: "POST", url: "/account/affiliate", headers: bearer(tokenR), payload: {} });
    expect(gone.statusCode).toBe(404);
    const tooLow = await app.inject({ method: "POST", url: "/admin/affiliates", headers: bearer(ADMIN), payload: { query: "RATE10", rateBps: 1000 } });
    expect(tooLow.statusCode).toBe(400);
    expect(tooLow.json().error).toBe("rate_not_higher");
    const approved = await app.inject({ method: "POST", url: "/admin/affiliates", headers: bearer(ADMIN), payload: { query: "rate10", rateBps: 2000 } });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().affiliate).toMatchObject({ wallet: referrer.address, code: "RATE10", rateBps: 2000 });

    const tokenB2 = await signIn(app, buyer2);
    await app.inject({ method: "POST", url: "/account/referral/bind", headers: bearer(tokenB2), payload: { code: "RATE10" } });
    await buy(app, usdc, tokenB2, buyer2.address);
    const after = await app.inject({ method: "GET", url: "/admin/referrals", headers: bearer(ADMIN) });
    const commissions = after.json().commissions as { referredWallet: string; rateBps: number; commissionUsd: number; amountUsd: number; status: string; id: string }[];
    const custom = commissions.find((c) => c.referredWallet === buyer2.address)!;
    expect(custom.rateBps).toBe(2000);
    expect(custom.commissionUsd).toBe(commissionUsd(custom.amountUsd, 2000));
    const standard = commissions.find((c) => c.referredWallet === buyer.address)!;
    expect(standard.rateBps).toBe(1000);

    const edited = await app.inject({ method: "POST", url: `/admin/affiliates/${encodeURIComponent(referrer.address)}/rate`, headers: bearer(ADMIN), payload: { rateBps: 2500 } });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().rate.rateBps).toBe(2500);
    const lowered = await app.inject({ method: "POST", url: "/admin/referrals/settings", headers: bearer(ADMIN), payload: { defaultRateBps: 500 } });
    expect(lowered.json().defaultRateBps).toBe(500);

    const stranger = newWallet();
    const friend = newWallet();
    const tokenS = await signIn(app, stranger);
    await app.inject({ method: "POST", url: "/account/referral/code", headers: bearer(tokenS), payload: {} });
    const code = (await app.inject({ method: "GET", url: "/account/referral", headers: bearer(tokenS) })).json().code as string;
    const tokenF = await signIn(app, friend);
    await app.inject({ method: "POST", url: "/account/referral/bind", headers: bearer(tokenF), payload: { code } });
    await buy(app, usdc, tokenF, friend.address);
    const latest = (await app.inject({ method: "GET", url: "/admin/referrals", headers: bearer(ADMIN) })).json().commissions as { referredWallet: string; rateBps: number }[];
    expect(latest.find((c) => c.referredWallet === friend.address)?.rateBps).toBe(500);

    const byWallet = await app.inject({ method: "POST", url: "/admin/affiliates", headers: bearer(ADMIN), payload: { query: stranger.address, rateBps: 1500 } });
    expect(byWallet.statusCode).toBe(200);
    expect(byWallet.json().affiliate.wallet).toBe(stranger.address);
    const unknown = await app.inject({ method: "POST", url: "/admin/affiliates", headers: bearer(ADMIN), payload: { query: "NOPE", rateBps: 1500 } });
    expect(unknown.statusCode).toBe(404);
    const revoked = await app.inject({ method: "POST", url: `/admin/affiliates/${encodeURIComponent(referrer.address)}/revoke`, headers: bearer(ADMIN), payload: {} });
    expect(revoked.statusCode).toBe(200);
    const buyer3 = newWallet();
    const tokenB3 = await signIn(app, buyer3);
    await app.inject({ method: "POST", url: "/account/referral/bind", headers: bearer(tokenB3), payload: { code: "RATE10" } });
    await buy(app, usdc, tokenB3, buyer3.address);
    const afterRevoke = (await app.inject({ method: "GET", url: "/admin/referrals", headers: bearer(ADMIN) })).json();
    const reverted = (afterRevoke.commissions as { referredWallet: string; rateBps: number }[]).find((c) => c.referredWallet === buyer3.address);
    expect(reverted?.rateBps).toBe(500);
    expect((afterRevoke.rates as { wallet: string }[]).some((r) => r.wallet === referrer.address)).toBe(false);

    const paid = await app.inject({ method: "POST", url: `/admin/commissions/${standard.id}/paid`, headers: bearer(ADMIN), payload: { signature: SIG } });
    expect(paid.statusCode).toBe(200);
    expect(paid.json().commission).toMatchObject({ status: "paid", paidTx: SIG });
    const replay = await app.inject({ method: "POST", url: `/admin/commissions/${standard.id}/paid`, headers: bearer(ADMIN), payload: { signature: SIG } });
    expect(replay.statusCode).toBe(200);
    const clash = await app.inject({ method: "POST", url: `/admin/commissions/${standard.id}/paid`, headers: bearer(ADMIN), payload: { signature: "6".repeat(88) } });
    expect(clash.statusCode).toBe(409);
  });

  it("creates, hashes, and revokes a personal key, and keeps it off funded accounts, payouts, and checkout", async () => {
    const { app, store } = build();
    const w = newWallet();
    const token = await signIn(app, w);
    const made = await app.inject({ method: "POST", url: "/account/api-keys", headers: bearer(token), payload: { name: "Claude", scopes: ["read", "trade"] } });
    expect(made.statusCode).toBe(201);
    const body = made.json() as { id: string; secret: string; secretShownOnce: boolean };
    expect(body.secret.startsWith("gks_")).toBe(true);
    expect(body.secretShownOnce).toBe(true);
    const stored = await store.getKey(body.id);
    expect(stored?.secretHash).toBe(hashSecret(body.secret));
    expect(stored?.secretHash).not.toContain(body.secret);
    expect(JSON.stringify(stored)).not.toContain(body.secret);

    const list = await app.inject({ method: "GET", url: "/account/api-keys", headers: bearer(token) });
    expect(JSON.stringify(list.json())).not.toContain(body.secret);
    expect(JSON.stringify(list.json())).not.toContain(stored!.secretHash);
    expect(list.json().keys[0].mode).toBe("personal");

    const account = await app.inject({ method: "GET", url: "/v1/account", headers: bearer(body.secret) });
    expect(account.statusCode).toBe(200);
    expect(account.json().account.mode).toBe("sandbox");
    expect(account.json().account.wallet).toBe(w.address);

    const checkout = await app.inject({ method: "POST", url: "/purchases/challenge", headers: bearer(body.secret), payload: { tier: "squire" } });
    expect(checkout.statusCode).toBe(401);
    const payout = await app.inject({ method: "GET", url: "/payouts", headers: bearer(body.secret) });
    expect(payout.statusCode).toBe(401);

    const funded = await app.inject({ method: "POST", url: "/challenges", headers: bearer(token), payload: { tier: "squire", stage: "funded" } });
    expect(funded.statusCode).toBe(201);
    const refused = await app.inject({
      method: "POST",
      url: "/v1/orders",
      headers: { ...bearer(body.secret), "x-garuda-account": funded.json().id },
      payload: { symbol: "SOL", side: "buy", size: 1, type: "market" },
    });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toBe("funded_api_disabled");

    const evaln = await app.inject({ method: "POST", url: "/challenges", headers: bearer(token), payload: { tier: "knight" } });
    const placed = await app.inject({
      method: "POST",
      url: "/v1/orders",
      headers: { ...bearer(body.secret), "x-garuda-account": evaln.json().id },
      payload: { symbol: "SOL", side: "buy", size: 1, type: "market" },
    });
    expect(placed.statusCode).toBe(201);

    const revoked = await app.inject({ method: "DELETE", url: `/account/api-keys/${body.id}`, headers: bearer(token) });
    expect(revoked.statusCode).toBe(200);
    const dead = await app.inject({ method: "GET", url: "/v1/account", headers: bearer(body.secret) });
    expect(dead.statusCode).toBe(401);
    const row = await store.getKeyByHash(hashSecret(body.secret));
    expect(row?.revokedAt).toBeTypeOf("number");
  });

  it("renames a code, retires the old one, and keeps history on the same wallet", async () => {
    const { app, usdc, referrals } = build();
    const referrer = newWallet();
    const buyer = newWallet();
    const stranger = newWallet();
    const tokenR = await signIn(app, referrer);
    const claimed = await app.inject({ method: "POST", url: "/account/referral/code", headers: bearer(tokenR), payload: { code: "oldcode" } });
    expect(claimed.json().code).toBe("OLDCODE");
    expect((await app.inject({ method: "POST", url: "/referrals/click", payload: { code: "OLDCODE", visitorId: "visitor-a1" } })).json()).toEqual({ counted: true });
    const tokenB = await signIn(app, buyer);
    expect((await app.inject({ method: "POST", url: "/account/referral/bind", headers: bearer(tokenB), payload: { code: "OLDCODE" } })).json().bound).toBe(true);
    const order = await buy(app, usdc, tokenB, buyer.address);

    const renamed = await app.inject({
      method: "POST",
      url: `/admin/wallets/${encodeURIComponent(referrer.address)}/referral-code`,
      headers: bearer(ADMIN),
      payload: { code: "  phoenix1 " },
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().code).toMatchObject({ code: "PHOENIX1", wallet: referrer.address, previousCode: "OLDCODE" });

    // The account menu renders this code and builds the share link from it.
    const dash = await app.inject({ method: "GET", url: "/account/referral", headers: bearer(tokenR) });
    expect(dash.statusCode).toBe(200);
    expect(dash.json().code).toBe("PHOENIX1");
    expect(dash.json().stats).toMatchObject({ clicks: 1, signups: 1, purchases: 1, earnedUsd: commissionUsd(order.amountUsd, 1000) });

    const attr = await referrals.store.getAttribution(buyer.address);
    expect(attr).toMatchObject({ code: "OLDCODE", referrerWallet: referrer.address });
    const commission = (await referrals.store.commissionsForReferrer(referrer.address))[0];
    expect(commission).toMatchObject({ code: "OLDCODE", referrerWallet: referrer.address, referredWallet: buyer.address });

    const later = await referrals.recordPurchase({ orderId: "ord-after-rename", wallet: buyer.address, kind: "challenge", amountUsd: order.amountUsd });
    expect(later).toMatchObject({ code: "OLDCODE", referrerWallet: referrer.address });
    const afterPurchase = await app.inject({ method: "GET", url: "/account/referral", headers: bearer(tokenR) });
    expect(afterPurchase.json().code).toBe("PHOENIX1");
    expect(afterPurchase.json().stats.purchases).toBe(2);
    expect(afterPurchase.json().stats.earnedUsd).toBe(commissionUsd(order.amountUsd, 1000) * 2);

    const oldClick = await app.inject({ method: "POST", url: "/referrals/click", payload: { code: "OLDCODE", visitorId: "visitor-a2" } });
    expect(oldClick.statusCode).toBe(404);
    expect(oldClick.json().error).toBe("unknown_code");
    const newbie = newWallet();
    const tokenN = await signIn(app, newbie);
    expect((await app.inject({ method: "POST", url: "/account/referral/bind", headers: bearer(tokenN), payload: { code: "oldcode" } })).json()).toMatchObject({ bound: false, reason: "unknown_code" });
    expect((await app.inject({ method: "POST", url: "/admin/affiliates", headers: bearer(ADMIN), payload: { query: "OLDCODE", rateBps: 2000 } })).statusCode).toBe(404);

    expect((await app.inject({ method: "POST", url: "/referrals/click", payload: { code: "phoenix1", visitorId: "visitor-a3" } })).json()).toEqual({ counted: true });
    expect((await app.inject({ method: "POST", url: "/account/referral/bind", headers: bearer(tokenN), payload: { code: "PHOENIX1" } })).json()).toMatchObject({ bound: true, referrerWallet: referrer.address });
    const carried = await app.inject({ method: "GET", url: "/account/referral", headers: bearer(tokenR) });
    expect(carried.json()).toMatchObject({ code: "PHOENIX1", stats: { clicks: 2, signups: 2 } });

    const second = await app.inject({
      method: "POST",
      url: `/admin/wallets/${encodeURIComponent(referrer.address)}/referral-code`,
      headers: bearer(ADMIN),
      payload: { code: "FINAL99" },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json().code).toMatchObject({ code: "FINAL99", previousCode: "PHOENIX1" });
    expect((await app.inject({ method: "POST", url: "/referrals/click", payload: { code: "PHOENIX1", visitorId: "visitor-a4" } })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/account/referral", headers: bearer(tokenR) })).json()).toMatchObject({ code: "FINAL99", stats: { clicks: 2, signups: 2 } });

    const tokenS = await signIn(app, stranger);
    expect((await app.inject({ method: "POST", url: "/account/referral/code", headers: bearer(tokenS), payload: { code: "OLDCODE" } })).json().error).toBe("code_retired");
    expect((await app.inject({ method: "POST", url: "/account/referral/code", headers: bearer(tokenS), payload: { code: "phoenix1" } })).json().error).toBe("code_retired");
    expect((await app.inject({ method: "POST", url: "/account/referral/code", headers: bearer(tokenS), payload: { code: "FINAL99" } })).json().error).toBe("code_taken");
    const noCode = await app.inject({
      method: "POST",
      url: `/admin/wallets/${encodeURIComponent(stranger.address)}/referral-code`,
      headers: bearer(ADMIN),
      payload: { code: "OTHER1" },
    });
    expect(noCode.statusCode).toBe(404);
    expect(noCode.json().error).toBe("no_code");
    expect((await app.inject({ method: "POST", url: "/account/referral/code", headers: bearer(tokenS), payload: { code: "OTHER1" } })).json().code).toBe("OTHER1");

    const collide = await app.inject({
      method: "POST",
      url: `/admin/wallets/${encodeURIComponent(referrer.address)}/referral-code`,
      headers: bearer(ADMIN),
      payload: { code: "other1" },
    });
    expect(collide.statusCode).toBe(409);
    expect(collide.json().error).toBe("code_taken");
    const back = await app.inject({
      method: "POST",
      url: `/admin/wallets/${encodeURIComponent(referrer.address)}/referral-code`,
      headers: bearer(ADMIN),
      payload: { code: "oldcode" },
    });
    expect(back.statusCode).toBe(409);
    expect(back.json().error).toBe("code_retired");
    const same = await app.inject({
      method: "POST",
      url: `/admin/wallets/${encodeURIComponent(referrer.address)}/referral-code`,
      headers: bearer(ADMIN),
      payload: { code: "final99" },
    });
    expect(same.statusCode).toBe(409);
    expect(same.json().error).toBe("same_code");
    expect((await app.inject({ method: "POST", url: `/admin/wallets/${encodeURIComponent(referrer.address)}/referral-code`, headers: bearer(ADMIN), payload: { code: "no!" } })).json().error).toBe("bad_code");
    expect((await app.inject({ method: "POST", url: `/admin/wallets/${encodeURIComponent(referrer.address)}/referral-code`, headers: bearer(ADMIN), payload: { code: "abc" } })).json().error).toBe("bad_code");
    expect((await app.inject({ method: "POST", url: `/admin/wallets/${encodeURIComponent(referrer.address)}/referral-code`, headers: bearer(ADMIN), payload: { code: "x".repeat(17) } })).json().error).toBe("bad_code");
    expect((await app.inject({ method: "POST", url: `/admin/wallets/${encodeURIComponent(newWallet().address)}/referral-code`, headers: bearer(ADMIN), payload: { code: "FRESH1" } })).json().error).toBe("no_code");
    expect((await app.inject({ method: "POST", url: "/admin/wallets/not-a-wallet/referral-code", headers: bearer(ADMIN), payload: { code: "FRESH1" } })).json().error).toBe("invalid_wallet");
    expect((await app.inject({ method: "POST", url: `/admin/wallets/${encodeURIComponent(referrer.address)}/referral-code`, headers: bearer(ADMIN), payload: {} })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: `/admin/wallets/${encodeURIComponent(referrer.address)}/referral-code`, headers: bearer(ADMIN), payload: { code: "FINAL99", extra: 1 } })).statusCode).toBe(400);

    const claimAgain = await app.inject({ method: "POST", url: "/account/referral/code", headers: bearer(tokenR), payload: { code: "SOMETHING" } });
    expect(claimAgain.statusCode).toBe(200);
    expect(claimAgain.json().code).toBe("FINAL99");
    expect((await app.inject({ method: "GET", url: "/account/referral", headers: bearer(tokenR) })).json().code).toBe("FINAL99");

    const renameUrl = `/admin/wallets/${encodeURIComponent(referrer.address)}/referral-code`;
    expect((await app.inject({ method: "POST", url: renameUrl, payload: { code: "NOADMIN1" } })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: renameUrl, headers: { authorization: "Bearer nope" }, payload: { code: "NOADMIN1" } })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: renameUrl, headers: bearer(tokenR), payload: { code: "NOADMIN1" } })).statusCode).toBe(401);
    const open = buildApp({ service: makeRig().svc, referrals: new ReferralService(), rateLimits: false });
    expect((await open.inject({ method: "POST", url: renameUrl, payload: { code: "NOADMIN1" } })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/account/referral", headers: bearer(tokenR) })).json().code).toBe("FINAL99");
  });

  it("round-trips a referral code and a commission in Postgres", async () => {
    const t = await createTestDb();
    try {
      const pg = new PgReferralStore(t.db);
      const svc = new ReferralService({ store: pg, now: () => 50 });
      const code = await svc.claimCode("wallet-a", "pgcode");
      expect(code.code).toBe("PGCODE");
      expect(await svc.click("PGCODE", "visitor-pg")).toEqual({ counted: true });
      expect((await svc.bind("wallet-b", "pgcode", 10)).bound).toBe(true);
      const row = await svc.recordPurchase({ orderId: "ord-1", wallet: "wallet-b", kind: "challenge", amountUsd: 39 });
      expect(row?.commissionUsd).toBe(3.9);
      expect(row?.rateBps).toBe(1000);
      const again = await svc.recordPurchase({ orderId: "ord-1", wallet: "wallet-b", kind: "challenge", amountUsd: 39 });
      expect(again?.id).toBe(row?.id);
      const dash = await svc.dashboard("wallet-a");
      expect(dash.stats).toMatchObject({ clicks: 1, signups: 1, purchases: 1, earnedUsd: 3.9 });

      const owner = newWallet().address;
      const buyer = newWallet().address;
      const other = newWallet().address;
      await svc.claimCode(owner, "livecode");
      await svc.click("LIVECODE", "visitor-pg2");
      expect((await svc.bind(buyer, "livecode", 10)).bound).toBe(true);
      await svc.recordPurchase({ orderId: "ord-2", wallet: buyer, kind: "challenge", amountUsd: 39 });
      const renamed = await svc.renameCode(owner, "phoenix");
      expect(renamed).toMatchObject({ code: "PHOENIX", wallet: owner, previousCode: "LIVECODE" });
      const after = await svc.dashboard(owner);
      expect(after.code).toBe("PHOENIX");
      expect(after.stats).toMatchObject({ clicks: 1, signups: 1, purchases: 1, earnedUsd: 3.9 });
      expect((await pg.getAttribution(buyer))?.code).toBe("LIVECODE");
      await expect(svc.click("LIVECODE", "visitor-pg3")).rejects.toMatchObject({ code: "unknown_code" });
      expect((await svc.bind(newWallet().address, "LIVECODE")).reason).toBe("unknown_code");
      await expect(svc.claimCode(other, "livecode")).rejects.toMatchObject({ code: "code_retired" });
      await svc.claimCode(other, "taken1");
      await expect(svc.renameCode(owner, "taken1")).rejects.toMatchObject({ code: "code_taken" });
      await expect(svc.renameCode(owner, "livecode")).rejects.toMatchObject({ code: "code_retired" });
      expect((await pg.getCodeByWallet(owner))?.code).toBe("PHOENIX");
      expect(await pg.listRetired()).toEqual([expect.objectContaining({ code: "LIVECODE", wallet: owner, replacedBy: "PHOENIX" })]);
      expect((await svc.dashboard(owner)).stats).toMatchObject({ clicks: 1, signups: 1, purchases: 1, earnedUsd: 3.9 });
    } finally {
      await t.close();
    }
  });
});
