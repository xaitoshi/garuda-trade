import { describe, expect, it } from "vitest";
import { FakeKnights, FakeUsdc } from "@garuda/chain";
import {
  InMemoryOrderStore,
  InMemorySlotStore,
  PaymentRequiredProvider,
  PurchaseService,
  SquireSale,
  orderChallengeId,
  runKnightBackfill,
  type PaymentOrder,
  type SaleConfig,
} from "../src/index.js";
import { makeRig } from "./helpers.js";

const W = (i: number) => `Wallet${String(i).padStart(4, "0")}`.padEnd(44, "1");

function mintShop() {
  const knights = new FakeKnights();
  const usdc = new FakeUsdc();
  const store = new InMemoryOrderStore();
  const rig = makeRig({ knights, requirePayment: true, payments: new PaymentRequiredProvider(), deferKnightMint: true });
  const config: SaleConfig = {
    sale: "squire-launch",
    tier: "squire",
    cap: 100,
    displayCap: 100,
    opensAt: rig.clock.t - 1,
    override: "auto",
    testWallets: new Set(),
    waitlistTiers: ["knight", "paladin", "ascended"],
  };
  const sale = new SquireSale(config, new InMemorySlotStore(), true, () => rig.clock.t);
  const purchases = new PurchaseService({
    service: rig.svc,
    usdc,
    store,
    now: () => rig.clock.t,
    mainnet: { sale },
    bestEffortKnightMint: true,
  });
  let n = 0;
  const pay = (q: { reference: string; amountBaseUnits: string }, wallet: string) =>
    usdc.addPayment({ signature: `sig${++n}`.padEnd(88, "x"), wallet, reference: q.reference, amountBaseUnits: BigInt(q.amountBaseUnits), at: rig.clock.t });
  return { ...rig, knights, usdc, store, sale, purchases, pay };
}

const order = (p: Partial<PaymentOrder> & Pick<PaymentOrder, "id" | "status">): PaymentOrder => ({
  kind: "challenge",
  wallet: W(1),
  tier: "squire",
  listUsd: 39,
  discountPct: 0,
  amountUsd: 39,
  amountBaseUnits: "39000000",
  reference: "ref",
  createdAt: 1,
  updatedAt: 1,
  expiresAt: 2,
  ...p,
});

