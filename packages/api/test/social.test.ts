import { describe, expect, it } from "vitest";
import { FakePayoutExecutor } from "@garuda/chain";
import { createTestDb } from "@garuda/db";
import {
  AuthService,
  InMemoryPayoutStore,
  InMemoryTraderStore,
  MemorySocialStore,
  PayoutService,
  PgSocialStore,
  PgTraderStore,
  buildApp,
  cleanBody,
  mentionsIn,
  rankScore,
  type Payout,
  type SocialStore,
  type TraderStore,
} from "../src/index.js";
import { pngSize } from "../src/farcaster/png.js";
import { parseMiniappEmbed } from "../src/farcaster/page.js";
import { makeRig, type Rig } from "./helpers.js";
import { bearer, newWallet, signIn, type TestWallet } from "./http-helpers.js";

const ADMIN = "admin-token-for-social-tests-000000";

interface Ref {
  accountId: string;
  id: string;
}
const tradeOf = (r: Ref) => ({ kind: "trade", accountId: r.accountId, id: r.id });
const same = (r: Ref) => (t: { source: { accountId: string; fillId: string } }) => t.source.accountId === r.accountId && t.source.fillId === r.id;

interface World {
  rig: Rig;
  app: ReturnType<typeof buildApp>;
  alice: TestWallet;
  bob: TestWallet;
  carol: TestWallet;
  tokens: Record<"alice" | "bob" | "carol", string>;
  fundedId: string;
  evalId: string;
  demoId: string;
  ratedFill: Ref;
  unratedFill: Ref;
  evalFill: Ref;
  demoFill: Ref;
  paymentStore: InMemoryPayoutStore;
  close: () => Promise<void>;
}

async function closeTrade(rig: Rig, id: string, o: { stop: boolean; move: number; symbol?: string }) {
  const symbol = o.symbol ?? "SOL";
  const mark = (await rig.market.snapshot(symbol)).markPrice;
  const size = symbol === "ETH" ? 1 : 10;
  const buy = await rig.svc.placeOrder(id, { symbol, side: "buy", size, type: "market", ...(o.stop ? { stopLoss: +(mark * 0.98).toFixed(2) } : {}) });
  if (!buy.accepted) throw new Error(`buy rejected: ${buy.reason}`);
  rig.market.setMove(symbol, o.move);
  const sell = await rig.svc.placeOrder(id, { symbol, side: "sell", size, type: "market", reduceOnly: true });
  if (!sell.accepted) throw new Error(`sell rejected: ${sell.reason}`);
  rig.market.setMove(symbol, 0);
  rig.clock.t += 60_000;
  return { accountId: id, id: [...sell.state.recentFills].reverse().find((f) => f.closedSize > 0)!.id };
}

async function world(kind: "memory" | "pg", o: { limits?: Parameters<typeof buildApp>[0]["social"] } = {}): Promise<World> {
  const rig = makeRig();
  rig.clock.t = Date.UTC(2026, 11, 10, 4, 0, 0);
  const alice = newWallet();
  const bob = newWallet();
  const carol = newWallet();
  const funded = await rig.svc.create({ tier: "knight", stage: "funded", wallet: alice.address, knight: "Pip" });
  const evaluation = await rig.svc.create({ tier: "squire", stage: "evaluation", wallet: alice.address, knight: "Sprout" });
  const demo = await rig.svc.create({ tier: "demo", wallet: alice.address, knight: "Dummy" });
  const ratedFill = await closeTrade(rig, funded.id, { stop: true, move: 0.01 });
  const unratedFill = await closeTrade(rig, funded.id, { stop: false, move: -0.005, symbol: "ETH" });
  const evalFill = await closeTrade(rig, evaluation.id, { stop: true, move: 0.01 });
  const demoFill = await closeTrade(rig, demo.id, { stop: true, move: 0.01 });

  const paymentStore = new InMemoryPayoutStore();
  const payouts = new PayoutService({ service: rig.svc, store: paymentStore, executor: new FakePayoutExecutor(), now: () => rig.clock.t });
  let social: SocialStore;
  let traders: TraderStore;
  let close = async () => {};
  if (kind === "pg") {
    const t = await createTestDb();
    social = new PgSocialStore(t.db);
    traders = new PgTraderStore(t.db);
    close = t.close;
  } else {
    social = new MemorySocialStore();
    traders = new InMemoryTraderStore();
  }
  const auth = new AuthService({ now: () => rig.clock.t, domain: "garuda.test" });
  const app = buildApp({
    service: rig.svc,
    payouts,
    traders,
    auth,
    adminToken: ADMIN,
    rateLimits: false,
    now: () => rig.clock.t,
    miniapp: { origin: "https://garuda.markets" },
    social: { store: social, ...(o.limits ?? {}) },
  });
  const tokens = { alice: await signIn(app, alice), bob: await signIn(app, bob), carol: await signIn(app, carol) };
  return { rig, app, alice, bob, carol, tokens, fundedId: funded.id, evalId: evaluation.id, demoId: demo.id, ratedFill, unratedFill, evalFill, demoFill, paymentStore, close };
}

