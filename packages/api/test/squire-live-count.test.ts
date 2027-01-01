import { describe, expect, it } from "vitest";
import { FakeKnights, FakeUsdc } from "@garuda/chain";
import { createTestDb } from "@garuda/db";
import { buildApp } from "../src/app.js";
import { CLAIM_MINT_TTL_MS, ClaimCodeService, InMemoryClaimStore, PgClaimStore } from "../src/claim-codes.js";
import { InMemoryOrderStore, PaymentRequiredProvider, PurchaseService } from "../src/purchases.js";
import { InMemorySlotStore, PgSlotStore, SquireSale, saleConfigFromEnv, type SaleConfig, type SlotStore } from "../src/squire-sale.js";
import { InMemoryWaitlistStore, TierWaitlist } from "../src/tier-waitlist.js";
import { ServiceError } from "../src/service.js";
import { HOUR, makeRig } from "./helpers.js";

const W = (i: number) => `Wallet${String(i).padStart(4, "0")}`.padEnd(44, "1");

/** One shared Squire count: paid checkout, free claims and /launch, wired the way worker/src/server.ts wires them. */
function shop(o: { cap: number; knights?: boolean; slots?: SlotStore; claimStore?: InMemoryClaimStore | PgClaimStore }) {
  const knights = new FakeKnights();
  const withKnights = o.knights ?? false;
  const rig = makeRig({ requirePayment: true, payments: new PaymentRequiredProvider(), ...(withKnights ? { knights, deferKnightMint: true } : {}) });
  const config: SaleConfig = { sale: "squire-launch", tier: "squire", cap: o.cap, displayCap: o.cap, opensAt: rig.clock.t - 1, override: "auto", testWallets: new Set(), waitlistTiers: ["knight", "paladin", "ascended"] };
  const sale = new SquireSale(config, o.slots ?? new InMemorySlotStore(), true, () => rig.clock.t);
  const codes = new ClaimCodeService(o.claimStore ?? new InMemoryClaimStore(), rig.svc, () => rig.clock.t, withKnights ? { knights, cluster: "mainnet-beta" } : {});
  sale.useClaims(codes);
  codes.useCapacity({ squireLeft: async () => (await sale.status()).left });
  const purchases = new PurchaseService({ service: rig.svc, usdc: new FakeUsdc(), store: new InMemoryOrderStore(), now: () => rig.clock.t, mainnet: { sale }, claimCodes: codes });
  const waitlist = new TierWaitlist(new InMemoryWaitlistStore(), config.waitlistTiers);
  const app = buildApp({ service: rig.svc, purchases, claimCodes: codes, rateLimits: false, now: () => rig.clock.t, launch: { sale, waitlist } });
  const err = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      if (e instanceof ServiceError) return `${e.status}:${e.code}`;
      throw e;
    }
    return "ok";
  };
  const claimDirect = async (wallet: string) => {
    const [c] = await codes.generate({ actor: "ops" });
    return codes.redeem(c!.code, wallet);
  };
  return { rig, knights, sale, codes, purchases, app, err, claimDirect };
}

