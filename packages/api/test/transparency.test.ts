import { describe, expect, it } from "vitest";
import { PAYOUT_ECONOMICS, quotePayout } from "@garuda/risk-engine";
import { buildApp } from "../src/app.js";
import { makeRig } from "./helpers.js";
import type { FundedLivePort } from "../src/funded-live-port.js";
import { TREASURY } from "@garuda/risk-engine";
import { readReserveBalance, readTreasuryBalance, resetTreasuryBalanceCache, verifyDocument } from "../src/transparency.js";

describe("public transparency", () => {
  it("verify and stats are empty of invented numbers, and a payout still resets equity", async () => {
    const { svc } = makeRig();
    const app = buildApp({ service: svc, rateLimits: false });
    const verify = await app.inject({ method: "GET", url: "/verify" });
    expect(verify.statusCode).toBe(200);
    const body = verify.json();
    expect(body.rules.version).toBe("1.8.0");
    expect(body.rules.common.profitSplit).toBe(0.8);
    expect(body.payoutEconomics.reducesAccountEquity).toBe(true);
    expect(body.payoutEconomics.neverReducesEquity).toBe(false);
    expect(body.payouts).toEqual([]);
    expect(body.payoutStats).toEqual({ count: 0, totalUsd: 0, medianTimeToPayMs: null });
    expect(body.reserve.address).toBeNull();
    expect(body.reserve.balanceUsd).toBeNull();
    expect(body.execution.fundedLiveRouting).toBe("disabled");
    expect(body.execution.subaccounts).toMatch(/Rolling out/);
    expect(body.execution.funded).toBe("simulated");
    const liveCopy = verifyDocument({
      payouts: [],
      reserve: { address: null, cluster: "devnet", mint: null, balanceUsd: null },
      fundedLiveRouting: "live",
    });
    expect(liveCopy.execution.subaccounts).toMatch(/own Phoenix subaccount/);
    expect(liveCopy.execution.subaccounts).not.toMatch(/Rolling out/);
    expect(JSON.stringify(body)).not.toMatch(/@/);
    const stats = await app.inject({ method: "GET", url: "/stats" });
    expect(stats.json()).toMatchObject({ payouts: { count: 0, totalUsd: 0, medianTimeToPayMs: null }, fundedAccounts: 0 });
    const csv = await app.inject({ method: "GET", url: "/verify/payouts.csv" });
    expect(csv.body.split("\n")[0]).toBe("id,status,amountUsd,createdAt,paidAt,signature,explorerUrl");
    expect(csv.body).not.toMatch(/wallet/i);
    const quote = quotePayout({ startingBalance: 5_000, balance: 5_800 });
    expect(quote.newBalance).toBe(5_000);
    expect(quote.traderShare).toBeCloseTo(640);
    expect(PAYOUT_ECONOMICS.statement).toMatch(/falls by the whole profit/);
  });

  it("the leaderboard lists evaluation and funded accounts by default and hides the wallet until asked", async () => {
    const { svc } = makeRig();
    const funded = await svc.create({ tier: "knight", stage: "funded", wallet: "WalletPubkey1111111111111111111111111111111", knight: "Pip" });
    const evaluation = await svc.create({ tier: "squire", stage: "evaluation", wallet: "WalletPubkey2222222222222222222222222222222", knight: "Ash" });
    const demo = await svc.create({ tier: "demo", stage: "evaluation", wallet: "WalletPubkey3333333333333333333333333333333", knight: "Demo" });
    const app = buildApp({ service: svc, rateLimits: false });
    const initial = (await app.inject({ method: "GET", url: "/leaderboard" })).json().rows as { id: string; knight: string; stage: string; wallet?: string; equity: number; status: string }[];
    expect(initial.map((r) => r.knight).sort()).toEqual(["Ash", "Pip"]);
    expect(initial.find((r) => r.id === evaluation.id)).toMatchObject({ stage: "evaluation", status: "active" });
    expect(initial.find((r) => r.id === funded.id)).toMatchObject({ stage: "funded", status: "active" });
    expect(initial.some((r) => r.id === demo.id)).toBe(false);
    expect(initial.every((r) => r.wallet === undefined)).toBe(true);
    expect(JSON.stringify(initial)).not.toContain("WalletPubkey");
    expect(initial.find((r) => r.id === evaluation.id)?.equity).toBeGreaterThan(0);
    const openPub = await app.inject({ method: "GET", url: `/public/accounts/${funded.id}` });
    expect(openPub.statusCode).toBe(200);
    expect(openPub.json().wallet).toBeUndefined();
    expect(JSON.stringify(openPub.json())).not.toContain("WalletPubkey");
    await svc.setListing(funded.id, { listed: false, showWallet: false });
    const afterHide = (await app.inject({ method: "GET", url: "/leaderboard" })).json().rows as { id: string }[];
    expect(afterHide.map((r) => r.id)).toEqual([evaluation.id]);
    expect((await app.inject({ method: "GET", url: `/public/accounts/${funded.id}` })).statusCode).toBe(404);
    await svc.setListing(funded.id, { listed: true, showWallet: false });
    const rows = (await app.inject({ method: "GET", url: "/leaderboard" })).json().rows as { knight: string; wallet?: string }[];
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.knight === "Pip")?.wallet).toBeUndefined();
    await svc.setListing(funded.id, { listed: true, showWallet: true });
    const shown = (await app.inject({ method: "GET", url: "/leaderboard" })).json().rows as { knight: string; wallet?: string }[];
    expect(shown.find((r) => r.knight === "Pip")?.wallet).toContain("WalletPubkey");
    const pub = (await app.inject({ method: "GET", url: `/public/accounts/${funded.id}` })).json();
    expect(pub.wallet).toContain("WalletPubkey");
    expect(pub.phoenixFills).toEqual([]);
  });

  it("a failed reserve read is unavailable, not zero", async () => {
    const view = await readReserveBalance({
      address: "So11111111111111111111111111111111111111112",
      mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      rpcUrl: "https://rpc.invalid",
      fetchImpl: async () => {
        throw new Error("down");
      },
    });
    expect(view.balanceUsd).toBeNull();
    expect(view.reason).toBe("unavailable");
    expect(view.address).toBeTruthy();
  });

  it("reads the published treasury vault and does not invent a balance", async () => {
    resetTreasuryBalanceCache();
    const fetchImpl: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { method: string };
      if (body.method === "getBalance") {
        return { ok: true, json: async () => ({ result: { value: 1_001_000 } }) } as Response;
      }
      return {
        ok: true,
        json: async () => ({
          result: { value: [{ account: { data: { parsed: { info: { tokenAmount: { uiAmount: 12.5 } } } } } }] },
        }),
      } as Response;
    };
    const view = await readTreasuryBalance({ fetchImpl, skipCache: true });
    expect(view.address).toBe(TREASURY.address);
    expect(view.explorerUrl).toBe(TREASURY.explorerUrl);
    expect(view.sol).toBe(0.001001);
    expect(view.usdc).toBe(12.5);
  });

  it("a failed treasury read is unavailable, not zero", async () => {
    resetTreasuryBalanceCache();
    const view = await readTreasuryBalance({
      skipCache: true,
      fetchImpl: async () => {
        throw new Error("down");
      },
    });
    expect(view.address).toBe(TREASURY.address);
    expect(view.sol).toBeNull();
    expect(view.usdc).toBeNull();
    expect(view.reason).toBe("unavailable");
  });
});

