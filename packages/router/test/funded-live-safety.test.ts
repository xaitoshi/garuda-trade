import { describe, expect, it } from "vitest";
import { getSolanaErrorFromTransactionError } from "@solana/kit";
import { createTestDb } from "@garuda/db";
import { DevnetPhoenixVenue, quoteToUsd } from "../src/devnet-venue.js";
import { PgFundedLiveStore } from "../src/funded-live-pg.js";
import {
  FundedLiveRouter,
  InMemoryFundedLiveStore,
  MockFundedVenue,
  VenueError,
  VenueUnconfirmedError,
  assertFundedLiveEndpoint,
  fundedLiveConfigFromEnv,
  safeLog,
  type FundedLiveOrder,
  type FundedLiveStore,
  type VenueLookup,
  type VenueOrder,
} from "../src/funded-live.js";
import { computeBudgetIxs, customErrorCode, sendOnce } from "../src/venue-send.js";

const cfg = fundedLiveConfigFromEnv({ FUNDED_LIVE_ROUTING: "true", FUNDED_LIVE_DRY_RUN: "false", FUNDED_LIVE_MARKETS: "SOL,BTC,GOLD" });

const order = (over: Partial<FundedLiveOrder> = {}): FundedLiveOrder => ({
  challengeId: "a", clientOrderId: "c1", symbol: "SOL", side: "buy", size: 1, reduceOnly: false, refPrice: 50, positionSize: 0, accountSizeUsd: 5_000, ...over,
});

async function rig(venue: MockFundedVenue, over: { store?: FundedLiveStore; now?: () => number; traderPositions?: () => Promise<Record<string, Record<string, number>>>; driftRecheckMs?: number } = {}) {
  const store = over.store ?? new InMemoryFundedLiveStore();
  const r = new FundedLiveRouter({ config: cfg, venue, log: () => undefined, ...over, store });
  for (const id of ["a", "b"]) {
    await r.assign({ challengeId: id, accountSizeUsd: 5_000 });
    await r.activateAccount(id, "test");
  }
  return { r, store };
}

/** The order fills on Phoenix, and the answer is lost `times` times. */
class LostAnswerVenue extends MockFundedVenue {
  sends = 0;
  times = 1;
  answer: VenueLookup = { state: "unknown" };
  override async place(o: VenueOrder) {
    this.sends += 1;
    const res = await super.place({ ...o, clientOrderId: `${o.clientOrderId}#${this.sends}` });
    if (this.sends <= this.times) throw new VenueUnconfirmedError("socket closed", res.signature);
    return res;
  }
  async lookup() {
    return this.answer;
  }
}

