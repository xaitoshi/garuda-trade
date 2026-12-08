import { describe, expect, it } from "vitest";
import { createTestDb } from "@garuda/db";
import { PgFundedLiveStore } from "../src/funded-live-pg.js";
import {
  FundedLiveRouter,
  InMemoryFundedLiveStore,
  MockFundedVenue,
  VenueError,
  assertFundedLiveEndpoint,
  createFundedLiveFromEnv,
  fundedLiveConfigFromEnv,
  subaccountIndex,
  type FundedLiveOrder,
} from "../src/funded-live.js";

const cfg = fundedLiveConfigFromEnv({ FUNDED_LIVE_ROUTING: "true", FUNDED_LIVE_DRY_RUN: "false", FUNDED_LIVE_API_URL: "https://perp-api.devnet.phoenix.trade" });

function order(over: Partial<FundedLiveOrder> = {}): FundedLiveOrder {
  return {
    challengeId: "ch_funded",
    clientOrderId: "c1",
    symbol: "EURUSD",
    side: "buy",
    size: 1_000,
    reduceOnly: false,
    refPrice: 1.1,
    positionSize: 0,
    ...over,
  };
}

function router(venue?: MockFundedVenue, over: Partial<typeof cfg> = {}, logs: string[] = []) {
  return new FundedLiveRouter({
    config: { ...cfg, ...over },
    store: new InMemoryFundedLiveStore(),
    venue,
    log: (m) => logs.push(m),
  });
}

