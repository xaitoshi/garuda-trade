import { beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { MAINNET_USDC_MINT } from "@garuda/chain";
import { AuthService, buildApp } from "../src/index.js";
import { explorerAddress, explorerTx, readReserveBalance } from "../src/transparency.js";
import { HOUR } from "./helpers.js";
import { bearer, newWallet, signIn, type TestWallet } from "./http-helpers.js";
import { earn, makePayoutRig, type PayoutRig } from "./payout-helpers.js";

const ADMIN = "admin-token-for-tests-0123456789abcdef";
const admin = { authorization: `Bearer ${ADMIN}` };
const TREASURY = "CCezKqU697kanduvFk8GPwD484DGtKH46tfV9o7T2xKq";

describe("mainnet payout HTTP: mandatory manual approval", () => {
  let rig: PayoutRig;
  let app: FastifyInstance;
  let alice: TestWallet;
  let ta: string;
  let id: string;

  beforeEach(async () => {
    rig = makePayoutRig({ deps: { payoutPolicy: { split: 0.8, minUsd: 20, autoMaxUsd: 0, bestDayMaxShare: 1 } } });
    const authSvc = new AuthService({ now: () => rig.clock.t, sessionTtlMs: 7 * 24 * HOUR });
    app = buildApp({
      service: rig.svc,
      payouts: rig.payouts,
      auth: authSvc,
      rateLimits: false,
      adminToken: ADMIN,
      payoutCluster: "mainnet-beta",
      reserve: {
        address: TREASURY,
        mint: MAINNET_USDC_MINT,
        rpcUrl: "https://rpc.example/mainnet",
        cluster: "mainnet-beta",
        fetchImpl: (async () =>
          ({
            ok: true,
            json: async () => ({
              result: { value: [{ account: { data: { parsed: { info: { tokenAmount: { uiAmount: 1250.5 } } } } } }] },
            }),
          }) as Response) as typeof fetch,
      },
    });
    alice = newWallet();
    ta = await signIn(app, alice);
    id = (await rig.svc.create({ tier: "knight", stage: "funded", wallet: alice.address })).id;
    await earn(rig, id, { size: 10 });
  });

  const request = (key?: string) =>
    app.inject({ method: "POST", url: `/challenges/${id}/payouts`, headers: { ...bearer(ta), ...(key ? { "idempotency-key": key } : {}) } });

  it("reports autoApproveUpToUsd 0 and cluster mainnet-beta", async () => {
    const r = (await app.inject({ method: "GET", url: "/rules" })).json();
    expect(r.payouts).toMatchObject({ autoApproveUpToUsd: 0, enabled: true, cluster: "mainnet-beta" });
    const h = (await app.inject({ method: "GET", url: "/health" })).json();
    expect(h.payouts).toMatchObject({ autoMaxUsd: 0 });
  });

  it("request -> pending_approval -> admin approve -> executor send -> paid", async () => {
    const quote = (await app.inject({ method: "GET", url: `/challenges/${id}/payout-quote`, headers: bearer(ta) })).json();
    expect(quote.autoApprove).toBe(false);

    const p = (await request("mainnet-key-0001")).json();
    expect(p).toMatchObject({ status: "pending_approval", needsApproval: true });
    await rig.payouts.idle();
    expect(rig.exec.submitCalls).toBe(0);

    const ok = await app.inject({ method: "POST", url: `/admin/payouts/${p.id}/approve`, headers: admin });
    expect(ok.statusCode).toBe(200);
    await rig.payouts.idle();
    const done = (await app.inject({ method: "GET", url: `/payouts/${p.id}`, headers: bearer(ta) })).json();
    expect(done.status).toBe("paid");
    expect(done.signature).toMatch(/^fakesig_/);
    expect(rig.exec.submitCalls).toBe(1);
  });

  it("request -> admin reject -> profit sweep reversed", async () => {
    const before = (await rig.svc.getState(id)).account.balance;
    const p = (await request("mainnet-key-0002")).json();
    expect(p.status).toBe("pending_approval");
    expect((await rig.svc.getState(id)).account.balance).toBeLessThan(before);

    const rj = await app.inject({ method: "POST", url: `/admin/payouts/${p.id}/reject`, headers: admin, payload: { reason: "manual review declined" } });
    expect(rj.statusCode).toBe(200);
    expect(rj.json().payout.status).toBe("rejected");
    expect((await rig.svc.getState(id)).account.balance).toBeCloseTo(before, 6);
    expect(rig.exec.submitCalls).toBe(0);
  });

  it("admin retry sends a failed payout", async () => {
    const p = (await request("mainnet-key-0003")).json();
    rig.exec.failHardNext = 1;
    await app.inject({ method: "POST", url: `/admin/payouts/${p.id}/approve`, headers: admin });
    await rig.payouts.idle();
    expect((await app.inject({ method: "GET", url: `/admin/payouts/${p.id}`, headers: admin })).json().payout.status).toBe("failed");
    expect((await app.inject({ method: "POST", url: `/admin/payouts/${p.id}/retry`, headers: admin })).statusCode).toBe(200);
    await rig.payouts.idle();
    expect((await app.inject({ method: "GET", url: `/payouts/${p.id}`, headers: bearer(ta) })).json().status).toBe("paid");
  });

  it("/verify reports mainnet-beta, mainnet explorer links, and the mocked treasury reserve", async () => {
    const p = (await request("mainnet-key-0004")).json();
    await app.inject({ method: "POST", url: `/admin/payouts/${p.id}/approve`, headers: admin });
    await rig.payouts.idle();
    const paid = await rig.payouts.get(p.id);
    expect(paid.status).toBe("paid");

    const verify = (await app.inject({ method: "GET", url: "/verify" })).json();
    expect(verify.reserve).toMatchObject({
      address: TREASURY,
      cluster: "mainnet-beta",
      mint: MAINNET_USDC_MINT,
      balanceUsd: 1250.5,
      explorerUrl: `https://explorer.solana.com/address/${TREASURY}`,
    });
    expect(verify.reserve.explorerUrl).not.toMatch(/cluster=devnet/);
    const row = verify.payouts.find((x: { id: string }) => x.id === p.id);
    expect(row.explorerUrl).toBe(`https://explorer.solana.com/tx/${paid.signature}`);
    expect(row.explorerUrl).not.toMatch(/cluster=/);

    const csv = await app.inject({ method: "GET", url: "/verify/payouts.csv" });
    expect(csv.body).toContain(`https://explorer.solana.com/tx/${paid.signature}`);
    expect(csv.body).not.toContain("cluster=devnet");
  });
});

describe("explorer and reserve cluster helpers", () => {
  it("keeps devnet query strings and drops them on mainnet", () => {
    expect(explorerTx("sig")).toBe("https://explorer.solana.com/tx/sig?cluster=devnet");
    expect(explorerTx("sig", "mainnet-beta")).toBe("https://explorer.solana.com/tx/sig");
    expect(explorerAddress("addr", "mainnet-beta")).toBe("https://explorer.solana.com/address/addr");
  });

  it("reads a mocked mainnet reserve balance without calling a real RPC", async () => {
    const view = await readReserveBalance({
      address: TREASURY,
      mint: MAINNET_USDC_MINT,
      rpcUrl: "https://rpc.example/mainnet",
      cluster: "mainnet-beta",
      fetchImpl: (async () =>
        ({
          ok: true,
          json: async () => ({ result: { value: [{ account: { data: { parsed: { info: { tokenAmount: { uiAmount: 42 } } } } } }] } }),
        }) as Response) as typeof fetch,
    });
    expect(view).toMatchObject({ cluster: "mainnet-beta", balanceUsd: 42, mint: MAINNET_USDC_MINT });
  });
});
