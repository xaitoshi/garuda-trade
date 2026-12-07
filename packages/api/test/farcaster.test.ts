import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createJsonFarcasterSignature } from "@farcaster/miniapp-node";
import { FakePayoutExecutor } from "@garuda/chain";
import { createTestDb } from "@garuda/db";
import type { Fill, Order } from "@garuda/sim-engine";
import { AuthService, InMemoryNotificationStore, InMemoryPayoutStore, InMemoryTraderStore, PgNotificationStore, PgTraderStore, PayoutService, buildApp, type Payout } from "../src/index.js";
import { WEEK_MS, rMultiple } from "../src/farcaster/cards.js";
import { FARCASTER_OWNER, HOSTED_MANIFEST_URL, miniappOrigin } from "../src/farcaster/manifest.js";
import { parseMiniappEmbed } from "../src/farcaster/page.js";
import { pngSize } from "../src/farcaster/png.js";
import { makeRig } from "./helpers.js";
import { bearer, newWallet, signIn } from "./http-helpers.js";

const WALLET = "WalletMiniappDoNotLeak1111111111111111111111111";

const fill = (over: Partial<Fill> = {}): Fill => ({
  id: "fill_1",
  orderId: "ord_1",
  symbol: "SOL",
  side: "sell",
  price: 110,
  size: 1,
  notional: 110,
  fee: 0,
  liquidity: "taker",
  realizedPnl: 10,
  closedSize: 1,
  closedDirection: "long",
  positionAfter: 0,
  forced: false,
  ts: 1,
  ...over,
});

const stopOrder = (over: Partial<Order> = {}): Order => ({
  id: "ord_entry",
  symbol: "SOL",
  side: "buy",
  type: "market",
  size: 1,
  remaining: 0,
  reduceOnly: false,
  postOnly: false,
  status: "filled",
  createdAt: 1,
  updatedAt: 1,
  stopLoss: 90,
  ...over,
});