function paidPayout(w: World, over: Partial<Payout> = {}): Payout {
  const t = w.rig.clock.t;
  return {
    id: "pay_social_1",
    challengeId: w.fundedId,
    wallet: w.alice.address,
    status: "paid",
    sweepUsd: 150,
    amountUsd: 120,
    amountBaseUnits: "120000000",
    firmShareUsd: 30,
    split: 0.8,
    autoMaxUsd: 1000,
    autoApproved: true,
    debited: true,
    executor: "fake",
    attempts: 1,
    signature: "5".repeat(64),
    paidAt: t,
    createdAt: t,
    updatedAt: t,
    ...over,
  };
}

async function join(w: World, who: "alice" | "bob" | "carol", handle: string, displayName?: string) {
  const r = await w.app.inject({ method: "POST", url: "/social/me", headers: bearer(w.tokens[who]), payload: { handle, ...(displayName ? { displayName } : {}) } });
  expect(r.statusCode, r.body).toBe(200);
  return r.json();
}

const post = (w: World, who: "alice" | "bob" | "carol", payload: object) => w.app.inject({ method: "POST", url: "/social/posts", headers: bearer(w.tokens[who]), payload });

describe("social helpers", () => {
  it("cleans bodies and finds mentions", () => {
    expect(cleanBody("  hi\u0000 there\u202e\r\n\r\n\r\n\nok  ")).toBe("hi there\n\nok");
    expect(mentionsIn("gm @Alice and @bob_1, mail a@b.com @alice")).toEqual(["alice", "bob_1"]);
  });

  it("ranks verified, engaged, fresh posts first", () => {
    const now = 10 * 3_600_000;
    const base = { likeCount: 0, replyCount: 0, repostCount: 0, createdAt: now, card: null };
    const verified = { ...base, card: { verification: "T1" } as never };
    expect(rankScore(verified, now)).toBeGreaterThan(rankScore(base, now));
    expect(rankScore({ ...base, likeCount: 3 }, now)).toBeGreaterThan(rankScore(base, now));
    expect(rankScore({ ...base, createdAt: 0 }, now)).toBeLessThan(rankScore(base, now));
  });
});