describe("mainnet knight mint", () => {
  it("does nothing when the flag is off", async () => {
    const purchases = new PurchaseService({ service: makeRig().svc, usdc: new FakeUsdc() });
    expect(await purchases.retryKnightMints()).toEqual({ minted: 0, failed: 0, pending: 0, linked: 0 });
  });

  it("mints after the challenge is saved, frozen, to the buyer", async () => {
    const s = mintShop();
    const q = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire" });
    const seen: string[] = [];
    const orig = s.knights.mint.bind(s.knights);
    s.knights.mint = async (input) => {
      const ch = await s.svc.getState(orderChallengeId(input.orderId), { refresh: false });
      seen.push(ch.knightId ?? "saved-without-knight");
      return orig(input);
    };
    const out = await s.purchases.confirm(q.orderId, { signature: s.pay(q, W(1)), wallet: W(1) });
    expect(seen).toEqual(["saved-without-knight"]);
    expect(out.status).toBe("fulfilled");
    expect(out.order.knightMint).toBe("minted");
    expect(out.order.knightId).toBe(s.knights.assetAddress(q.orderId));
    expect(await s.knights.get(out.order.knightId!)).toMatchObject({ owner: W(1), tier: "squire", level: 1, frozen: true, genuine: true });
    expect((await s.svc.getState(out.order.challengeId!, { refresh: false })).knightId).toBe(out.order.knightId);
    expect((await s.sale.status()).sold).toBe(1);
    expect(s.knights.mintCalls).toBe(1);
  });

  it("a mint failure leaves the order fulfilled, the slot sold, and the mint pending retry", async () => {
    const s = mintShop();
    const q = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire" });
    s.knights.failMints = 1;
    const out = await s.purchases.confirm(q.orderId, { signature: s.pay(q, W(1)), wallet: W(1) });
    expect(out.status).toBe("fulfilled");
    expect(out.order.knightMint).toBe("failed");
    expect(out.order.knightId).toBe(s.knights.assetAddress(q.orderId));
    expect(out.order.failure).toBeUndefined();
    expect(s.usdc.refunds.size).toBe(0);
    expect((await s.sale.status()).sold).toBe(1);
    expect(await s.svc.list({ wallet: W(1) })).toHaveLength(1);
    expect((await s.svc.getState(out.order.challengeId!, { refresh: false })).knightId).toBeUndefined();
    const again = await s.purchases.confirm(q.orderId, { signature: out.order.signature!, wallet: W(1) });
    expect(again.status).toBe("fulfilled");
    expect(again.order.knightMint).toBe("minted");
    expect(again.order.knightId).toBe(out.order.knightId);
    expect(await s.knights.get(again.order.knightId!)).toMatchObject({ owner: W(1), frozen: true });
  });

  it("retries a failed mint onto the same asset and a second retry does not mint again", async () => {
    const s = mintShop();
    const q = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire" });
    s.knights.failMints = 1;
    const out = await s.purchases.confirm(q.orderId, { signature: s.pay(q, W(1)), wallet: W(1) });
    const asset = out.order.knightId;
    expect(s.knights.mintCalls).toBe(1);
    expect(await s.purchases.retryKnightMints()).toMatchObject({ minted: 1, failed: 0 });
    const o = await s.purchases.get(q.orderId);
    expect(o.knightMint).toBe("minted");
    expect(o.knightId).toBe(asset);
    expect(s.knights.mintCalls).toBe(2);
    const saved = await s.store.get(q.orderId);
    saved!.knightMint = "failed";
    await s.store.save(saved!);
    const calls = s.knights.mintCalls;
    expect(await s.purchases.retryKnightMints()).toMatchObject({ minted: 1, failed: 0 });
    expect(s.knights.mintCalls).toBe(calls);
    expect((await s.purchases.get(q.orderId)).knightId).toBe(asset);
    expect((await s.knights.get(asset!))!.owner).toBe(W(1));
  });

  it("backfill dry-run lists fulfilled squires that lack a knight and does not mint", async () => {
    const orders = [
      order({ id: "ord_have", status: "fulfilled", knightMint: "minted", knightId: "RealAsset111" }),
      order({ id: "ord_miss", status: "fulfilled", knightId: "kn_abc" }),
      order({ id: "ord_fail", status: "fulfilled", knightMint: "failed", knightId: "pred_ord_fail" }),
      order({ id: "ord_pend", status: "pending" }),
      order({ id: "ord_knight", status: "fulfilled", tier: "knight", knightId: "kn_x" }),
      order({ id: "ord_pixel", status: "fulfilled", tier: "pixel_knight", knightId: "kn_px" }),
    ];
    let calls = 0;
    const dry = await runKnightBackfill({
      orders,
      dryRun: true,
      assetFor: (id) => `asset_${id}`,
      mint: async () => {
        calls++;
        return { asset: "nope" };
      },
    });
    expect(calls).toBe(0);
    expect(dry.dryRun).toBe(true);
    if (dry.dryRun) expect(dry.planned.map((p) => p.orderId).sort()).toEqual(["ord_fail", "ord_miss", "ord_pixel"]);
    const live = await runKnightBackfill({
      orders,
      dryRun: false,
      assetFor: (id) => `asset_${id}`,
      mint: async (o) => {
        calls++;
        return { asset: `asset_${o.id}` };
      },
    });
    expect(calls).toBe(3);
    expect(live).toMatchObject({ dryRun: false, minted: ["ord_miss", "ord_fail", "ord_pixel"], failed: [] });
  });
});