describe("farcaster mini app", () => {
  it("records the owner and does not ship a local manifest", () => {
    expect(FARCASTER_OWNER).toEqual({ username: "xaitoshi", fid: 1490687, domain: "garuda.markets" });
    expect(HOSTED_MANIFEST_URL).toBe("https://api.farcaster.xyz/miniapps/hosted-manifest/01a24f26-4fb9-57c2-333c-2d1b9f6bb094");
    expect(existsSync(resolve("packages/web/public/.well-known/farcaster.json"))).toBe(false);
  });

  it("computes R from a stored stop and leaves it null without one", () => {
    const orders = [stopOrder()];
    expect(rMultiple(fill(), orders)).toBeCloseTo(1);
    expect(rMultiple(fill(), [stopOrder({ stopLoss: undefined })])).toBeNull();
    expect(WEEK_MS).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it("serves embed pages from the ledger and never the wallet", async () => {
    const rig = makeRig();
    rig.clock.t = Date.UTC(2026, 11, 6, 12, 0, 0);
    const listed = await rig.svc.create({ tier: "knight", stage: "funded", wallet: WALLET, knight: "Pip" });
    const hidden = await rig.svc.create({ tier: "squire", stage: "evaluation", wallet: WALLET, knight: "HiddenKnight" });
    const demo = await rig.svc.create({ tier: "demo", wallet: WALLET, knight: "DemoKnight" });
    const mark = (await rig.market.snapshot("SOL")).markPrice;
    const buy = await rig.svc.placeOrder(listed.id, { symbol: "SOL", side: "buy", size: 10, type: "market", stopLoss: +(mark * 0.98).toFixed(2) });
    expect(buy.accepted).toBe(true);
    rig.market.setMove("SOL", 0.01);
    const sell = await rig.svc.placeOrder(listed.id, { symbol: "SOL", side: "sell", size: 10, type: "market", reduceOnly: true });
    expect(sell.accepted).toBe(true);
    rig.market.setMove("SOL", 0);
    const closed = sell.state.recentFills.find((f) => f.closedSize > 0);
    expect(closed).toBeTruthy();
    await rig.svc.setListing(listed.id, { listed: true, showWallet: true });
    await rig.svc.setListing(demo.id, { listed: true, showWallet: true });

    const store = new InMemoryPayoutStore();
    const payouts = new PayoutService({ service: rig.svc, store, executor: new FakePayoutExecutor(), now: () => rig.clock.t });
    const signature = "5".repeat(64);
    const paid: Payout = {
      id: "pay_public_1",
      challengeId: listed.id,
      wallet: WALLET,
      status: "paid",
      sweepUsd: 15,
      amountUsd: 12,
      amountBaseUnits: "12000000",
      firmShareUsd: 3,
      split: 0.8,
      autoMaxUsd: 1000,
      autoApproved: true,
      debited: true,
      executor: "fake",
      attempts: 1,
      signature,
      paidAt: rig.clock.t,
      createdAt: rig.clock.t,
      updatedAt: rig.clock.t,
    };
    await store.create(paid, { type: "paid", ts: rig.clock.t, data: {} });

    const traders = new InMemoryTraderStore();
    const app = buildApp({
      service: rig.svc,
      payouts,
      traders,
      rateLimits: false,
      now: () => rig.clock.t,
      miniapp: {
        origin: "https://garuda.markets",
        venueFills: async (id) => (id === listed.id && closed ? [{ symbol: "SOL", side: "sell", size: closed.size, price: closed.price, signature, ts: closed.ts }] : []),
      },
    });

    const manifest = await app.inject({ method: "GET", url: "/.well-known/farcaster.json" });
    expect(manifest.statusCode).toBe(307);
    expect(manifest.headers.location).toBe(HOSTED_MANIFEST_URL);

    const home = await app.inject({ method: "GET", url: "/m" });
    expect(home.statusCode).toBe(200);
    expect(parseMiniappEmbed(home.body).button.action.type).toBe("launch_miniapp");
    expect(home.body).toContain("sdk.actions.ready()");
    expect(home.body).toContain('data-fid="1490687"');
    expect(home.body).toContain("Geist Pixel Circle");
    expect(home.body).not.toMatch(/copy trade/i);

    const trade = await app.inject({ method: "GET", url: `/m/trade/${closed!.id}`, headers: { accept: "application/json" } });
    const body = trade.json();
    expect(body.trade).toMatchObject({ pair: "SOL", side: "long", stageLabel: "Funded", knight: "Pip" });
    expect(body.trade.r).toEqual(expect.any(Number));
    expect(body.trade.r).toBeGreaterThan(0);
    expect(body.trade.proof).toMatchObject({ kind: "venue", signature });
    expect(JSON.stringify(body)).not.toContain(WALLET);

    const html = await app.inject({ method: "GET", url: `/m/trade/${closed!.id}` });
    const embed = parseMiniappEmbed(html.body);
    expect(embed.version).toBe("1");
    expect(embed.imageUrl).toBe(`https://garuda.markets/m/og/trade/${closed!.id}.png`);
    expect(embed.button.action.type).toBe("launch_miniapp");
    expect(embed.button.action.name).toBe("Garuda");
    expect(html.body).not.toContain(WALLET);
    expect(html.body).not.toMatch(/copy trade/i);

    const image = await app.inject({ method: "GET", url: `/m/og/trade/${closed!.id}.png` });
    expect(image.headers["content-type"]).toContain("image/png");
    expect(pngSize(image.rawPayload).width).toBe(1200);
    expect(pngSize(image.rawPayload).height).toBe(800);
    expect(pngSize((await app.inject({ method: "GET", url: "/m/icon.png" })).rawPayload)).toEqual({ width: 1024, height: 1024 });
    expect(pngSize((await app.inject({ method: "GET", url: "/m/splash.png" })).rawPayload)).toEqual({ width: 200, height: 200 });

    const secret = await app.inject({ method: "GET", url: `/m/trade/not-a-real-fill` });
    expect(secret.body).toContain("No public trade");
    expect(secret.body).not.toContain("HiddenKnight");

    const board = await app.inject({ method: "GET", url: "/m/leaderboard", headers: { accept: "application/json" } });
    expect(board.json().rows.map((r: { knight: string }) => r.knight)).toContain("Pip");
    expect(JSON.stringify(board.json())).not.toContain(WALLET);
    expect((await app.inject({ method: "GET", url: "/m/leaderboard" })).body).not.toMatch(/copy trade/i);

    rig.clock.t += WEEK_MS + 60_000;
    const later = await app.inject({ method: "GET", url: "/m/leaderboard", headers: { accept: "application/json" } });
    expect(later.json().rows).toEqual([]);

    const claim = await app.inject({ method: "PUT", url: "/account/handle", payload: { handle: "Pip_Trader", wallet: WALLET, fid: 42 } });
    expect(claim.statusCode).toBe(200);
    expect(claim.json()).toEqual({ handle: "pip_trader", fid: 42, updatedAt: rig.clock.t });
    expect(JSON.stringify(claim.json())).not.toContain(WALLET);
    const again = await app.inject({ method: "PUT", url: "/account/handle", payload: { handle: "pip_trader", wallet: "OtherWallet111111111111111111111111111111111" } });
    expect(again.statusCode).toBe(409);

    const trader = await app.inject({ method: "GET", url: "/m/trader/pip_trader" });
    expect(parseMiniappEmbed(trader.body).button.action.type).toBe("launch_miniapp");
    expect(trader.body).toContain("Open on Garuda");
    expect(trader.body).toContain('data-fid="42"');
    expect(trader.body).not.toContain(WALLET);
    expect(trader.body).not.toMatch(/copy trade/i);
    const snap = (await app.inject({ method: "GET", url: "/m/trader/pip_trader", headers: { accept: "application/json" } })).json().trader;
    expect(snap.fundedAccounts).toBe(1);
    expect(snap.payoutsUsd).toBe(12);
    expect(snap.closedTrades).toBeGreaterThan(0);
    expect(snap.winRate).toBeGreaterThan(0);

    const payout = await app.inject({ method: "GET", url: "/m/payout/pay_public_1" });
    expect(parseMiniappEmbed(payout.body).imageUrl).toContain("/m/og/payout/pay_public_1.png");
    expect(payout.body).toContain("Transaction");
    expect(payout.body).not.toContain(WALLET);
    expect((await app.inject({ method: "GET", url: "/m/payout/missing" })).body).toContain("No public payout");

    const progress = await app.inject({ method: "GET", url: `/m/challenge/${listed.id}`, headers: { accept: "application/json" } });
    expect(progress.json().progress.stageLabel).toBe("Funded");
    expect(progress.json().progress.funded.level).toBe(1);
    expect(JSON.stringify(progress.json())).not.toContain(WALLET);
    expect((await app.inject({ method: "GET", url: `/m/challenge/${hidden.id}` })).body).toContain("No public account");
    expect((await app.inject({ method: "GET", url: `/m/challenge/${demo.id}` })).body).toContain("No public account");

    const start = await app.inject({ method: "GET", url: "/m/start" });
    expect(parseMiniappEmbed(start.body).button.title).toBe("Start a challenge");
    expect(start.body).toContain("VITE_FARCASTER_WALLET");
    expect(start.body).not.toMatch(/copy trade/i);
    const shared = await app.inject({ method: "GET", url: "/m/share?castHash=0xabc&castFid=3" });
    expect(shared.body).toContain("Shared to Garuda");
    expect(shared.body).toContain("0xabc");
    expect(shared.body).toContain("FID 3");
    expect(shared.body).toContain('href="/m"');
    expect(parseMiniappEmbed(shared.body).button.action.type).toBe("launch_miniapp");
    for (const path of ["/m", "/m/leaderboard", "/m/start", "/m/share", `/m/trade/${closed!.id}`, "/m/trader/pip_trader", "/m/payout/pay_public_1", `/m/challenge/${listed.id}`]) {
      const res = await app.inject({ method: "GET", url: path });
      expect(res.body, path).toContain("sdk.actions.ready()");
      expect(res.body, path).not.toMatch(/copy trade/i);
    }
  });

  it("binds a handle to the signed-in wallet and ignores a wallet in the body", async () => {
    const rig = makeRig();
    const auth = new AuthService({ now: () => rig.clock.t, domain: "garuda.test" });
    const app = buildApp({ service: rig.svc, auth, rateLimits: false, now: () => rig.clock.t });
    const w = newWallet();
    const token = await signIn(app, w);
    const other = newWallet();
    const res = await app.inject({ method: "PUT", url: "/account/handle", headers: bearer(token), payload: { handle: "signed_in", wallet: other.address } });
    expect(res.statusCode).toBe(200);
    expect(res.json().handle).toBe("signed_in");
    expect(res.body).not.toContain(w.address);
    expect(res.body).not.toContain(other.address);
    const row = await app.inject({ method: "GET", url: "/m/trader/signed_in", headers: { accept: "application/json" } });
    expect(row.json().trader.handle).toBe("signed_in");
    expect(JSON.stringify(row.json())).not.toContain(w.address);
  });

  it("stores a handle in postgres memory and refuses a second wallet", async () => {
    const t = await createTestDb();
    try {
      const store = new PgTraderStore(t.db);
      const a = await store.put({ handle: "ada", wallet: "wallet-a", fid: 1490687, updatedAt: 1 });
      expect(a.fid).toBe(1490687);
      await expect(store.put({ handle: "ada", wallet: "wallet-b", fid: null, updatedAt: 2 })).rejects.toMatchObject({ code: "handle_taken" });
      const moved = await store.put({ handle: "ada_2", wallet: "wallet-a", fid: null, updatedAt: 3 });
      expect(moved.handle).toBe("ada_2");
      expect(await store.getByHandle("ada")).toBeUndefined();
      expect((await store.getByWallet("wallet-a"))?.handle).toBe("ada_2");
    } finally {
      await t.close();
    }
  });

  it("stores a signed notification token and does not send or echo it", async () => {
    const rig = makeRig();
    const notes = new InMemoryNotificationStore();
    const app = buildApp({ service: rig.svc, notifications: notes, rateLimits: false, now: () => 50 });
    const token = "notif_token_do_not_echo";
    const url = "https://api.farcaster.xyz/v1/frame-notifications";
    const body = signedEvent(1490687, { event: "miniapp_added", notificationDetails: { url, token } });
    const ok = await app.inject({ method: "POST", url: "/webhook", payload: body });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toBe('{"ok":true}');
    expect(ok.body).not.toContain(token);
    expect(await notes.get(1490687, token)).toMatchObject({ url, enabled: true, appFid: null });
    const bad = await app.inject({ method: "POST", url: "/webhook", payload: { ...body, signature: "a".repeat(86) } });
    expect(bad.statusCode).toBe(401);
    const gone = signedEvent(1490687, { event: "miniapp_removed" });
    expect((await app.inject({ method: "POST", url: "/webhook", payload: gone })).statusCode).toBe(200);
    expect((await notes.get(1490687, token))?.enabled).toBe(false);
  });

  it("derives the mini app origin by stripping a trailing /api, without a new env var", () => {
    expect(miniappOrigin({ GARUDA_PUBLIC_URL: "https://garuda.markets/api" })).toBe("https://garuda.markets");
    expect(miniappOrigin({ GARUDA_PUBLIC_URL: "https://garuda.markets/api/" })).toBe("https://garuda.markets");
    expect(miniappOrigin({ GARUDA_PUBLIC_URL: "https://garuda.markets" })).toBe("https://garuda.markets");
    expect(miniappOrigin({ GARUDA_PUBLIC_URL: "http://localhost:4500" })).toBe("http://localhost:4500");
    expect(miniappOrigin({ GARUDA_PUBLIC_URL: "https://garuda.markets/api", MINIAPP_ORIGIN: "https://preview.example" })).toBe("https://preview.example");
    expect(miniappOrigin({ MINIAPP_PUBLIC_URL: "https://alias.example/" })).toBe("https://alias.example");
    expect(miniappOrigin({})).toBe("https://garuda.markets");
  });

  it("writes embed and launch URLs on the site origin when the API origin ends in /api", async () => {
    const rig = makeRig();
    const app = buildApp({
      service: rig.svc,
      rateLimits: false,
      now: () => rig.clock.t,
      miniapp: { origin: "https://garuda.markets/api" },
    });
    const home = parseMiniappEmbed((await app.inject({ method: "GET", url: "/m" })).body);
    expect(home.imageUrl).toBe("https://garuda.markets/miniapp-home.png");
    expect(home.button.title).toBe("Open Garuda");
    expect(home.button.action.url).toBe("https://garuda.markets/m");
    expect(home.button.action.splashImageUrl).toBe("https://garuda.markets/splash.png");
    const homeHtml = (await app.inject({ method: "GET", url: "/m" })).body;
    expect(homeHtml).toContain("https://garuda.markets/miniapp-home.png");
    expect(homeHtml).toContain('name="twitter:image"');
    expect(homeHtml).not.toContain("/m/og/home.png");
    expect(homeHtml).not.toContain("https://garuda.markets/api/");
    const share = parseMiniappEmbed((await app.inject({ method: "GET", url: "/m/share" })).body);
    expect(share.imageUrl).toBe("https://garuda.markets/m/og/share.png");
    expect(share.button.action.url).toBe("https://garuda.markets/m/share");
    const frame = (await app.inject({ method: "GET", url: "/m/start" })).body;
    expect(frame).toContain("https://garuda.markets/m/start");
    expect(frame).not.toContain("https://garuda.markets/api/m");
  });

  it("rejects a non-JSON webhook with 415 and stores nothing", async () => {
    const rig = makeRig();
    const notes = new InMemoryNotificationStore();
    const app = buildApp({ service: rig.svc, notifications: notes, rateLimits: false, now: () => 50 });
    for (const contentType of ["text/plain", "application/octet-stream"]) {
      const r = await app.inject({
        method: "POST",
        url: "/webhook",
        headers: { "content-type": contentType },
        payload: "not json",
      });
      expect(r.statusCode, contentType).toBe(415);
      expect(r.json()).toMatchObject({ error: "unsupported_media_type" });
    }
    expect(await notes.get(1490687, "notif_token_do_not_echo")).toBeUndefined();
  });

  it("persists a notification token in the database", async () => {
    const t = await createTestDb();
    try {
      const store = new PgNotificationStore(t.db);
      await store.upsert({ fid: 7, token: "tok", url: "https://example.com/n", appFid: null, enabled: true, updatedAt: 1 });
      await store.disableFid(7, 2);
      expect(await store.get(7, "tok")).toMatchObject({ enabled: false, updatedAt: 2 });
    } finally {
      await t.close();
    }
  });
});

function signedEvent(fid: number, event: unknown) {
  return createJsonFarcasterSignature({
    fid,
    type: "app_key",
    privateKey: randomBytes(32),
    payload: Buffer.from(JSON.stringify(event)),
  });
}