describe("one order is never sent twice", () => {
  it("stops after an unconfirmed send, pauses new exposure, and books the fill once it is known", async () => {
    const venue = new LostAnswerVenue();
    const { r, store } = await rig(venue);
    expect(await r.submit(order())).toEqual({ ok: false, reason: "venue_unconfirmed" });
    expect(venue.sends).toBe(1);
    expect(venue.book.SOL).toBe(1);
    expect((await store.pending())[0]).toMatchObject({ status: "pending", signature: "sig_1" });
    expect(await r.submit(order())).toEqual({ ok: false, reason: "venue_unconfirmed" });
    expect(await r.submit(order({ clientOrderId: "c2" }))).toMatchObject({ ok: false, reason: "account_halted" });
    expect(venue.sends).toBe(1);
    venue.answer = { state: "filled", price: 51, size: 1 };
    expect(await r.submit(order())).toMatchObject({ ok: true, price: 51, size: 1, signature: "sig_1" });
    expect(venue.sends).toBe(1);
    expect(await store.pending()).toEqual([]);
  });

  it("does not resend after an error that says nothing about the order", async () => {
    const venue = new MockFundedVenue();
    venue.failTimes = 9;
    venue.error = new Error("fetch failed");
    const { r } = await rig(venue);
    expect(await r.submit(order())).toEqual({ ok: false, reason: "venue_unconfirmed" });
    expect(venue.calls).toHaveLength(1);
  });

  it("sends a close again only when the first one is known not to have landed, or has had two minutes", async () => {
    let now = 1_000_000;
    const venue = new LostAnswerVenue();
    venue.times = 0;
    const { r } = await rig(venue, { now: () => now });
    await r.submit(order());
    venue.times = 2;
    const close = order({ clientOrderId: "x1", side: "sell", reduceOnly: true, positionSize: 1 });
    expect(await r.submit(close)).toMatchObject({ reason: "venue_unconfirmed" });
    expect(await r.submit({ ...close, clientOrderId: "x2" })).toMatchObject({ reason: "venue_unconfirmed" });
    expect(venue.sends).toBe(2);
    now += 120_001;
    expect(await r.submit({ ...close, clientOrderId: "x3" })).toMatchObject({ ok: true });
    expect(venue.sends).toBe(3);

    const dropped = new LostAnswerVenue();
    dropped.answer = { state: "dropped" };
    const second = await rig(dropped);
    await second.r.submit(order({ side: "sell", reduceOnly: true, positionSize: 1 }));
    expect(await second.r.submit(order({ side: "sell", reduceOnly: true, positionSize: 1, clientOrderId: "again" }))).toMatchObject({ ok: true });
    expect(dropped.sends).toBe(2);
  });

  it("keeps the fill when the database write fails", async () => {
    const venue = new MockFundedVenue();
    const store = new InMemoryFundedLiveStore();
    const { r } = await rig(venue, { store });
    store.insert = async () => {
      throw new Error("db down");
    };
    expect(await r.submit(order())).toMatchObject({ ok: true, size: 1 });
    expect(venue.calls).toHaveLength(1);
    expect((await r.account("a"))?.halted).toBe(true);
  });

  it("writes a live row next to a dry-run row with the same key", async () => {
    const t = await createTestDb();
    try {
      const store = new PgFundedLiveStore(t.db);
      const dry = new FundedLiveRouter({ config: { ...cfg, dryRun: true }, store, log: () => undefined });
      await dry.recordDryRun(order());
      const venue = new MockFundedVenue();
      const { r } = await rig(venue, { store });
      expect(await r.submit(order())).toMatchObject({ ok: true });
      expect(venue.calls).toHaveLength(1);
      expect((await store.list("a")).map((x) => x.status).sort()).toEqual(["dry_run", "sent"]);
      const lost = new LostAnswerVenue();
      const two = new FundedLiveRouter({ config: cfg, store, venue: lost, log: () => undefined });
      await two.submit(order({ challengeId: "b", clientOrderId: "p", symbol: "BTC" }));
      lost.answer = { state: "filled", price: 60, size: 1 };
      await two.reconcile();
      expect(await store.pending()).toEqual([]);
      expect((await store.list("b"))[0]).toMatchObject({ status: "sent", price: 60, size: 1, notional: 60 });
    } finally {
      await t.close();
    }
  });
});

describe("fills and keys", () => {
  it("an order that matched nothing does not block the same key", async () => {
    const venue = new MockFundedVenue();
    venue.place = async (o) => {
      venue.calls.push(o);
      return venue.calls.length === 1 ? { signature: "empty", price: 0, size: 0 } : { signature: "full", price: 50, size: o.size };
    };
    const { r } = await rig(venue);
    expect(await r.submit(order())).toMatchObject({ ok: true, size: 0 });
    expect(await r.submit(order())).toMatchObject({ ok: true, size: 1, signature: "full" });
  });

  it("books a fill whose price is not published yet, at the reference price", async () => {
    const venue = new MockFundedVenue();
    venue.fillPrice = 0;
    const { r, store } = await rig(venue);
    expect(await r.submit(order({ refPrice: 48 }))).toMatchObject({ ok: true, size: 1, price: 48 });
    expect((await r.account("a"))?.positions).toEqual([{ symbol: "SOL", size: 1, price: 48 }]);
    expect((await store.list("a"))[0]?.error).toBe("price_estimated");
  });
});

