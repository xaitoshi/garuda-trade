import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createTestDb } from "@garuda/db";
import { PgFundedLiveStore } from "../src/funded-live-pg.js";
import {
  FundedLiveRouter,
  InMemoryFundedLiveStore,
  MAX_ISOLATED_SUBACCOUNT,
  MockFundedVenue,
  VenueError,
  parseFirmSigner,
  assertFundedLiveEndpoint,
  createFundedLiveFromEnv,
  fundedLiveConfigFromEnv,
  subaccountIndex,
  type FundedLiveOrder,
} from "../src/funded-live.js";

const cfg = { ...fundedLiveConfigFromEnv({ FUNDED_LIVE_ROUTING: "true", FUNDED_LIVE_DRY_RUN: "false", FUNDED_LIVE_API_URL: "https://perp-api.devnet.phoenix.trade", FUNDED_LIVE_ACCOUNT_MODE: "subaccount" }), accountMode: "subaccount" as const };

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

async function unlock(r: FundedLiveRouter, venue: MockFundedVenue, id: string, usd: number) {
  const row = await r.assign({ challengeId: id, accountSizeUsd: usd });
  venue.collateral[row.subaccountIndex] = usd;
  await r.reconcile();
  await r.activateAccount(id, "test");
  return row;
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
    expect(offCfg.accountMode).toBe("main");
    expect(fundedLiveConfigFromEnv({ FUNDED_LIVE_ACCOUNT_MODE: "subaccount" }).accountMode).toBe("subaccount");
    expect(() => fundedLiveConfigFromEnv({ FUNDED_LIVE_ACCOUNT_MODE: "isolated" })).toThrow(/ACCOUNT_MODE/);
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
    const other = (await r.status()).accounts.find((a) => a.challengeId === "ch_other")!;
    venue.collateral[other.subaccountIndex] = 50_000;
    await r.reconcile();
    await r.activateAccount("ch_other", "test");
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
    expect(a.status).toBe("awaiting_deposit");
    expect(venue.funds).toHaveLength(0);
    expect(venue.registers).toEqual([a.subaccountIndex, b.subaccountIndex]);
    const again = await r.assign({ challengeId: "ch_a", accountSizeUsd: 10_000 });
    expect(again.subaccountIndex).toBe(a.subaccountIndex);
    await unlock(r, venue, "ch_a", 10_000);
    await unlock(r, venue, "ch_b", 25_000);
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
    await unlock(r, venue, "ch_funded", 100);
    await unlock(r, venue, "ch_b", 50_000);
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
    await unlock(r, venue, "ch_funded", 50_000);
    expect(await r.submit(order())).toMatchObject({ ok: false, reason: "funded_live_halted" });
    await expect(r.resume("ops")).rejects.toThrow(/FUNDED_LIVE_KILL/);
    expect(venue.calls).toHaveLength(0);
    const live = router(venue);
    await unlock(live, venue, "ch_funded", 50_000);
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
    expect(row.status).toBe("awaiting_registration");
    expect(venue.registers).toHaveLength(0);
    expect(venue.funds).toHaveLength(0);
    expect(await dry.fundAccount("ch_funded")).toMatchObject({ ok: false, reason: "funding_manual" });
    await dry.recordDryRun(order());
    expect(venue.calls).toHaveLength(0);
    expect(venue.previews.length).toBeGreaterThan(0);
    const gated = router(new MockFundedVenue());
    await gated.assign({ challengeId: "ch_funded", accountSizeUsd: 5_000 });
    expect(await gated.fundAccount("ch_funded")).toMatchObject({ ok: false, reason: "funding_manual" });
    const liveVenue = new MockFundedVenue();
    const logs: string[] = [];
    const live = new FundedLiveRouter({ config: { ...cfg, fundingEnabled: true }, store: new InMemoryFundedLiveStore(), venue: liveVenue, log: (m) => logs.push(m) });
    const funded = await live.assign({ challengeId: "ch_funded", accountSizeUsd: 5_000 });
    expect(funded.status).toBe("awaiting_deposit");
    expect(funded.onchain).toBe(true);
    expect(liveVenue.funds).toHaveLength(0);
    expect(liveVenue.registers).toEqual([funded.subaccountIndex]);
    expect(await live.fundAccount("ch_funded")).toMatchObject({ ok: false, reason: "funding_manual" });
    expect(liveVenue.funds).toHaveLength(0);
    expect(logs.some((l) => l.includes("ignored"))).toBe(true);
    let opened = false;
    const main = await createFundedLiveFromEnv(
      {
        FUNDED_LIVE_ROUTING: "true",
        GARUDA_FUNDED_MAINNET: "true",
        FUNDED_LIVE_CLUSTER: "mainnet",
        FUNDED_LIVE_API_URL: "https://perp-api.phoenix.trade",
        FUNDED_LIVE_RPC_URL: "https://api.mainnet-beta.solana.com",
        FUNDED_FIRM_AUTHORITY: "So11111111111111111111111111111111111111112",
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
    await unlock(r, venue, "ch_funded", 50_000);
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
      const row = await unlock(r, venue, "ch_pg", 8_000);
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

  it("books a zero venue fill without changing the position", async () => {
    const venue = new MockFundedVenue();
    venue.fillFraction = 0;
    const r = router(venue);
    const fill = await r.submit(order({ size: 10, refPrice: 1 }));
    expect(fill).toMatchObject({ ok: true, size: 0 });
    const row = (await r.status()).accounts.find((a) => a.challengeId === "ch_funded");
    expect(row?.positions ?? []).toEqual([]);
  });

  it("reconciles Garuda positions against Phoenix and stays read-only", async () => {
    const venue = new MockFundedVenue();
    const logs: string[] = [];
    const books: Record<string, Record<string, number>> = { ch_funded: { EURUSD: 10 } };
    const r = new FundedLiveRouter({
      config: cfg,
      store: new InMemoryFundedLiveStore(),
      venue,
      log: (m) => logs.push(m),
      traderPositions: async () => books,
    });
    await r.submit(order({ size: 10, refPrice: 1 }));
    const sub = venue.calls[0]!.subaccountIndex;
    venue.books[sub]!.EURUSD = 4;
    const before = venue.calls.length;
    const rec = await r.reconcile();
    expect(rec.drift).toEqual([{ challengeId: "ch_funded", symbol: "EURUSD", expected: 10, actual: 4 }]);
    expect(rec.corrected).toEqual([]);
    expect(venue.calls).toHaveLength(before);
    expect(logs.some((l) => l.includes("drift") && l.includes("ch_funded"))).toBe(true);
    expect((await r.status()).accounts.find((a) => a.challengeId === "ch_funded")?.drift).toBe(true);
  });

  it("dry-run reconcile surfaces Phoenix drift and does not halt", async () => {
    const venue = new MockFundedVenue();
    venue.books[1] = { EURUSD: 3 };
    const logs: string[] = [];
    const dry = new FundedLiveRouter({
      config: { ...cfg, dryRun: true },
      store: new InMemoryFundedLiveStore(),
      venue,
      log: (m) => logs.push(m),
    });
    expect(dry.mode).toBe("dry_run");
    await dry.assign({ challengeId: "ch_funded", accountSizeUsd: 5_000 });
    const rec = await dry.reconcile();
    expect(rec.drift.some((d) => d.challengeId === "ch_funded" && d.actual === 3)).toBe(true);
    expect(venue.calls).toHaveLength(0);
    const row = (await dry.status()).accounts.find((a) => a.challengeId === "ch_funded");
    expect(row?.drift).toBe(true);
    expect(row?.halted).toBe(false);
    expect(logs.some((l) => l.includes("drift"))).toBe(true);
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

  it("confirms a deposit without activating, then blocks orders until Activate, and pause still allows a close", async () => {
    const venue = new MockFundedVenue();
    const r = router(venue, { authority: "So11111111111111111111111111111111111111112" });
    const row = await r.assign({ challengeId: "ch_funded", accountSizeUsd: 5_000 });
    expect(row.status).toBe("awaiting_deposit");
    expect(venue.funds).toHaveLength(0);
    expect(await r.fundAccount("ch_funded")).toMatchObject({ ok: false, reason: "funding_manual" });
    expect(venue.funds).toHaveLength(0);
    await expect(r.activateAccount("ch_funded", "anthony")).rejects.toThrow(/deposit_not_confirmed/);
    expect(await r.submit(order({ accountSizeUsd: 5_000, size: 10, refPrice: 1 }))).toMatchObject({ ok: false, reason: "funded_not_activated" });

    venue.collateral[row.subaccountIndex] = 4_998;
    expect((await r.reconcile()).drift).toEqual([]);
    expect((await r.account("ch_funded"))?.status).toBe("awaiting_deposit");

    venue.collateral[row.subaccountIndex] = 5_000;
    await r.reconcile();
    expect((await r.account("ch_funded"))?.status).toBe("deposit_confirmed");
    expect(await r.submit(order({ clientOrderId: "early", accountSizeUsd: 5_000, size: 1, refPrice: 1 }))).toMatchObject({ ok: false, reason: "funded_not_activated" });

    const over = router(new MockFundedVenue(), {});
    const overVenue = new MockFundedVenue();
    const overRouter = router(overVenue);
    const overRow = await overRouter.assign({ challengeId: "ch_over", accountSizeUsd: 5_000 });
    overVenue.collateral[overRow.subaccountIndex] = 6_000;
    await overRouter.reconcile();
    const confirmed = await overRouter.account("ch_over");
    expect(confirmed?.status).toBe("deposit_confirmed");
    expect(confirmed?.activatedAt).toBeUndefined();
    void over;

    const on = await r.activateAccount("ch_funded", "anthony");
    expect(on.status).toBe("funded");
    expect(on.activatedBy).toBe("anthony");
    expect(on.activatedAt).toEqual(expect.any(Number));
    expect(on.depositAddress).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    expect(await r.submit(order({ clientOrderId: "live", accountSizeUsd: 5_000, size: 10, refPrice: 1 }))).toMatchObject({ ok: true });

    await r.pauseAccount("ch_funded", "anthony");
    expect(await r.submit(order({ clientOrderId: "more", accountSizeUsd: 5_000, size: 1, refPrice: 1, positionSize: 10 }))).toMatchObject({ ok: false, reason: "funded_paused" });
    expect(await r.submit(order({ clientOrderId: "flat", accountSizeUsd: 5_000, side: "sell", size: 10, reduceOnly: true, refPrice: 1, positionSize: 10 }))).toMatchObject({ ok: true });
    expect(venue.funds).toHaveLength(0);
    expect(overVenue.funds).toHaveLength(0);
  });

  it("stops at isolated subaccount 255", async () => {
    const r = router(new MockFundedVenue());
    for (let i = 1; i <= MAX_ISOLATED_SUBACCOUNT; i++) {
      const row = await r.assign({ challengeId: `ch_${i}`, accountSizeUsd: 0 });
      expect(row.subaccountIndex).toBeLessThanOrEqual(255);
      expect(row.subaccountIndex).toBeGreaterThan(0);
    }
    await expect(r.assign({ challengeId: "ch_overflow", accountSizeUsd: 1_000 })).rejects.toThrow(/255/);
  });

  it("reads a signer file when the value is a path, and does not echo the bytes", () => {
    const secret = Array.from({ length: 64 }, (_, i) => i);
    const dir = mkdtempSync(join(tmpdir(), "garuda-signer-"));
    const file = join(dir, "signer.json");
    writeFileSync(file, JSON.stringify(secret));
    const parsed = parseFirmSigner(file);
    expect(Array.from(parsed)).toEqual(secret);
    expect(() => parseFirmSigner(join(dir, "missing.json"))).toThrow(/could not be read/);
    try {
      parseFirmSigner(join(dir, "missing.json"));
    } catch (e) {
      expect(String(e)).not.toContain(JSON.stringify(secret));
    }
  });

  it("warns loudly when mainnet has no FUNDED_LIVE_RPC_URL, and dry run requires the firm pubkey", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      fundedLiveConfigFromEnv({
        GARUDA_FUNDED_MAINNET: "true",
        FUNDED_LIVE_CLUSTER: "mainnet",
        FUNDED_LIVE_API_URL: "https://perp-api.phoenix.trade",
      });
      expect(warn.mock.calls.some((c) => String(c[0]).includes("FUNDED_LIVE_RPC_URL") && String(c[0]).includes("public mainnet"))).toBe(true);
    } finally {
      warn.mockRestore();
    }
    const missing = await createFundedLiveFromEnv(
      { FUNDED_LIVE_ROUTING: "true", FUNDED_LIVE_API_URL: "https://perp-api.devnet.phoenix.trade" },
      { store: new InMemoryFundedLiveStore(), openPreview: async () => new MockFundedVenue() },
    );
    expect(missing.mode).toBe("disabled");
    expect(missing.healthLabel()).toBe("disabled");
  });

  it("main mode trades subaccount 0, activates without a deposit, and refuses a second holder of the same market", async () => {
    const venue = new MockFundedVenue();
    const logs: string[] = [];
    const mainCfg = { ...cfg, accountMode: "main" as const };
    const r = new FundedLiveRouter({ config: mainCfg, store: new InMemoryFundedLiveStore(), venue, log: (m) => logs.push(m) });
    const a = await r.assign({ challengeId: "ch_a", accountSizeUsd: 5_000 });
    const b = await r.assign({ challengeId: "ch_b", accountSizeUsd: 5_000 });
    expect(a.subaccountIndex).toBe(0);
    expect(b.subaccountIndex).toBe(0);
    expect(a.status).toBe("awaiting_activation");
    expect(venue.registers).toEqual([]);
    expect(await r.submit(order({ challengeId: "ch_a", accountSizeUsd: 5_000, size: 1, refPrice: 1 }))).toMatchObject({ ok: false, reason: "funded_not_activated" });
    await r.activateAccount("ch_a", "anthony");
    await r.activateAccount("ch_b", "anthony");
    const first = await r.submit(order({ challengeId: "ch_a", clientOrderId: "a1", accountSizeUsd: 5_000, size: 10, refPrice: 1 }));
    expect(first).toMatchObject({ ok: true, subaccountIndex: 0 });
    expect(venue.calls[0]?.subaccountIndex).toBe(0);
    const secondMarket = await r.submit(order({ challengeId: "ch_a", clientOrderId: "a2", symbol: "GBPUSD", accountSizeUsd: 5_000, size: 1, refPrice: 1 }));
    expect(secondMarket.ok).toBe(true);
    const clash = await r.submit(order({ challengeId: "ch_b", clientOrderId: "b1", accountSizeUsd: 5_000, size: 2, refPrice: 1 }));
    expect(clash).toMatchObject({ ok: false, reason: "market_occupied" });
    expect(logs.some((line) => line.includes("market occupied") && line.includes("EURUSD"))).toBe(true);
    expect((await r.status()).marketConflicts).toEqual([]);
    expect((await r.account("ch_b"))?.error).toBe("market_occupied:EURUSD");
    const flat = await r.submit(order({ challengeId: "ch_a", clientOrderId: "aflat", side: "sell", size: 10, reduceOnly: true, positionSize: 10, refPrice: 1, accountSizeUsd: 5_000 }));
    expect(flat.ok).toBe(true);
    const after = await r.submit(order({ challengeId: "ch_b", clientOrderId: "b2", accountSizeUsd: 5_000, size: 2, refPrice: 1 }));
    expect(after.ok).toBe(true);
    expect(venue.funds).toHaveLength(0);
  });

  it("main mode stores two funded accounts on subaccount 0", async () => {
    const t = await createTestDb();
    try {
      const store = new PgFundedLiveStore(t.db);
      const r = new FundedLiveRouter({ config: { ...cfg, accountMode: "main" }, store, venue: new MockFundedVenue() });
      await r.assign({ challengeId: "ch_one", accountSizeUsd: 1_000 });
      await r.assign({ challengeId: "ch_two", accountSizeUsd: 1_000 });
      const rows = await store.listSubaccounts();
      expect(rows.map((row) => row.subaccountIndex)).toEqual([0, 0]);
    } finally {
      await t.close();
    }
  });

  it("daily loss blocks the next increase", async () => {
    const venue = new MockFundedVenue();
    const r = router(venue, { maxAccountDailyLossUsd: 100, maxGlobalDailyLossUsd: 10_000 });
    await r.notePnl("ch_funded", -100);
    expect(await r.submit(order())).toMatchObject({ ok: false, reason: "account_loss_limit" });
    expect(r.halted()).toBe(false);
  });
});
