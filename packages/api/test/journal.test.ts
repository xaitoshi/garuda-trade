import { describe, expect, it } from "vitest";
import { AuthService, MemoryJournalStore, autoFlagsFor, buildApp, closedTradesOf } from "../src/index.js";
import { makeRig, type Rig } from "./helpers.js";
import { bearer, newWallet, signIn } from "./http-helpers.js";

async function openClose(
  rig: Rig,
  id: string,
  o: { symbol?: string; size?: number; stop?: boolean; move: number; side?: "buy" | "sell" },
) {
  const symbol = o.symbol ?? "SOL";
  const size = o.size ?? 10;
  const side = o.side ?? "buy";
  const mark = (await rig.market.snapshot(symbol)).markPrice;
  const stopLoss = o.stop ? +(side === "buy" ? mark * 0.98 : mark * 1.02).toFixed(2) : undefined;
  const open = await rig.svc.placeOrder(id, { symbol, side, size, type: "market", ...(stopLoss ? { stopLoss } : {}) });
  if (!open.accepted) throw new Error(`open rejected: ${open.reason}`);
  rig.market.setMove(symbol, o.move);
  const close = await rig.svc.placeOrder(id, { symbol, side: side === "buy" ? "sell" : "buy", size, type: "market", reduceOnly: true });
  if (!close.accepted) throw new Error(`close rejected: ${close.reason}`);
  rig.market.setMove(symbol, 0);
  const c = await rig.svc.store.get(id);
  const trades = closedTradesOf(c!);
  return trades[trades.length - 1]!;
}

async function world() {
  const rig = makeRig();
  const alice = newWallet();
  const bob = newWallet();
  const auth = new AuthService({ now: () => rig.clock.t, domain: "garuda.test" });
  const store = new MemoryJournalStore();
  const app = buildApp({ service: rig.svc, auth, rateLimits: false, now: () => rig.clock.t, journal: { store } });
  const aliceTok = await signIn(app, alice);
  const bobTok = await signIn(app, bob);
  const challenge = await rig.svc.create({ tier: "knight", wallet: alice.address, knight: "Pip" });
  return { rig, app, alice, bob, aliceTok, bobTok, challenge, store };
}

describe("journal auto-flags", () => {
  it("flags no_sl when the closed trade never had a stop", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: "WalletA1111111111111111111111111111111111111" });
    const bare = await openClose(rig, c.id, { stop: false, move: 0.01 });
    const stopped = await openClose(rig, c.id, { stop: true, move: 0.01, symbol: "ETH", size: 1 });
    const ch = (await rig.svc.store.get(c.id))!;
    const flags = autoFlagsFor(closedTradesOf(ch));
    expect(flags.get(bare.tradeRef)).toContain("no_sl");
    expect(flags.get(stopped.tradeRef) ?? []).not.toContain("no_sl");
  });

  it("flags revenge_10m when a trade opens within 10 minutes of a realized loss", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: "WalletA1111111111111111111111111111111111111" });
    await openClose(rig, c.id, { stop: false, move: -0.02 });
    rig.clock.t += 5 * 60_000;
    const revenge = await openClose(rig, c.id, { stop: false, move: 0.01 });
    rig.clock.t += 20 * 60_000;
    const later = await openClose(rig, c.id, { stop: false, move: 0.01, symbol: "ETH", size: 1 });
    const flags = autoFlagsFor(closedTradesOf((await rig.svc.store.get(c.id))!));
    expect(flags.get(revenge.tradeRef)).toContain("revenge_10m");
    expect(flags.get(later.tradeRef) ?? []).not.toContain("revenge_10m");
  });

  it("flags sized_up_after_loss when notional is more than 1.5x the prior loss within 30 minutes", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: "WalletA1111111111111111111111111111111111111" });
    await openClose(rig, c.id, { stop: false, move: -0.02, size: 10 });
    rig.clock.t += 8 * 60_000;
    const bigger = await openClose(rig, c.id, { stop: false, move: 0.01, size: 20 });
    rig.clock.t += 40 * 60_000;
    const later = await openClose(rig, c.id, { stop: false, move: 0.01, size: 2, symbol: "ETH" });
    const flags = autoFlagsFor(closedTradesOf((await rig.svc.store.get(c.id))!));
    expect(flags.get(bigger.tradeRef)).toContain("sized_up_after_loss");
    expect(flags.get(later.tradeRef) ?? []).not.toContain("sized_up_after_loss");
  });
});