describe("the shared account", () => {
  it("gives one market to one trader when two orders arrive together", async () => {
    const venue = new MockFundedVenue();
    const { r } = await rig(venue);
    const both = await Promise.all([r.submit(order()), r.submit(order({ challengeId: "b", clientOrderId: "b1", side: "sell" }))]);
    expect(both).toEqual([expect.objectContaining({ ok: true }), { ok: false, reason: "market_occupied" }]);
    expect(venue.book.SOL).toBe(1);
  });

  it("counts orders on the way in the firm's total cap", async () => {
    const venue = new MockFundedVenue();
    const r = new FundedLiveRouter({ config: { ...cfg, maxGlobalNotionalUsd: 80 }, venue, store: new InMemoryFundedLiveStore(), log: () => undefined });
    const res = await Promise.all([r.submit(order({ accountSizeUsd: 0 })), r.submit(order({ accountSizeUsd: 0, challengeId: "b", symbol: "BTC" }))]);
    expect(res.filter((x) => x.ok)).toHaveLength(1);
  });

  it("refuses a market Phoenix only trades on an isolated account, and still lets a position close", async () => {
    const venue = Object.assign(new MockFundedVenue(), { unsupported: async (s: string) => (s === "GOLD" ? "isolated_only_market" : undefined) });
    const { r } = await rig(venue);
    expect(await r.submit(order({ symbol: "GOLD" }))).toEqual({ ok: false, reason: "isolated_only_market" });
    expect(venue.calls).toHaveLength(0);
    expect(await r.submit(order())).toMatchObject({ ok: true });
    expect(await r.submit(order({ symbol: "GOLD", clientOrderId: "g", side: "sell", reduceOnly: true, positionSize: 1 }))).toMatchObject({ ok: true });
    const store = new InMemoryFundedLiveStore();
    const dry = new FundedLiveRouter({ config: { ...cfg, dryRun: true }, venue, store, log: () => undefined });
    await dry.recordDryRun(order({ symbol: "GOLD" }));
    expect(store.rows[0]).toMatchObject({ status: "skipped", error: "isolated_only_market" });
  });
});

describe("reconcile", () => {
  it("ignores an order that is still landing and catches a real difference", async () => {
    const venue = new MockFundedVenue();
    const garuda: Record<string, number> = {};
    const { r } = await rig(venue, { traderPositions: async () => ({ a: { ...garuda } }), driftRecheckMs: 30 });
    await r.submit(order());
    const reading = r.reconcile();
    setTimeout(() => (garuda.SOL = 1), 5);
    expect((await reading).drift).toEqual([]);
    expect((await r.account("a"))?.halted).toBe(false);
    venue.books[0]!.SOL = 3;
    expect((await r.reconcile()).drift.length).toBeGreaterThan(0);
    expect((await r.account("a"))?.halted).toBe(true);
  });

  it("skips a market while its order is being sent", async () => {
    const venue = new MockFundedVenue();
    let release = () => {};
    const gate = new Promise<void>((done) => (release = done));
    const place = venue.place.bind(venue);
    venue.place = async (o) => {
      const res = await place(o);
      await gate;
      return res;
    };
    const { r } = await rig(venue);
    const sending = r.submit(order());
    await new Promise((done) => setTimeout(done, 5));
    expect(venue.book.SOL).toBe(1);
    expect((await r.reconcile()).drift).toEqual([]);
    release();
    await sending;
    expect((await r.reconcile()).drift).toEqual([]);
  });
});

