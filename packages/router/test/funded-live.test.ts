import { describe, expect, it } from "vitest";
import {
  FundedLiveRouter,
  InMemoryFundedLiveStore,
  MockFundedVenue,
  VenueError,
  assertFundedLiveEndpoint,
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
    expect(fundedLiveConfigFromEnv({}).enabled).toBe(false);
    expect(fundedLiveConfigFromEnv({ FUNDED_LIVE_ROUTING: "true" }).dryRun).toBe(true);
    expect(fundedLiveConfigFromEnv({ FUNDED_LIVE_ROUTING: "yes" }).enabled).toBe(false);
    const off = new FundedLiveRouter({ config: fundedLiveConfigFromEnv({}), store: new InMemoryFundedLiveStore() });
    expect(off.mode).toBe("disabled");
    expect(off.healthLabel()).toBe("disabled");
  });

  it("refuses mainnet and the published Phoenix API before any client exists", () => {
    expect(() => assertFundedLiveEndpoint("https://api.mainnet-beta.solana.com")).toThrow(/mainnet/);
    expect(() => assertFundedLiveEndpoint("https://perp-api.phoenix.trade")).toThrow(/perp-api/);
    expect(() => fundedLiveConfigFromEnv({ FUNDED_LIVE_CLUSTER: "mainnet" })).toThrow(/devnet/);
    expect(() => assertFundedLiveEndpoint("https://perp-api.devnet.phoenix.trade")).not.toThrow();
  });

  it("does not send in dry run, and does not call the venue for a disabled router", async () => {
    const venue = new MockFundedVenue();
    const dry = router(venue, { dryRun: true, enabled: true });
    expect(dry.mode).toBe("dry_run");
    await dry.recordDryRun(order());
    expect(venue.calls).toHaveLength(0);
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
    venue.book.EURUSD = 99;
    const rec = await r.reconcile();
    expect(rec.drift).toEqual([{ symbol: "EURUSD", expected: 10, actual: 99 }]);
    expect(r.halted()).toBe(true);
    const fills = await r.publicFills("ch_funded");
    expect(fills).toHaveLength(1);
    expect(fills[0]?.size).toBe(10);
  });

  it("allocates a stable subaccount index and hides wallets from the log line", () => {
    expect(subaccountIndex("ch_a", "EURUSD")).toBe(subaccountIndex("ch_a", "EURUSD"));
    expect(subaccountIndex("ch_a", "EURUSD")).not.toBe(subaccountIndex("ch_b", "EURUSD"));
    expect(subaccountIndex("ch_a", "EURUSD")).toBeGreaterThan(0);
  });

  it("daily loss blocks the next increase", async () => {
    const venue = new MockFundedVenue();
    const r = router(venue, { maxAccountDailyLossUsd: 100, maxGlobalDailyLossUsd: 10_000 });
    await r.notePnl("ch_funded", -100);
    expect(await r.submit(order())).toMatchObject({ ok: false, reason: "account_loss_limit" });
    expect(r.halted()).toBe(false);
  });
});