describe("funded orders follow the venue only when live", () => {
  it("uses the venue price for a funded account and leaves evaluations simulated", async () => {
    const calls: string[] = [];
    const port: FundedLivePort = {
      mode: "live",
      healthLabel: () => "live",
      halted: () => false,
      async submit(o) {
        calls.push(o.challengeId);
        return { ok: true, price: 123.45, size: o.size, signature: "siglive", subaccountIndex: 7, liquidity: "taker" };
      },
      async recordDryRun() {},
      async notePnl() {},
      async publicFills() {
        return [];
      },
      async status() {
        return { mode: "live", halted: false, markets: ["EURUSD"], dailyPnlUsd: 0, exposureUsd: 0 };
      },
      async halt() {},
      async resume() {},
    };
    const { svc } = makeRig({ fundedLive: () => port });
    const funded = await svc.create({ tier: "squire", stage: "funded", wallet: "w", knight: "Pip" });
    expect(funded.ceremonies.map((c) => c.kind)).toEqual(["funded"]);
    const evaln = await svc.create({ tier: "squire", stage: "evaluation", wallet: "w", knight: "Pip" });
    const live = await svc.placeOrder(funded.id, { symbol: "SOL", side: "buy", size: 1, type: "market" }, { clientOrderId: "k1" });
    expect(live.accepted).toBe(true);
    expect(live.fills[0]?.price).toBe(123.45);
    expect(calls).toEqual([funded.id]);
    const sim = await svc.placeOrder(evaln.id, { symbol: "SOL", side: "buy", size: 1, type: "market" });
    expect(sim.accepted).toBe(true);
    expect(sim.fills[0]?.price).not.toBe(123.45);
    expect(calls).toEqual([funded.id]);
    const again = await svc.placeOrder(funded.id, { symbol: "SOL", side: "buy", size: 1, type: "market" }, { clientOrderId: "k1" });
    expect(again.fills[0]?.price).toBe(123.45);
    expect(calls).toEqual([funded.id, funded.id]);
  });

  it("rejects a live send that fails instead of simulating it", async () => {
    const port: FundedLivePort = {
      mode: "live",
      healthLabel: () => "live",
      halted: () => false,
      async submit() {
        return { ok: false, reason: "funded_live_halted" };
      },
      async recordDryRun() {},
      async notePnl() {},
      async publicFills() {
        return [];
      },
      async status() {
        return { mode: "live", halted: true, markets: [], dailyPnlUsd: 0, exposureUsd: 0 };
      },
      async halt() {},
      async resume() {},
    };
    const { svc } = makeRig({ fundedLive: () => port });
    const funded = await svc.create({ tier: "squire", stage: "funded", wallet: "w" });
    const res = await svc.placeOrder(funded.id, { symbol: "SOL", side: "buy", size: 1, type: "market" });
    expect(res.accepted).toBe(false);
    expect(res.reason).toBe("funded_live_halted");
    expect(res.state.account.balance).toBe(5_000);
  });

  it("rests a live limit and a live stop without sending them", async () => {
    const seen: string[] = [];
    const port: FundedLivePort = {
      mode: "live",
      healthLabel: () => "live",
      halted: () => false,
      async submit(o) {
        seen.push(o.type ?? "market");
        return { ok: true, price: o.limitPrice ?? o.refPrice, size: o.size, signature: "sig", subaccountIndex: 4, liquidity: "taker" };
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
    const funded = await rig.svc.create({ tier: "squire", stage: "funded", wallet: "w" });
    const mark = (await rig.market.snapshot("SOL")).markPrice;
    const opened = await rig.svc.placeOrder(funded.id, { symbol: "SOL", side: "buy", size: 1, type: "market" });
    expect(opened.accepted).toBe(true);
    expect(seen).toEqual(["market"]);
    const lim = await rig.svc.placeOrder(funded.id, { symbol: "SOL", side: "sell", size: 1, type: "limit", limitPrice: +(mark * 1.05).toFixed(2), reduceOnly: true });
    expect(lim.accepted).toBe(true);
    expect(lim.order?.status).toBe("open");
    expect(lim.fills).toEqual([]);
    const stop = await rig.svc.placeOrder(funded.id, { symbol: "SOL", side: "sell", size: 1, type: "stop", triggerPrice: +(mark * 0.95).toFixed(2), reduceOnly: true });
    expect(stop.accepted).toBe(true);
    expect(stop.fills).toEqual([]);
    expect(stop.order?.status).toBe("open");
    expect(seen).toEqual(["market"]);
  });
});

describe("funded subaccount admin", () => {
  it("halt, fund, and flatten are explicit admin actions", async () => {
    const calls: string[] = [];
    const port: FundedLivePort = {
      mode: "dry_run",
      healthLabel: () => "dry_run",
      halted: () => false,
      async submit() {
        return { ok: false, reason: "no" };
      },
      async recordDryRun() {},
      async notePnl() {},
      async publicFills() {
        return [];
      },
      async status() {
        return {
          mode: "dry_run",
          halted: false,
          markets: ["EURUSD"],
          dailyPnlUsd: 0,
          exposureUsd: 0,
          fundingEnabled: false,
          mainnet: false,
          accounts: [{ challengeId: "ch1", subaccountIndex: 3, traderPdaIndex: 0, status: "awaiting_funding", onchain: false, accountSizeUsd: 5000, collateralUsd: 0, halted: false, drift: false, positions: [] }],
        };
      },
      async halt() {
        calls.push("halt");
      },
      async resume() {},
      async haltAccount(id) {
        calls.push(`halt:${id}`);
      },
      async fundAccount(id) {
        calls.push(`fund:${id}`);
        return { ok: false, reason: "funding_disabled", status: "awaiting_funding" };
      },
      async flatten() {
        calls.push("flatten");
        return { planned: 1, sent: 0 };
      },
    };
    const { svc } = makeRig();
    const app = buildApp({ service: svc, fundedLive: port, adminToken: "admin-token-for-tests-0123456789abcdef", rateLimits: false });
    const headers = { authorization: "Bearer admin-token-for-tests-0123456789abcdef" };
    expect((await app.inject({ method: "POST", url: "/admin/funded-live/accounts/ch1/halt", headers })).statusCode).toBe(200);
    const fund = await app.inject({ method: "POST", url: "/admin/funded-live/accounts/ch1/fund", headers });
    expect(fund.json().fund).toMatchObject({ ok: false, reason: "funding_disabled" });
    const flat = await app.inject({ method: "POST", url: "/admin/funded-live/flatten", headers });
    expect(flat.json()).toMatchObject({ planned: 1, sent: 0 });
    expect(calls).toEqual(["halt:ch1", "fund:ch1", "flatten"]);
    const overview = await app.inject({ method: "GET", url: "/admin/overview", headers });
    expect(overview.json().fundedLive.accounts[0].subaccountIndex).toBe(3);
  });
});