describe("sending a transaction", () => {
  const base = { isPreflight: () => false, blockHeight: async () => 10, lastValidBlockHeight: 20, pollMs: 0, timeoutMs: 50 };
  const lost = async () => {
    throw new Error("socket closed");
  };

  it("asks the chain when the confirmation is lost", async () => {
    expect(await sendOnce({ ...base, send: lost, status: async () => ({ err: null, slot: 7, confirmed: true }) })).toEqual({ kind: "landed", slot: 7 });
    expect(await sendOnce({ ...base, send: lost, status: async () => ({ err: { InstructionError: [2, { Custom: 24578n }] }, slot: 7, confirmed: true }) })).toMatchObject({ kind: "failed", code: 24_578 });
  });

  it("calls it dropped only after the blockhash expired", async () => {
    expect(await sendOnce({ ...base, send: lost, status: async () => undefined })).toMatchObject({ kind: "unknown" });
    expect(await sendOnce({ ...base, send: lost, status: async () => undefined, blockHeight: async () => 21 })).toMatchObject({ kind: "dropped" });
    expect(await sendOnce({ ...base, send: lost, status: lost, blockHeight: async () => 21 })).toMatchObject({ kind: "unknown" });
  });

  it("reads the program code from a preflight refusal", async () => {
    const cause = getSolanaErrorFromTransactionError({ InstructionError: [2, { Custom: 24_578 }] });
    const e = Object.assign(new Error("preflight"), { cause });
    expect(customErrorCode(e)).toBe(24_578);
    const refuse = async () => {
      throw e;
    };
    expect(await sendOnce({ ...base, isPreflight: () => true, send: refuse, status: lost })).toMatchObject({ kind: "failed", code: 24_578 });
  });

  it("turns each outcome into the right venue answer", async () => {
    const venue = Object.create(DevnetPhoenixVenue.prototype) as Pick<DevnetPhoenixVenue, "place">;
    const v: VenueOrder = { clientOrderId: "c", symbol: "SOL", side: "buy", size: 1, limitPrice: 50, reduceOnly: false, subaccountIndex: 0, collateralUsd: 0, orderType: "market" };
    const as = (outcome: unknown) =>
      Object.assign(venue, { positionAt: async () => ({ size: 0, slot: 1 }), buildOrderIxs: async () => [], sendIxs: async () => ({ signature: "s", outcome }), readFill: async () => ({ size: 1, price: 50, fee: 0 }) });
    await expect(as({ kind: "landed" }).place(v)).resolves.toMatchObject({ size: 1, price: 50 });
    await expect(as({ kind: "failed", code: 24_578, detail: "" }).place(v)).resolves.toMatchObject({ size: 0 });
    await expect(as({ kind: "failed", code: 24_588, detail: "" }).place(v)).rejects.toMatchObject({ retryable: false, message: "reduce_only_no_position" });
    await expect(as({ kind: "dropped", detail: "" }).place(v)).rejects.toMatchObject({ retryable: true });
    const unknown = await as({ kind: "unknown", detail: "" }).place(v).catch((e: unknown) => e);
    expect(unknown).toBeInstanceOf(VenueUnconfirmedError);
    Object.assign(venue, { positionAt: async () => Promise.reject(new Error("api down")) });
    const early = await venue.place(v).catch((e: unknown) => e);
    expect(early).toBeInstanceOf(VenueError);
    expect(early).toMatchObject({ retryable: true });
  });

  it("raises the compute limit and adds the priority fee", () => {
    const [limit, price] = computeBudgetIxs(400_000, 50_000);
    expect([...limit!.data]).toEqual([2, 0x80, 0x1a, 0x06, 0]);
    expect([...price!.data]).toEqual([3, 0x50, 0xc3, 0, 0, 0, 0, 0, 0]);
    expect(computeBudgetIxs(400_000, 0)).toHaveLength(1);
  });
});

it("keeps an RPC key out of errors and logs", () => {
  const url = "https://mainnet.example-rpc.com/?api-key=0000-secret-key";
  expect(() => assertFundedLiveEndpoint(url)).toThrow(/^(?!.*secret).*mainnet\.example-rpc\.com/);
  expect(safeLog(`fetch failed ${url}`)).toBe("fetch failed https://mainnet.example-rpc.com/?api-key=***");
});

it("reads Phoenix collateral as quote lots", () => {
  expect(quoteToUsd("5000000000")).toBe(5_000);
  expect(quoteToUsd("999999")).toBeCloseTo(0.999999);
  expect(quoteToUsd("5000.5")).toBe(5_000.5);
});