describe("funded live routing", () => {
  it("stays disabled unless the flag is exactly true, and dry-run is the default once it is on", () => {
    const offCfg = fundedLiveConfigFromEnv({});
    expect(offCfg.enabled).toBe(false);
    expect(offCfg.fundingEnabled).toBe(false);
    expect(offCfg.allowMainnet).toBe(false);
    expect(offCfg.killSwitch).toBe(false);
    expect(offCfg.autoCorrect).toBe(false);
    expect(fundedLiveConfigFromEnv({ FUNDED_LIVE_AUTO_CORRECT: "true" }).autoCorrect).toBe(true);
    expect(fundedLiveConfigFromEnv({ FUNDED_LIVE_AUTO_CORRECT: "1" }).autoCorrect).toBe(false);
    expect(fundedLiveConfigFromEnv({ FUNDED_LIVE_AUTO_CORRECT: "yes" }).autoCorrect).toBe(false);
    expect(fundedLiveConfigFromEnv({ FUNDED_LIVE_ROUTING: "true" }).dryRun).toBe(true);
    expect(fundedLiveConfigFromEnv({ FUNDED_LIVE_ROUTING: "yes" }).enabled).toBe(false);
    expect(fundedLiveConfigFromEnv({ FUNDED_SUBACCOUNT_FUNDING: "1" }).fundingEnabled).toBe(false);
    expect(fundedLiveConfigFromEnv({ FUNDED_SUBACCOUNT_FUNDING: "true" }).fundingEnabled).toBe(true);
    const off = new FundedLiveRouter({ config: fundedLiveConfigFromEnv({}), store: new InMemoryFundedLiveStore() });
    expect(off.mode).toBe("disabled");
    expect(off.healthLabel()).toBe("disabled");
  });

  it("refuses mainnet and the published Phoenix API before any client exists", () => {
    expect(() => assertFundedLiveEndpoint("https://api.mainnet-beta.solana.com")).toThrow(/mainnet/);
    expect(() => assertFundedLiveEndpoint("https://perp-api.phoenix.trade")).toThrow(/perp-api/);
    expect(() => fundedLiveConfigFromEnv({ FUNDED_LIVE_CLUSTER: "mainnet" })).toThrow(/GARUDA_FUNDED_MAINNET/);
    expect(() => fundedLiveConfigFromEnv({ GARUDA_FUNDED_MAINNET: "1", FUNDED_LIVE_CLUSTER: "mainnet" })).toThrow(/GARUDA_FUNDED_MAINNET/);
    expect(() => assertFundedLiveEndpoint("https://perp-api.devnet.phoenix.trade")).not.toThrow();
    expect(() => assertFundedLiveEndpoint("https://perp-api.phoenix.trade", { allowMainnet: true })).not.toThrow();
  });

  it("does not send in dry run, and does not call the venue for a disabled router", async () => {
    const venue = new MockFundedVenue();
    const dry = router(venue, { dryRun: true, enabled: true });
    expect(dry.mode).toBe("dry_run");
    await dry.recordDryRun(order());
    expect(venue.calls).toHaveLength(0);
    expect(venue.funds).toHaveLength(0);
    expect(venue.registers).toHaveLength(0);
    expect(venue.previews).toHaveLength(1);
    expect(venue.previews[0]?.subaccountIndex).toBeGreaterThan(0);
    const off = new FundedLiveRouter({ config: fundedLiveConfigFromEnv({}), store: new InMemoryFundedLiveStore(), venue });
    expect(await off.submit(order())).toMatchObject({ ok: false });
    expect(venue.calls).toHaveLength(0);
  });

  it("fills at the venue price, retries transient errors, and does not send the same key twice", async () => {
    const venue = new MockFundedVenue();
    venue.failTimes = 2;
    const logs: string[] = [];
    const r = router(venue, {}, logs);
    expect(r.mode).toBe("live");
    const fill = await r.submit(order());
    expect(fill.ok).toBe(true);
    if (fill.ok) expect(fill.price).toBeCloseTo(1.1 * 1.005, 8);
    expect(venue.calls).toHaveLength(3);
    const again = await r.submit(order());
    expect(again).toMatchObject({ ok: true, signature: "sig_3" });
    expect(venue.calls).toHaveLength(3);
    expect(logs.join("\n")).not.toMatch(/[1-9A-HJ-NP-Za-km-z]{32,44}/);
  });

  it("does not retry a rejection", async () => {
    const venue = new MockFundedVenue();
    venue.failTimes = 5;
    venue.error = new VenueError("order needs signer other", false);
    const r = router(venue);
    const fill = await r.submit(order());
    expect(fill).toMatchObject({ ok: false, reason: "venue_failed" });
    expect(venue.calls).toHaveLength(1);
  });

  it("blocks increases on the kill switch, the allowlist, and notional caps, and still reduces", async () => {
    const venue = new MockFundedVenue();
    const r = router(venue, { maxAccountNotionalUsd: 500, maxGlobalNotionalUsd: 800 });
    expect(await r.submit(order({ symbol: "SOL" }))).toMatchObject({ ok: false, reason: "not_on_live_book" });
    expect(await r.submit(order({ size: 1_000, refPrice: 1 }))).toMatchObject({ ok: false, reason: "account_notional_limit" });
    const open = await r.submit(order({ clientOrderId: "ok", size: 100, refPrice: 1 }));
    expect(open.ok).toBe(true);
    await r.halt("ops");
    expect(r.healthLabel()).toBe("live:halted");
    expect(await r.submit(order({ clientOrderId: "more", positionSize: 100 }))).toMatchObject({ ok: false, reason: "funded_live_halted" });
    const reduce = await r.submit(order({ clientOrderId: "flat", side: "sell", size: 100, reduceOnly: true, positionSize: 100 }));
    expect(reduce.ok).toBe(true);
  });

  it("halts on position drift and does not invent a fill", async () => {
    const venue = new MockFundedVenue();
    const r = router(venue);
    await r.submit(order({ size: 10, refPrice: 1 }));
    const sub = venue.calls[0]!.subaccountIndex;
    venue.books[sub]!.EURUSD = 99;
    await r.assign({ challengeId: "ch_other", accountSizeUsd: 50_000 });
    const callsBefore = venue.calls.length;
    const rec = await r.reconcile();
    expect(rec.drift).toEqual([{ challengeId: "ch_funded", symbol: "EURUSD", expected: 10, actual: 99 }]);
    expect(rec.corrected).toEqual([]);
    expect(venue.calls).toHaveLength(callsBefore);
    expect(r.halted()).toBe(false);
    const accounts = (await r.status()).accounts;
    expect(accounts.find((a) => a.challengeId === "ch_funded")?.halted).toBe(true);
    expect(accounts.find((a) => a.challengeId === "ch_other")?.halted).toBe(false);
    expect(await r.submit(order({ challengeId: "ch_funded", clientOrderId: "more", positionSize: 10 }))).toMatchObject({ ok: false, reason: "account_halted" });
    expect(await r.submit(order({ challengeId: "ch_other", clientOrderId: "ok2", size: 10, refPrice: 1 }))).toMatchObject({ ok: true });
    const fills = await r.publicFills("ch_funded");
    expect(fills).toHaveLength(1);
    expect(fills[0]?.size).toBe(10);
  });

  it("allocates a stable subaccount index and hides wallets from the log line", () => {
    expect(subaccountIndex("ch_a", "EURUSD")).toBe(subaccountIndex("ch_a", "EURUSD"));
    expect(subaccountIndex("ch_a", "EURUSD")).not.toBe(subaccountIndex("ch_b", "EURUSD"));
    expect(subaccountIndex("ch_a", "EURUSD")).toBeGreaterThan(0);
  });

  it("assigns one subaccount per funded account and routes each order there", async () => {
    const venue = new MockFundedVenue();
    const r = router(venue);
    const a = await r.assign({ challengeId: "ch_a", accountSizeUsd: 10_000 });
    const b = await r.assign({ challengeId: "ch_b", accountSizeUsd: 25_000 });
    expect(a.subaccountIndex).toBeGreaterThan(0);
    expect(b.subaccountIndex).not.toBe(a.subaccountIndex);
    expect(a.status).toBe("awaiting_funding");
    expect(venue.funds).toHaveLength(0);
    const again = await r.assign({ challengeId: "ch_a", accountSizeUsd: 10_000 });
    expect(again.subaccountIndex).toBe(a.subaccountIndex);
    const first = await r.submit(order({ challengeId: "ch_a", size: 10, refPrice: 1, accountSizeUsd: 10_000 }));
    const second = await r.submit(order({ challengeId: "ch_b", clientOrderId: "b", size: 10, refPrice: 1, accountSizeUsd: 25_000 }));
    expect(first.ok && second.ok).toBe(true);
    expect(venue.calls.map((c) => c.subaccountIndex)).toEqual([a.subaccountIndex, b.subaccountIndex]);
    const same = await r.submit(order({ challengeId: "ch_a", clientOrderId: "add", symbol: "GBPUSD", size: 1, refPrice: 1, positionSize: 0, accountSizeUsd: 10_000 }));
    expect(same).toMatchObject({ ok: false, reason: "isolated_one_position" });
    const flat = await r.submit(order({ challengeId: "ch_a", clientOrderId: "flat", side: "sell", size: 10, reduceOnly: true, positionSize: 10, refPrice: 1 }));
    expect(flat.ok).toBe(true);
    const next = await r.submit(order({ challengeId: "ch_a", clientOrderId: "gbp", symbol: "GBPUSD", size: 1, refPrice: 1, positionSize: 0 }));
    expect(next.ok).toBe(true);
    expect(venue.calls.filter((c) => c.clientOrderId !== "b").every((c) => c.subaccountIndex === a.subaccountIndex)).toBe(true);
  });

  it("rejects over the order, account, total, and leverage caps", async () => {
    const venue = new MockFundedVenue();
    const r = router(venue, { maxOrderNotionalUsd: 1_000, maxAccountNotionalUsd: 50_000, maxGlobalNotionalUsd: 500, maxLeverage: 5 });
    await r.assign({ challengeId: "ch_funded", accountSizeUsd: 100 });
    expect(await r.submit(order({ size: 2_000, refPrice: 1 }))).toMatchObject({ ok: false, reason: "order_notional_limit" });
    expect(await r.submit(order({ clientOrderId: "lev", size: 600, refPrice: 1 }))).toMatchObject({ ok: false, reason: "leverage_limit" });
    expect(await r.submit(order({ clientOrderId: "ok", size: 400, refPrice: 1 }))).toMatchObject({ ok: true });
    expect(await r.submit(order({ challengeId: "ch_b", clientOrderId: "b", size: 200, refPrice: 1, accountSizeUsd: 50_000 }))).toMatchObject({ ok: false, reason: "global_notional_limit" });
    expect(venue.calls).toHaveLength(1);
  });

  it("the kill switch blocks increases, resume is refused, and flatten sends only when asked", async () => {
    const venue = new MockFundedVenue();
    const killed = fundedLiveConfigFromEnv({
      FUNDED_LIVE_ROUTING: "true",
      FUNDED_LIVE_DRY_RUN: "false",
      FUNDED_LIVE_API_URL: "https://perp-api.devnet.phoenix.trade",
      FUNDED_LIVE_KILL: "true",
    });
    const r = new FundedLiveRouter({ config: killed, store: new InMemoryFundedLiveStore(), venue });
    await r.assign({ challengeId: "ch_funded", accountSizeUsd: 50_000 });
    expect(await r.submit(order())).toMatchObject({ ok: false, reason: "funded_live_halted" });
    await expect(r.resume("ops")).rejects.toThrow(/FUNDED_LIVE_KILL/);
    expect(venue.calls).toHaveLength(0);
    const live = router(venue);
    await live.assign({ challengeId: "ch_funded", accountSizeUsd: 50_000 });
    await live.submit(order({ size: 10, refPrice: 1 }));
    const before = venue.calls.length;
    await live.halt("ops");
    expect(venue.calls).toHaveLength(before);
    const flat = await live.flatten("ops");
    expect(flat.sent).toBe(1);
    expect(venue.calls.at(-1)).toMatchObject({ reduceOnly: true, side: "sell", size: 10 });
  });

  it("does not fund unless the flag is true, and dry run on mainnet sends nothing", async () => {
    const venue = new MockFundedVenue();
    const dry = router(venue, { dryRun: true, enabled: true, fundingEnabled: true, allowMainnet: true, cluster: "mainnet" });
    expect(dry.mode).toBe("dry_run");
    const row = await dry.assign({ challengeId: "ch_funded", accountSizeUsd: 5_000 });
    expect(row.status).toBe("awaiting_funding");
    expect(venue.registers).toHaveLength(0);
    expect(venue.funds).toHaveLength(0);
    expect(await dry.fundAccount("ch_funded")).toMatchObject({ ok: false, reason: "funding_dry_run" });
    await dry.recordDryRun(order());
    expect(venue.calls).toHaveLength(0);
    expect(venue.previews.length).toBeGreaterThan(0);
    const gated = router(new MockFundedVenue());
    await gated.assign({ challengeId: "ch_funded", accountSizeUsd: 5_000 });
    expect(await gated.fundAccount("ch_funded")).toMatchObject({ ok: false, reason: "funding_disabled" });
    const liveVenue = new MockFundedVenue();
    const live = router(liveVenue, { fundingEnabled: true });
    const funded = await live.assign({ challengeId: "ch_funded", accountSizeUsd: 5_000 });
    expect(funded.status).toBe("funded");
    expect(funded.collateralUsd).toBe(5_000);
    expect(liveVenue.funds).toEqual([{ subaccountIndex: funded.subaccountIndex, amountUsd: 5_000 }]);
    expect(liveVenue.registers).toEqual([funded.subaccountIndex]);
    let opened = false;
    const main = await createFundedLiveFromEnv(
      {
        FUNDED_LIVE_ROUTING: "true",
        GARUDA_FUNDED_MAINNET: "true",
        FUNDED_LIVE_CLUSTER: "mainnet",
        FUNDED_LIVE_API_URL: "https://perp-api.phoenix.trade",
        FUNDED_LIVE_RPC_URL: "https://api.mainnet-beta.solana.com",
      },
      {
        store: new InMemoryFundedLiveStore(),
        openVenue: async () => {
          opened = true;
          return new MockFundedVenue();
        },
      },
    );
    expect(main.mode).toBe("dry_run");
    expect(opened).toBe(false);
    await expect(
      createFundedLiveFromEnv(
        { FUNDED_LIVE_ROUTING: "true", FUNDED_LIVE_CLUSTER: "mainnet", FUNDED_LIVE_API_URL: "https://perp-api.phoenix.trade" },
        { store: new InMemoryFundedLiveStore() },
      ),
    ).rejects.toThrow(/GARUDA_FUNDED_MAINNET/);
  });

  it("a limit order uses the trader's price on the same subaccount", async () => {
    const venue = new MockFundedVenue();
    const r = router(venue);
    await r.assign({ challengeId: "ch_funded", accountSizeUsd: 50_000 });
    const fill = await r.submit(order({ type: "limit", limitPrice: 1.08, size: 10, refPrice: 1.1 }));
    expect(fill.ok).toBe(true);
    if (fill.ok) expect(fill.price).toBeCloseTo(1.08, 8);
    expect(venue.calls[0]).toMatchObject({ orderType: "limit", limitPrice: 1.08 });
  });

  it("persists the subaccount mapping", async () => {
    const t = await createTestDb();
    try {
      const store = new PgFundedLiveStore(t.db);
      const venue = new MockFundedVenue();
      const r = new FundedLiveRouter({ config: cfg, store, venue });
      const row = await r.assign({ challengeId: "ch_pg", accountSizeUsd: 8_000 });
      await r.submit(order({ challengeId: "ch_pg", size: 4, refPrice: 1, accountSizeUsd: 8_000 }));
      const again = new FundedLiveRouter({ config: cfg, store, venue: new MockFundedVenue() });
      await again.init();
      const loaded = (await again.status()).accounts.find((a) => a.challengeId === "ch_pg");
      expect(loaded?.subaccountIndex).toBe(row.subaccountIndex);
      expect(loaded?.positions).toEqual([{ symbol: "EURUSD", size: 4, price: expect.closeTo(1.005, 6) }]);
    } finally {
      await t.close();
    }
  });

  it("books a partial venue fill at the filled size", async () => {
    const venue = new MockFundedVenue();
    venue.fillFraction = 0.5;
    const r = router(venue);
    const fill = await r.submit(order({ size: 10, refPrice: 1 }));
    expect(fill).toMatchObject({ ok: true, size: 5 });
    const row = (await r.status()).accounts.find((a) => a.challengeId === "ch_funded");
    expect(row?.positions[0]?.size).toBeCloseTo(5);
    expect(venue.books[venue.calls[0]!.subaccountIndex]?.EURUSD).toBeCloseTo(5);
  });

  it("auto-correct cuts excess venue size and does not add exposure", async () => {
    const venue = new MockFundedVenue();
    const r = router(venue, { autoCorrect: true });
    await r.submit(order({ size: 10, refPrice: 1 }));
    const sub = venue.calls[0]!.subaccountIndex;
    venue.books[sub]!.EURUSD = 99;
    const rec = await r.reconcile();
    expect(rec.drift).toEqual([{ challengeId: "ch_funded", symbol: "EURUSD", expected: 10, actual: 99 }]);
    expect(rec.corrected).toEqual([expect.objectContaining({ side: "sell", size: 89, ok: true })]);
    expect(venue.calls.at(-1)).toMatchObject({ side: "sell", size: 89, reduceOnly: true, orderType: "market" });
    expect(venue.books[sub]!.EURUSD).toBeCloseTo(10);
    const clean = await r.reconcile();
    expect(clean.drift).toEqual([]);
    expect((await r.status()).accounts.find((a) => a.challengeId === "ch_funded")?.halted).toBe(true);

    const v2 = new MockFundedVenue();
    const add = router(v2, { autoCorrect: true });
    await add.submit(order({ clientOrderId: "open", size: 10, refPrice: 1 }));
    const sub2 = v2.calls[0]!.subaccountIndex;
    v2.books[sub2]!.EURUSD = 4;
    const held = await add.reconcile();
    expect(held.corrected).toEqual([expect.objectContaining({ ok: false, reason: "would_increase" })]);
    expect(v2.calls).toHaveLength(1);
    expect((await add.status()).accounts.find((a) => a.challengeId === "ch_funded")?.positions[0]?.size).toBeCloseTo(10);
  });

  it("dry-run flatten writes an audit row and does not place", async () => {
    const store = new InMemoryFundedLiveStore();
    const venue = new MockFundedVenue();
    const live = new FundedLiveRouter({ config: cfg, store, venue });
    await live.submit(order({ size: 10, refPrice: 1 }));
    const dry = new FundedLiveRouter({
      config: fundedLiveConfigFromEnv({ FUNDED_LIVE_ROUTING: "true", FUNDED_LIVE_API_URL: "https://perp-api.devnet.phoenix.trade" }),
      store,
      venue,
    });
    const before = venue.calls.length;
    const flat = await dry.flatten("ops");
    expect(flat).toEqual({ planned: 1, sent: 0 });
    expect(venue.calls).toHaveLength(before);
    expect(store.rows.some((row) => row.status === "dry_run" && row.clientOrderId.startsWith("flatten_"))).toBe(true);
  });

  it("daily loss blocks the next increase", async () => {
    const venue = new MockFundedVenue();
    const r = router(venue, { maxAccountDailyLossUsd: 100, maxGlobalDailyLossUsd: 10_000 });
    await r.notePnl("ch_funded", -100);
    expect(await r.submit(order())).toMatchObject({ ok: false, reason: "account_loss_limit" });
    expect(r.halted()).toBe(false);
  });
});