describe("GET/PUT /journal", () => {
  it("requires a session and never lists another wallet's trades", async () => {
    const w = await world();
    try {
      await openClose(w.rig, w.challenge.id, { stop: false, move: 0.01 });
      const anon = await w.app.inject({ method: "GET", url: "/journal" });
      expect(anon.statusCode).toBe(401);
      const mine = await w.app.inject({ method: "GET", url: "/journal", headers: bearer(w.aliceTok) });
      expect(mine.statusCode).toBe(200);
      expect(mine.json().entries.length).toBe(1);
      const theirs = await w.app.inject({ method: "GET", url: "/journal", headers: bearer(w.bobTok) });
      expect(theirs.statusCode).toBe(200);
      expect(theirs.json().entries).toEqual([]);
    } finally {
      await w.app.close();
    }
  });

  it("upserts tags idempotently and rejects a non-owner", async () => {
    const w = await world();
    try {
      const trade = await openClose(w.rig, w.challenge.id, { stop: false, move: -0.01 });
      const body = { challengeId: w.challenge.id, setup_tags: ["Breakout"], note: "Waited for the reclaim." };
      const first = await w.app.inject({ method: "PUT", url: `/journal/${trade.tradeRef}`, headers: bearer(w.aliceTok), payload: body });
      expect(first.statusCode).toBe(200);
      const second = await w.app.inject({ method: "PUT", url: `/journal/${trade.tradeRef}`, headers: bearer(w.aliceTok), payload: { ...body, setup_tags: ["Breakout", "Trend"] } });
      expect(second.statusCode).toBe(200);
      expect(second.json().id).toBe(first.json().id);
      expect(second.json().setupTags).toEqual(["Breakout", "Trend"]);
      const listed = await w.app.inject({ method: "GET", url: "/journal", headers: bearer(w.aliceTok) });
      expect(listed.json().entries).toHaveLength(1);
      expect(listed.json().entries[0].setupTags).toEqual(["Breakout", "Trend"]);
      const stolen = await w.app.inject({ method: "PUT", url: `/journal/${trade.tradeRef}`, headers: bearer(w.bobTok), payload: body });
      expect(stolen.statusCode).toBe(403);
    } finally {
      await w.app.close();
    }
  });

  it("aggregates summary, byDay, byTag, and byFlag", async () => {
    const w = await world();
    try {
      const win = await openClose(w.rig, w.challenge.id, { stop: true, move: 0.02, size: 10 });
      w.rig.clock.t += 60_000;
      const loss = await openClose(w.rig, w.challenge.id, { stop: false, move: -0.02, size: 10 });
      await w.app.inject({
        method: "PUT",
        url: `/journal/${win.tradeRef}`,
        headers: bearer(w.aliceTok),
        payload: { challengeId: w.challenge.id, setup_tags: ["Trend"] },
      });
      await w.app.inject({
        method: "PUT",
        url: `/journal/${loss.tradeRef}`,
        headers: bearer(w.aliceTok),
        payload: { challengeId: w.challenge.id, setup_tags: ["Impulse"] },
      });
      const res = await w.app.inject({ method: "GET", url: "/journal", headers: bearer(w.aliceTok) });
      const body = res.json();
      expect(body.summary.totalLogged).toBe(2);
      expect(body.summary.winRate).toBe(0.5);
      expect(body.summary.avgWin).toBeGreaterThan(0);
      expect(body.summary.avgLoss).toBeLessThan(0);
      expect(body.summary.profitFactor).toBeGreaterThan(0);
      expect(body.byDay.length).toBeGreaterThan(0);
      expect(body.byTag.map((t: { key: string }) => t.key).sort()).toEqual(["Impulse", "Trend"]);
      expect(body.byFlag.some((f: { key: string }) => f.key === "no_sl")).toBe(true);
      expect(body.summary.mostCostlyLeak?.flag).toBe("no_sl");
      const filtered = await w.app.inject({ method: "GET", url: "/journal?tag=Trend&result=win", headers: bearer(w.aliceTok) });
      expect(filtered.json().entries).toHaveLength(1);
      expect(filtered.json().entries[0].tradeRef).toBe(win.tradeRef);
    } finally {
      await w.app.close();
    }
  });

  it("lands a pending thesis on the next closed trade for that symbol", async () => {
    const w = await world();
    try {
      const pending = await w.app.inject({
        method: "PUT",
        url: "/journal/pending-thesis",
        headers: bearer(w.aliceTok),
        payload: { challengeId: w.challenge.id, symbol: "SOL", thesis: "Reclaim of the open." },
      });
      expect(pending.statusCode).toBe(200);
      await openClose(w.rig, w.challenge.id, { stop: true, move: 0.01 });
      const listed = await w.app.inject({ method: "GET", url: `/journal?challengeId=${w.challenge.id}`, headers: bearer(w.aliceTok) });
      expect(listed.json().entries[0].thesis).toBe("Reclaim of the open.");
    } finally {
      await w.app.close();
    }
  });
});