describe.each(["memory", "pg"] as const)("garuda social (%s)", (kind) => {
  it("needs a session to write and a handle to post", async () => {
    const w = await world(kind);
    try {
      expect((await w.app.inject({ method: "POST", url: "/social/posts", payload: { body: "gm" } })).statusCode).toBe(401);
      const r = await post(w, "alice", { body: "gm" });
      expect(r.statusCode).toBe(403);
      expect(r.json().error).toBe("handle_required");
      const me = await join(w, "alice", "alice", "Alice");
      expect(me).toMatchObject({ handle: "alice", displayName: "Alice", joined: true, unread: 0 });
      expect((await post(w, "alice", { body: "gm" })).statusCode).toBe(201);
      // Reads are public.
      const feed = await w.app.inject({ method: "GET", url: "/social/feed" });
      expect(feed.statusCode).toBe(200);
      expect(feed.json().items.map((p: { body: string }) => p.body)).toEqual(["gm"]);
      expect(feed.json().items[0].viewer).toBeNull();
    } finally {
      await w.close();
    }
  });

  it("builds trade cards from Garuda's own fills and ignores client numbers", async () => {
    const w = await world(kind);
    try {
      await join(w, "alice", "alice");
      const attach = (await w.app.inject({ method: "GET", url: "/social/me/attachable", headers: bearer(w.tokens.alice) })).json();
      expect(attach.trades).toHaveLength(3);
      for (const r of [w.ratedFill, w.unratedFill, w.evalFill]) expect(attach.trades.some(same(r))).toBe(true);
      expect(attach.trades.some(same(w.demoFill))).toBe(false);

      // Extra fields are rejected outright, so a client cannot send its own P&L.
      expect((await post(w, "alice", { body: "x", card: { ...tradeOf(w.ratedFill), pnlUsd: 99999 } })).statusCode).toBe(400);

      const r = await post(w, "alice", { body: "clean long", card: tradeOf(w.ratedFill) });
      expect(r.statusCode, r.body).toBe(201);
      const card = r.json().card;
      const { source: _src, ...source } = attach.trades.find(same(w.ratedFill));
      expect(card).toEqual(source);
      expect(card.source).toBeUndefined();
      expect(card).toMatchObject({ kind: "trade", verification: "T1", stage: "funded", stageLabel: "Funded", pair: "SOL", side: "long" });
      expect(card.r).toBeGreaterThan(0);
      expect(card.accountId).toBeUndefined(); // the account is not listed

      const noStop = await post(w, "alice", { body: "no stop on this one", card: tradeOf(w.unratedFill) });
      expect(noStop.statusCode, noStop.body).toBe(201);
      expect(noStop.json().card.r).toBeNull();

      expect((await post(w, "alice", { body: "again", card: tradeOf(w.ratedFill) })).json().error).toBe("card_already_posted");
      expect((await post(w, "alice", { body: "demo", card: tradeOf(w.demoFill) })).statusCode).toBe(404);

      // Bob cannot attach Alice's trade.
      await join(w, "bob", "bob");
      expect((await post(w, "bob", { body: "stolen", card: tradeOf(w.evalFill) })).statusCode).toBe(404);

      const chall = await post(w, "alice", { body: "eval grind", card: tradeOf(w.evalFill) });
      expect(chall.json().card.stageLabel).toBe("Challenge");

      const funded = (await w.app.inject({ method: "GET", url: "/social/feed?tab=funded" })).json();
      const challenges = (await w.app.inject({ method: "GET", url: "/social/feed?tab=challenges" })).json();
      expect(funded.items.map((p: { body: string }) => p.body).sort()).toEqual(["clean long", "no stop on this one"]);
      expect(challenges.items.map((p: { body: string }) => p.body)).toEqual(["eval grind"]);
    } finally {
      await w.close();
    }
  });

  it("attaches an open position, hydrates live uPnL, and closes the card after the fill", async () => {
    const w = await world(kind);
    try {
      await join(w, "alice", "alice");
      await join(w, "bob", "bob");
      const mark = (await w.rig.market.snapshot("SOL")).markPrice;
      const buy = await w.rig.svc.placeOrder(w.fundedId, { symbol: "SOL", side: "buy", size: 8, type: "market" });
      expect(buy.accepted).toBe(true);

      const attach = (await w.app.inject({ method: "GET", url: "/social/me/attachable", headers: bearer(w.tokens.alice) })).json();
      expect(attach.liveTrades).toHaveLength(1);
      expect(attach.liveTrades[0]).toMatchObject({ kind: "live_trade", symbol: "SOL", side: "long", status: "live", knight: "Pip" });
      expect(attach.liveTrades[0].source).toEqual({ challengeId: w.fundedId, symbol: "SOL" });
      expect(JSON.stringify(attach)).not.toContain(w.alice.address);

      expect((await post(w, "bob", { body: "stolen live", card: { kind: "live_trade", challengeId: w.fundedId, symbol: "SOL" } })).statusCode).toBe(404);
      expect((await post(w, "alice", { body: "nope", card: { kind: "live_trade", challengeId: w.fundedId, symbol: "SOL", upnlUsd: 999 } })).statusCode).toBe(400);

      const created = await post(w, "alice", { body: "watching this live", card: { kind: "live_trade", challengeId: w.fundedId, symbol: "SOL" } });
      expect(created.statusCode, created.body).toBe(201);
      expect(created.json().card).toMatchObject({ kind: "live_trade", status: "live", symbol: "SOL", side: "long" });
      expect(created.json().card.accountId).toBeUndefined();
      expect(created.body).not.toContain(w.alice.address);

      w.rig.market.setMove("SOL", 0.02);
      await w.rig.svc.tick(w.fundedId);
      const live = (await w.app.inject({ method: "GET", url: `/social/posts/${created.json().id}` })).json().post.card;
      expect(live.status).toBe("live");
      expect(live.mark).toBeGreaterThan(mark);
      expect(live.upnlUsd).toBeGreaterThan(0);
      expect(live.roePct).toBeGreaterThan(0);

      const sell = await w.rig.svc.placeOrder(w.fundedId, { symbol: "SOL", side: "sell", size: 8, type: "market", reduceOnly: true });
      expect(sell.accepted).toBe(true);
      w.rig.market.setMove("SOL", 0);
      const closed = (await w.app.inject({ method: "GET", url: `/social/posts/${created.json().id}` })).json().post.card;
      expect(closed.status).toBe("closed");
      expect(closed.closedPnlUsd).toBeGreaterThan(0);
      expect((await post(w, "alice", { body: "already flat", card: { kind: "live_trade", challengeId: w.fundedId, symbol: "SOL" } })).statusCode).toBe(404);

      const feed = (await w.app.inject({ method: "GET", url: "/social/feed" })).json();
      expect(feed.items.some((p: { card?: { kind: string; status: string } }) => p.card?.kind === "live_trade" && p.card.status === "closed")).toBe(true);
    } finally {
      await w.close();
    }
  });

  it("sets a profile photo on join, updates and clears it later, and rejects bad images", async () => {
    const w = await world(kind);
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    try {
      const joined = await w.app.inject({ method: "POST", url: "/social/me", headers: bearer(w.tokens.alice), payload: { handle: "alice", displayName: "Alice", avatar: png } });
      expect(joined.statusCode, joined.body).toBe(200);
      expect(joined.json().avatarUrl).toMatch(/^\/social\/avatars\/alice\?v=/);
      const photo = await w.app.inject({ method: "GET", url: joined.json().avatarUrl });
      expect(photo.statusCode).toBe(200);
      expect(photo.headers["content-type"]).toBe("image/png");
      expect(photo.headers["x-content-type-options"]).toBe("nosniff");
      const profile = (await w.app.inject({ method: "GET", url: "/social/profiles/alice" })).json();
      expect(profile.avatarUrl).toBe(joined.json().avatarUrl);

      const svg = await w.app.inject({ method: "POST", url: "/social/me", headers: bearer(w.tokens.alice), payload: { avatar: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjwvc3ZnPg==" } });
      expect(svg.statusCode).toBe(415);
      const html = Buffer.from("<html><script>alert(1)</script></html>").toString("base64");
      expect((await w.app.inject({ method: "POST", url: "/social/me", headers: bearer(w.tokens.alice), payload: { avatar: html } })).statusCode).toBe(415);
      const huge = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(130_000)]).toString("base64");
      expect((await w.app.inject({ method: "POST", url: "/social/me", headers: bearer(w.tokens.alice), payload: { avatar: huge } })).statusCode).toBe(413);

      const cleared = await w.app.inject({ method: "POST", url: "/social/me", headers: bearer(w.tokens.alice), payload: { avatar: null } });
      expect(cleared.statusCode).toBe(200);
      expect(cleared.json().avatarUrl).toBeNull();
      expect((await w.app.inject({ method: "GET", url: "/social/avatars/alice" })).statusCode).toBe(404);

      const again = await w.app.inject({ method: "POST", url: "/social/me", headers: bearer(w.tokens.alice), payload: { avatar: png } });
      expect(again.json().avatarUrl).toMatch(/\/social\/avatars\/alice/);
      await w.app.inject({ method: "POST", url: "/social/posts", headers: bearer(w.tokens.alice), payload: { body: "photo check" } });
      const feed = (await w.app.inject({ method: "GET", url: "/social/feed" })).json();
      expect(feed.items[0].author.avatarUrl).toMatch(/\/social\/avatars\/alice/);
      expect(JSON.stringify(feed)).not.toContain(w.alice.address);
    } finally {
      await w.close();
    }
  });

  it("shows live evaluation account stats on a profile with no funded accounts", async () => {
    const w = await world(kind);
    try {
      await join(w, "carol", "carol", "Carol");
      const evaluation = await w.rig.svc.create({ tier: "squire", stage: "evaluation", wallet: w.carol.address, knight: "Sprout" });
      const mark = (await w.rig.market.snapshot("SOL")).markPrice;
      const buy = await w.rig.svc.placeOrder(evaluation.id, { symbol: "SOL", side: "buy", size: 4, type: "market" });
      expect(buy.accepted).toBe(true);
      w.rig.market.setMove("SOL", 0.02);
      await w.rig.svc.tick(evaluation.id);
      const p = (await w.app.inject({ method: "GET", url: "/social/profiles/carol" })).json();
      expect(p.funded).toBeNull();
      expect(p.stats.fundedAccounts).toBe(0);
      expect(p.stats.activeChallenges).toBe(1);
      expect(p.stats.rows).toHaveLength(1);
      expect(p.stats.rows[0]).toMatchObject({ knight: "Sprout", tier: "squire", stage: "evaluation", stageLabel: "Evaluation", status: "active" });
      expect(p.stats.rows[0].equity).toBeGreaterThan(0);
      expect(p.stats.rows[0].returnPct).toBeGreaterThan(0);
      expect(p.stats.bestReturnPct).toBe(p.stats.rows[0].returnPct);
      expect(p.stats.equityUsd).toBe(p.stats.rows[0].equity);
      expect(JSON.stringify(p)).not.toContain(w.carol.address);
      expect(mark).toBeGreaterThan(0);
    } finally {
      w.rig.market.setMove("SOL", 0);
      await w.close();
    }
  });

  it("shows profile stats from real data and an empty payouts state until one is paid", async () => {
    const w = await world(kind);
    try {
      await join(w, "alice", "alice", "Alice");
      const p = (await w.app.inject({ method: "GET", url: "/social/profiles/alice" })).json();
      expect(p).toMatchObject({ handle: "alice", displayName: "Alice", joined: true, verified: true, funded: { accountSize: expect.any(Number), tier: "knight" } });
      expect(p.stats).toMatchObject({ scope: "all", accounts: 2, closedTrades: 3, ratedTrades: 2, fundedAccounts: 1, activeChallenges: 1, challengesPassed: 0, payouts: null });
      expect(p.stats.rows.map((r: { stage: string }) => r.stage).sort()).toEqual(["evaluation", "funded"]);
      expect(JSON.stringify(p.stats.rows)).not.toContain(w.alice.address);
      expect(p.stats.avgR).not.toBeNull();
      expect(p.stats.winRate).toBeCloseTo(2 / 3, 3);
      const empty = (await w.app.inject({ method: "GET", url: "/social/profiles/alice/payouts" })).json();
      expect(empty).toEqual({ items: [], ledger: true });

      await w.paymentStore.create(paidPayout(w), { type: "paid", ts: w.rig.clock.t, data: {} });
      await w.paymentStore.create(paidPayout(w, { id: "pay_pending", status: "pending_review" as Payout["status"], signature: undefined, paidAt: undefined }), { type: "requested", ts: w.rig.clock.t, data: {} });
      const after = (await w.app.inject({ method: "GET", url: "/social/profiles/alice" })).json();
      expect(after.stats.payouts).toEqual({ count: 1, totalUsd: 120 });
      const list = (await w.app.inject({ method: "GET", url: "/social/profiles/alice/payouts" })).json();
      expect(list.items).toHaveLength(1);
      expect(list.items[0]).toMatchObject({ kind: "payout", amountUsd: 120, verification: "T1" });
      // The payout transaction names the destination wallet, so it only shows when the owner chose showWallet.
      expect(list.items[0].explorerUrl).toBeUndefined();
      await w.rig.svc.setListing(w.fundedId, { listed: true, showWallet: true });
      const shown = (await w.app.inject({ method: "GET", url: "/social/profiles/alice/payouts" })).json();
      expect(shown.items[0].explorerUrl).toMatch(/^https:\/\//);

      const pay = await post(w, "alice", { body: "first payout", card: { kind: "payout", id: "pay_social_1" } });
      expect(pay.statusCode, pay.body).toBe(201);
      expect(pay.json().card).toMatchObject({ kind: "payout", amountUsd: 120 });
      expect((await post(w, "alice", { body: "pending", card: { kind: "payout", id: "pay_pending" } })).statusCode).toBe(404);

      // A trader who never joined Social shows listed accounts only.
      await w.app.inject({ method: "PUT", url: "/account/handle", headers: bearer(w.tokens.carol), payload: { handle: "carol" } });
      const carol = (await w.app.inject({ method: "GET", url: "/social/profiles/carol" })).json();
      expect(carol).toMatchObject({ joined: false, verified: false, stats: { scope: "listed", accounts: 0, avgR: null, winRate: null, payouts: null } });
      expect((await w.app.inject({ method: "GET", url: "/social/profiles/nobody" })).statusCode).toBe(404);
    } finally {
      await w.close();
    }
  });

  it("likes, reposts, bookmarks, replies, follows, and notifies", async () => {
    const w = await world(kind);
    try {
      await join(w, "alice", "alice");
      await join(w, "bob", "bob");
      const a = (await post(w, "alice", { body: "hello @bob" })).json();
      const tokenB = bearer(w.tokens.bob);
      for (let i = 0; i < 2; i++) await w.app.inject({ method: "POST", url: `/social/posts/${a.id}/like`, headers: tokenB });
      await w.app.inject({ method: "POST", url: `/social/posts/${a.id}/repost`, headers: tokenB });
      await w.app.inject({ method: "POST", url: `/social/posts/${a.id}/bookmark`, headers: tokenB });
      const reply = await w.app.inject({ method: "POST", url: "/social/posts", headers: tokenB, payload: { body: "gm back", parentId: a.id } });
      expect(reply.statusCode).toBe(201);
      expect(reply.json().replyTo).toBe("alice");
      // Self actions do not notify.
      await w.app.inject({ method: "POST", url: `/social/posts/${a.id}/like`, headers: bearer(w.tokens.alice) });
      expect((await w.app.inject({ method: "POST", url: `/social/posts/${a.id}/repost`, headers: bearer(w.tokens.alice) })).statusCode).toBe(400);

      const thread = (await w.app.inject({ method: "GET", url: `/social/posts/${a.id}`, headers: tokenB })).json();
      expect(thread.post.counts).toMatchObject({ likes: 2, reposts: 1, replies: 1 });
      expect(thread.post.viewer).toEqual({ liked: true, reposted: true, bookmarked: true, mine: false });
      expect(thread.replies.map((r: { body: string }) => r.body)).toEqual(["gm back"]);

      const marks = (await w.app.inject({ method: "GET", url: "/social/bookmarks", headers: tokenB })).json();
      expect(marks.items.map((p: { id: string }) => p.id)).toEqual([a.id]);

      await w.app.inject({ method: "DELETE", url: `/social/posts/${a.id}/like`, headers: tokenB });
      expect((await w.app.inject({ method: "GET", url: `/social/posts/${a.id}` })).json().post.counts.likes).toBe(1);

      expect((await w.app.inject({ method: "POST", url: "/social/follows/bob", headers: tokenB })).json().error).toBe("self_follow");
      const f = await w.app.inject({ method: "POST", url: "/social/follows/alice", headers: tokenB });
      expect(f.json()).toMatchObject({ handle: "alice", following: true, counts: { followers: 1, following: 0 } });
      const prof = (await w.app.inject({ method: "GET", url: "/social/profiles/alice", headers: tokenB })).json();
      expect(prof.viewer).toEqual({ following: true, self: false });
      expect((await w.app.inject({ method: "GET", url: "/social/profiles/alice/followers" })).json().items.map((x: { handle: string }) => x.handle)).toEqual(["bob"]);

      const notes = (await w.app.inject({ method: "GET", url: "/social/notifications", headers: bearer(w.tokens.alice) })).json();
      expect(notes.items.map((n: { kind: string }) => n.kind).sort()).toEqual(["follow", "like", "reply", "repost"]);
      expect(notes.unread).toBe(4);
      const bobNotes = (await w.app.inject({ method: "GET", url: "/social/notifications", headers: tokenB })).json();
      expect(bobNotes.items.map((n: { kind: string; actor: string }) => [n.kind, n.actor])).toEqual([["mention", "alice"]]);
      await w.app.inject({ method: "POST", url: "/social/notifications/read", headers: bearer(w.tokens.alice) });
      expect((await w.app.inject({ method: "GET", url: "/social/me", headers: bearer(w.tokens.alice) })).json().unread).toBe(0);

      const views = await w.app.inject({ method: "POST", url: "/social/posts/views", headers: tokenB, payload: { ids: [a.id, a.id] } });
      expect(views.json()).toEqual({ counted: 1 });
      await w.app.inject({ method: "POST", url: "/social/posts/views", headers: tokenB, payload: { ids: [a.id] } });
      expect((await w.app.inject({ method: "GET", url: `/social/posts/${a.id}` })).json().post.counts.views).toBe(1);
    } finally {
      await w.close();
    }
  });

  it("builds the Following feed from follows and reposts", async () => {
    const w = await world(kind);
    try {
      await join(w, "alice", "alice");
      await join(w, "bob", "bob");
      await join(w, "carol", "carol");
      expect((await w.app.inject({ method: "GET", url: "/social/feed?tab=following" })).statusCode).toBe(401);
      const c1 = (await post(w, "carol", { body: "carol original" })).json();
      w.rig.clock.t += 1000;
      await post(w, "alice", { body: "alice one" });
      w.rig.clock.t += 1000;
      await post(w, "bob", { body: "bob self" });
      await w.app.inject({ method: "POST", url: "/social/follows/alice", headers: bearer(w.tokens.bob) });
      w.rig.clock.t += 1000;
      await w.app.inject({ method: "POST", url: `/social/posts/${c1.id}/repost`, headers: bearer(w.tokens.alice) });
      const feed = (await w.app.inject({ method: "GET", url: "/social/feed?tab=following", headers: bearer(w.tokens.bob) })).json();
      expect(feed.items.map((p: { body: string; repostedBy?: string }) => [p.body, p.repostedBy ?? null])).toEqual([
        ["carol original", "alice"],
        ["bob self", null],
        ["alice one", null],
      ]);
    } finally {
      await w.close();
    }
  });

  it("guards against spam and lets authors and admins remove posts", async () => {
    const w = await world(kind, { limits: { limits: { posts: { limit: 3, windowMs: 60_000 }, actions: { limit: 100, windowMs: 60_000 }, views: { limit: 100, windowMs: 60_000 } } } });
    try {
      await join(w, "alice", "alice");
      await join(w, "bob", "bob");
      expect((await post(w, "alice", { body: "x".repeat(501) })).json().error).toBe("body_too_long");
      expect((await post(w, "alice", { body: "   " })).json().error).toBe("body_required");
      expect((await post(w, "alice", { body: "https://a.com https://b.com https://c.com" })).json().error).toBe("too_many_links");
      expect((await post(w, "alice", { body: "@a1 @a2 @a3 @a4 @a5 @a6" })).json().error).toBe("too_many_mentions");
      const first = await post(w, "alice", { body: "same thing" });
      expect(first.statusCode).toBe(201);
      expect((await post(w, "alice", { body: "same thing" })).json().error).toBe("duplicate_post");
      expect((await post(w, "alice", { body: "two" })).statusCode).toBe(201);
      expect((await post(w, "alice", { body: "three" })).statusCode).toBe(201);
      const limited = await post(w, "alice", { body: "four" });
      expect(limited.statusCode).toBe(429);
      expect(limited.json().error).toBe("rate_limited");

      const id = first.json().id;
      expect((await w.app.inject({ method: "DELETE", url: `/social/posts/${id}`, headers: bearer(w.tokens.bob) })).statusCode).toBe(403);
      const hide = await w.app.inject({ method: "POST", url: `/admin/social/posts/${id}/hide`, headers: { authorization: `Bearer ${ADMIN}` }, payload: { hidden: true } });
      expect(hide.json()).toEqual({ id, hidden: true });
      expect((await w.app.inject({ method: "POST", url: `/admin/social/posts/${id}/hide`, headers: bearer(w.tokens.bob), payload: {} })).statusCode).toBe(401);
      expect((await w.app.inject({ method: "GET", url: `/social/posts/${id}` })).statusCode).toBe(404);
      const two = (await w.app.inject({ method: "GET", url: "/social/feed" })).json().items.find((p: { body: string }) => p.body === "two");
      expect((await w.app.inject({ method: "DELETE", url: `/social/posts/${two.id}`, headers: bearer(w.tokens.alice) })).json()).toEqual({ id: two.id, deleted: true });
      expect((await w.app.inject({ method: "GET", url: "/social/feed" })).json().items.map((p: { body: string }) => p.body)).toEqual(["three"]);
    } finally {
      await w.close();
    }
  });

  it("never puts a wallet in a public response and serves share previews", async () => {
    const w = await world(kind);
    try {
      await join(w, "alice", "alice", "Alice");
      await join(w, "bob", "bob");
      await w.paymentStore.create(paidPayout(w), { type: "paid", ts: w.rig.clock.t, data: {} });
      const tp = (await post(w, "alice", { body: "trade", card: tradeOf(w.ratedFill) })).json();
      await post(w, "alice", { body: "payout", card: { kind: "payout", id: "pay_social_1" } });
      await w.app.inject({ method: "POST", url: "/social/follows/alice", headers: bearer(w.tokens.bob) });
      await w.app.inject({ method: "POST", url: `/social/posts/${tp.id}/like`, headers: bearer(w.tokens.bob) });
      const urls = [
        "/social/feed",
        "/social/feed?tab=funded",
        "/social/feed?tab=following",
        `/social/posts/${tp.id}`,
        "/social/profiles/alice",
        "/social/profiles/alice/posts",
        "/social/profiles/alice/trades",
        "/social/profiles/alice/payouts",
        "/social/profiles/alice/followers",
        "/social/profiles/bob/following",
        "/social/notifications",
        "/social/search?q=ali",
        "/social/me",
        "/social/me/attachable",
        `/social/share/${tp.id}`,
      ];
      for (const url of urls) {
        for (const who of ["alice", "bob"] as const) {
          const r = await w.app.inject({ method: "GET", url, headers: bearer(w.tokens[who]) });
          expect(r.statusCode, `${url} ${r.body}`).toBe(200);
          for (const wallet of [w.alice.address, w.bob.address]) expect(r.body.includes(wallet), url).toBe(false);
        }
      }
      const search = (await w.app.inject({ method: "GET", url: "/social/search?q=ali" })).json();
      expect(search.items.map((a: { handle: string }) => a.handle)).toContain("alice");

      const share = await w.app.inject({ method: "GET", url: `/social/share/${tp.id}` });
      expect(share.headers["content-type"]).toMatch(/text\/html/);
      expect(share.body).toContain(`og:image" content="https://garuda.markets/social/og/post/${tp.id}.png"`);
      expect(share.body).toContain(`url=/social/p/${tp.id}`);
      expect(parseMiniappEmbed(share.body).button.action.url).toBe(`https://garuda.markets/social/p/${tp.id}`);
      const png = await w.app.inject({ method: "GET", url: `/social/og/post/${tp.id}.png` });
      expect(png.headers["content-type"]).toBe("image/png");
      expect(pngSize(png.rawPayload)).toEqual({ width: 1200, height: 800 });
      expect((await w.app.inject({ method: "GET", url: "/social/share/nope" })).statusCode).toBe(200);
    } finally {
      await w.close();
    }
  });
});
