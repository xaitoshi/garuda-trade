import { describe, expect, it } from "vitest";
import { PAYOUT_ECONOMICS, quotePayout } from "@garuda/risk-engine";
import { buildApp } from "../src/app.js";
import { makeRig } from "./helpers.js";
import type { FundedLivePort } from "../src/funded-live-port.js";
import { readReserveBalance } from "../src/transparency.js";

describe("public transparency", () => {
  it("verify and stats are empty of invented numbers, and a payout still resets equity", async () => {
    const { svc } = makeRig();
    const app = buildApp({ service: svc, rateLimits: false });
    const verify = await app.inject({ method: "GET", url: "/verify" });
    expect(verify.statusCode).toBe(200);
    const body = verify.json();
    expect(body.rules.version).toBe("1.4.0");
    expect(body.rules.common.profitSplit).toBe(0.8);
    expect(body.payoutEconomics.reducesAccountEquity).toBe(true);
    expect(body.payoutEconomics.neverReducesEquity).toBe(false);
    expect(body.payouts).toEqual([]);
    expect(body.payoutStats).toEqual({ count: 0, totalUsd: 0, medianTimeToPayMs: null });
    expect(body.reserve.address).toBeNull();
    expect(body.reserve.balanceUsd).toBeNull();
    expect(body.execution.fundedLiveRouting).toBe("disabled");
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

  it("the leaderboard lists only opted-in funded accounts and hides the wallet until asked", async () => {
    const { svc } = makeRig();
    const funded = await svc.create({ tier: "knight", stage: "funded", wallet: "WalletPubkey1111111111111111111111111111111", knight: "Pip" });
    const app = buildApp({ service: svc, rateLimits: false });
    expect((await app.inject({ method: "GET", url: "/leaderboard" })).json().rows).toEqual([]);
    expect((await app.inject({ method: "GET", url: `/public/accounts/${funded.id}` })).statusCode).toBe(404);
    await svc.setListing(funded.id, { listed: true, showWallet: false });
    const rows = (await app.inject({ method: "GET", url: "/leaderboard" })).json().rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].knight).toBe("Pip");
    expect(rows[0].wallet).toBeUndefined();
    expect(JSON.stringify(rows)).not.toContain("WalletPubkey");
    await svc.setListing(funded.id, { listed: true, showWallet: true });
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
});