describe("Squire live count: left = cap - paid sold - held checkout slots - free-code accounts - free claim holds", () => {
  it("is computed from real rows, never a fixed number, and the env override is gone", async () => {
    expect(saleConfigFromEnv({ SQUIRE_DISPLAY_LEFT: "93" })).not.toHaveProperty("displayLeft");
    const s = shop({ cap: 10 });
    expect(await s.sale.status()).toMatchObject({ state: "open", cap: 10, left: 10, sold: 0, claimed: 0 });
    expect(await s.sale.hold("o1", s.rig.clock.t + HOUR, W(1))).toBe(true);
    expect(await s.sale.sell("o1", W(1))).toBe(true);
    await s.claimDirect(W(2));
    await s.claimDirect(W(3));
    expect(await s.sale.status()).toMatchObject({ cap: 10, left: 7, sold: 1, claimed: 2 });
    await s.purchases.quoteChallenge({ wallet: W(4), tier: "squire" }); // a held checkout slot
    const launch = (await s.app.inject({ method: "GET", url: "/launch" })).json().squire;
    expect(launch).toEqual({ tier: "squire", state: "open", opensAt: expect.any(Number), cap: 10, left: 6, sold: 1, claimed: 2, checkout: true });
  });

  it("free claims and paid checkout close together when it reaches 0", async () => {
    const s = shop({ cap: 3 });
    await s.claimDirect(W(1));
    await s.claimDirect(W(2));
    expect(await s.err(s.purchases.quoteChallenge({ wallet: W(3), tier: "squire" }))).toBe("ok"); // the last one
    expect(await s.sale.status()).toMatchObject({ state: "sold_out", left: 0 });
    expect(await s.err(s.purchases.quoteChallenge({ wallet: W(4), tier: "squire" }))).toBe("409:sold_out");
    const [code] = await s.codes.generate({ actor: "ops" });
    const r = await s.app.inject({ method: "POST", url: "/claim/redeem", payload: { code: code!.code, wallet: W(5) } });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ error: "sold_out" });
    expect((await s.codes.list()).find((c) => c.code === code!.code)!.uses).toBe(0); // the code is not used up
    // the held checkout slot lapses: one is left again, and the claim works
    s.rig.clock.t += 24 * HOUR;
    expect((await s.sale.status()).left).toBe(1);
    expect((await s.codes.redeem(code!.code, W(5))).replayed).toBe(false);
    expect(await s.sale.status()).toMatchObject({ state: "sold_out", left: 0, claimed: 3 });
  });

  it("free claims fill the cap first: paid checkout then reports sold_out, including on the Postgres slot store", async () => {
    for (const pg of [false, true]) {
      const t = pg ? await createTestDb() : undefined;
      const s = shop({ cap: 2, ...(t ? { slots: new PgSlotStore(t.db), claimStore: new PgClaimStore(t.db) } : {}) });
      await s.claimDirect(W(1));
      expect(await s.err(s.purchases.quoteChallenge({ wallet: W(2), tier: "squire" }))).toBe("ok");
      expect(await s.err(s.purchases.quoteChallenge({ wallet: W(3), tier: "squire" }))).toBe("409:sold_out");
      expect(await s.sale.status()).toMatchObject({ state: "sold_out", left: 0, sold: 0, claimed: 1 });
    }
  });

  it("an active claim prepare hold takes a slot until it lapses; the holder can renew it at 0; confirm keeps it", async () => {
    const s = shop({ cap: 2, knights: true });
    const [a, b, c] = await s.codes.generate({ count: 3, actor: "ops" });
    const pa = await s.codes.prepareMint(a!.code, W(1), "A");
    expect(pa.status).toBe("sign");
    expect(await s.sale.status()).toMatchObject({ left: 1, claimed: 1 });
    expect(await s.err(s.purchases.quoteChallenge({ wallet: W(2), tier: "squire" }))).toBe("ok");
    expect((await s.sale.status()).left).toBe(0);
    // the sale is full: a new wallet cannot start a claim, but wallet 1 can re-prepare its own hold
    await expect(s.codes.prepareMint(b!.code, W(3), "B")).rejects.toMatchObject({ status: 409, code: "sold_out" });
    expect((await s.codes.prepareMint(a!.code, W(1), "A")).status).toBe("sign");
    // landed and confirmed: the hold becomes an account, the count does not move
    s.knights.landUserMint((pa as { asset: string }).asset);
    await s.codes.confirmMint(a!.code, W(1));
    expect(await s.sale.status()).toMatchObject({ left: 0, claimed: 1 });
    // hold and quote lapse
    s.rig.clock.t += 24 * HOUR;
    expect((await s.sale.status()).left).toBe(1);
    expect((await s.codes.prepareMint(c!.code, W(4), "C")).status).toBe("sign");
    expect((await s.sale.status()).left).toBe(0);
    s.rig.clock.t += CLAIM_MINT_TTL_MS + 1;
    expect((await s.sale.status()).left).toBe(1);
  });

  it("discount-code checkouts count once (as paid slots), never as free claims", async () => {
    const s = shop({ cap: 5 });
    const [d] = await s.codes.generate({ kind: "pct_off", value: 10, actor: "ops" });
    await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire", code: d!.code });
    expect(await s.sale.status()).toMatchObject({ left: 4, sold: 0, claimed: 0 });
  });
});

describe("PgClaimStore.freeSquireUsage", () => {
  it("counts free-code accounts and live holds only", async () => {
    const t = await createTestDb();
    const knights = new FakeKnights();
    const rig = makeRig({ requirePayment: true, payments: new PaymentRequiredProvider(), knights, deferKnightMint: true });
    const store = new PgClaimStore(t.db);
    const codes = new ClaimCodeService(store, rig.svc, () => rig.clock.t, { knights, cluster: "mainnet-beta" });
    const [a, b] = await codes.generate({ count: 2, actor: "ops" });
    expect(await store.freeSquireUsage(rig.clock.t)).toEqual({ used: 0, held: 0 });
    const pa = (await codes.prepareMint(a!.code, W(1), "A")) as { asset: string };
    await codes.prepareMint(b!.code, W(2), "B");
    expect(await store.freeSquireUsage(rig.clock.t)).toEqual({ used: 0, held: 2 });
    knights.landUserMint(pa.asset);
    await codes.confirmMint(a!.code, W(1));
    expect(await store.freeSquireUsage(rig.clock.t)).toEqual({ used: 1, held: 1 });
    expect(await store.freeSquireUsage(rig.clock.t + CLAIM_MINT_TTL_MS + 1)).toEqual({ used: 1, held: 0 });
    const [d] = await codes.generate({ kind: "usd_off", value: 5, actor: "ops" });
    await codes.reserveDiscount({ code: d!.code, wallet: W(3), orderId: "ord1", tier: "squire", quantity: 1, expiresAt: rig.clock.t + HOUR });
    await codes.consumeDiscount(d!.code, "ord1", W(3));
    expect(await store.freeSquireUsage(rig.clock.t)).toEqual({ used: 1, held: 1 });
  });
});
