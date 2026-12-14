import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import {
  FakeUsdc,
  MAINNET_GENESIS_HASH,
  MAINNET_USDC_MINT,
  MainnetUsdcReceiver,
  assertMainnetCluster,
  associatedTokenAddress,
  mainnetCheckoutConfig,
  type JsonRpc,
} from "@garuda/chain";
import { createTestDb, realPostgresRequested } from "@garuda/db";
import {
  InMemoryOrderStore,
  InMemorySlotStore,
  InMemoryWaitlistStore,
  PaymentRequiredProvider,
  PgOrderStore,
  PgSlotStore,
  PgWaitlistStore,
  PurchaseService,
  ServiceError,
  SquireSale,
  TierWaitlist,
  base58Encode,
  buildApp,
  saleConfigFromEnv,
  type OrderStore,
  type SaleConfig,
  type SlotStore,
} from "../src/index.js";
import { HOUR, makeRig } from "./helpers.js";
import { bearer, newWallet, signIn } from "./http-helpers.js";

const err = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof ServiceError) return `${e.status}:${e.code}`;
    throw e;
  }
  return "ok";
};

// ------------------------------------------------------------------------------------------------ onchain verification

const RECEIVER = "CCezKqU697kanduvFk8GPwD484DGtKH46tfV9o7T2xKq";
const PAYER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const OTHER_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const addr = () => base58Encode(randomBytes(32));
const SIG = "5".repeat(88);

type Bal = { accountIndex: number; mint: string; owner: string; uiTokenAmount: { amount: string } };

/** A jsonParsed getTransaction result: payer -> destination token account, with the order reference attached. */
function tx(o: { reference: string; amount: bigint; mint?: string; dest?: string; destOwner?: string; err?: unknown; payerSigns?: boolean }) {
  const mint = o.mint ?? MAINNET_USDC_MINT;
  const payerAta = associatedTokenAddress(PAYER, mint);
  const dest = o.dest ?? associatedTokenAddress(RECEIVER, mint);
  const keys = [
    { pubkey: PAYER, signer: o.payerSigns ?? true },
    { pubkey: payerAta, signer: false },
    { pubkey: dest, signer: false },
    { pubkey: o.reference, signer: false },
  ];
  const pre: Bal[] = [
    { accountIndex: 1, mint, owner: PAYER, uiTokenAmount: { amount: "100000000" } },
    { accountIndex: 2, mint, owner: o.destOwner ?? RECEIVER, uiTokenAmount: { amount: "5000000" } },
  ];
  const post: Bal[] = [
    { accountIndex: 1, mint, owner: PAYER, uiTokenAmount: { amount: String(100_000_000n - o.amount) } },
    { accountIndex: 2, mint, owner: o.destOwner ?? RECEIVER, uiTokenAmount: { amount: String(5_000_000n + o.amount) } },
  ];
  return { blockTime: Math.floor(Date.now() / 1000), meta: { err: o.err ?? null, preTokenBalances: pre, postTokenBalances: post }, transaction: { message: { accountKeys: keys } } };
}

function rpcWith(result: unknown, calls: unknown[][] = []): JsonRpc {
  return {
    async call(method: string, params: unknown[] = []) {
      calls.push([method, ...params]);
      if (method === "getGenesisHash") return result;
      if (method === "getTransaction") return result;
      return null;
    },
  };
}

describe("mainnet USDC verification", () => {
  const verify = (rpc: JsonRpc, reference: string, fee = 39_000_000n) =>
    new MainnetUsdcReceiver({ rpc, receiver: RECEIVER }).verifyPayment({ signature: SIG, wallet: PAYER, reference, amountBaseUnits: fee, notBeforeMs: Date.now() - HOUR });

  it("accepts USDC that lands in the receiver's associated token account, read at FINALIZED commitment", async () => {
    const ref = addr();
    const calls: unknown[][] = [];
    const v = await verify(rpcWith(tx({ reference: ref, amount: 39_000_000n }), calls), ref);
    expect(v).toMatchObject({ status: "confirmed", paidBaseUnits: 39_000_000n });
    expect(calls[0]![0]).toBe("getTransaction");
    expect((calls[0]![2] as { commitment: string }).commitment).toBe("finalized");
  });

  it("uses the real USDC mint by default", () => {
    const r = new MainnetUsdcReceiver({ rpc: rpcWith(null), receiver: RECEIVER });
    expect(r.mint).toBe("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
    expect(r.receiverTokenAccount).toBe(associatedTokenAddress(RECEIVER, MAINNET_USDC_MINT));
  });

  it("overpaying is fine, underpaying is rejected", async () => {
    const ref = addr();
    expect((await verify(rpcWith(tx({ reference: ref, amount: 40_000_000n })), ref)).status).toBe("confirmed");
    expect(await verify(rpcWith(tx({ reference: ref, amount: 38_999_999n })), ref)).toMatchObject({ status: "invalid", reason: "underpaid" });
  });

  it("rejects the wrong mint", async () => {
    const ref = addr();
    expect(await verify(rpcWith(tx({ reference: ref, amount: 39_000_000n, mint: OTHER_MINT })), ref)).toMatchObject({ status: "invalid", reason: "no_transfer_to_treasury" });
  });

  it("rejects USDC sent to a token account the receiver owns that is not its associated token account", async () => {
    const ref = addr();
    expect(await verify(rpcWith(tx({ reference: ref, amount: 39_000_000n, dest: addr() })), ref)).toMatchObject({ status: "invalid", reason: "no_transfer_to_treasury" });
  });

  it("rejects a transfer to someone else, a failed tx, a missing reference and a payer that did not sign", async () => {
    const ref = addr();
    expect((await verify(rpcWith(tx({ reference: ref, amount: 39_000_000n, destOwner: PAYER, dest: addr() })), ref)).status).toBe("invalid");
    expect(await verify(rpcWith(tx({ reference: ref, amount: 39_000_000n, err: { InstructionError: [0, "x"] } })), ref)).toMatchObject({ reason: "transaction_failed" });
    expect(await verify(rpcWith(tx({ reference: addr(), amount: 39_000_000n })), ref)).toMatchObject({ reason: "reference_missing" });
    expect(await verify(rpcWith(tx({ reference: ref, amount: 39_000_000n, payerSigns: false })), ref)).toMatchObject({ reason: "payer_not_signer" });
  });

  it("not finalized yet (RPC returns null) is pending, not paid", async () => {
    expect((await verify(rpcWith(null), addr())).status).toBe("pending");
  });

  it("never sends a refund", async () => {
    const r = new MainnetUsdcReceiver({ rpc: rpcWith(null), receiver: RECEIVER });
    await expect(r.refund({ orderId: "o", toTokenAccount: PAYER, amountBaseUnits: 1n })).rejects.toThrow(/manual_refund_required/);
  });

  it("boots only against mainnet", async () => {
    await expect(assertMainnetCluster(rpcWith(MAINNET_GENESIS_HASH))).resolves.toBeUndefined();
    await expect(assertMainnetCluster(rpcWith("EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"))).rejects.toThrow(/not Solana mainnet/);
  });

  it("CHECKOUT_MAINNET must be exactly true, with a valid receiver, and never next to devnet checkout", () => {
    expect(mainnetCheckoutConfig({}).on).toBe(false);
    expect(mainnetCheckoutConfig({ CHECKOUT_MAINNET: "1", GARUDA_PAYMENT_RECEIVER: RECEIVER }).on).toBe(false);
    expect(mainnetCheckoutConfig({ CHECKOUT_MAINNET: "true" })).toMatchObject({ on: false, reason: expect.stringMatching(/RECEIVER/) });
    expect(mainnetCheckoutConfig({ CHECKOUT_MAINNET: "true", GARUDA_PAYMENT_RECEIVER: "nope" }).on).toBe(false);
    expect(mainnetCheckoutConfig({ CHECKOUT_MAINNET: "true", GARUDA_PAYMENT_RECEIVER: RECEIVER, GARUDA_CHAIN: "devnet" }).on).toBe(false);
    expect(mainnetCheckoutConfig({ CHECKOUT_MAINNET: "true", GARUDA_PAYMENT_RECEIVER: RECEIVER, CHECKOUT_RPC_URL: "https://rpc.example/key" })).toMatchObject({ on: true, rpcUrl: "https://rpc.example/key", publicRpc: false });
  });
});

// ------------------------------------------------------------------------------------------------ sale config

describe("Squire sale config", () => {
  it("defaults: enforced cap 101, display cap 100, opens Fri 4 Dec 2026 22:00 SGT, the other paid tiers waitlisted", () => {
    const c = saleConfigFromEnv({});
    expect(c.cap).toBe(101);
    expect(c.displayCap).toBe(100);
    expect(c.opensAt).toBe(Date.parse("2026-12-04T14:00:00Z"));
    expect(c.override).toBe("auto");
    expect(c.waitlistTiers).toEqual(["knight", "paladin", "ascended"]);
  });
  it("reads the overrides and refuses junk", () => {
    const c = saleConfigFromEnv({ SQUIRE_SALE_CAP: "5", SQUIRE_SALE_OPEN: "true", SQUIRE_SALE_TEST_WALLETS: "A, B" });
    expect(c).toMatchObject({ cap: 5, displayCap: 5, override: "open" });
    expect([...c.testWallets]).toEqual(["A", "B"]);
    expect(saleConfigFromEnv({ SQUIRE_SALE_CAP: "101", SQUIRE_DISPLAY_CAP: "100" })).toMatchObject({ cap: 101, displayCap: 100 });
    expect(() => saleConfigFromEnv({ SQUIRE_SALE_CAP: "lots" })).toThrow();
    expect(() => saleConfigFromEnv({ SQUIRE_DISPLAY_CAP: "lots" })).toThrow();
    expect(() => saleConfigFromEnv({ SQUIRE_SALE_CAP: "10", SQUIRE_DISPLAY_CAP: "11" })).toThrow();
    expect(() => saleConfigFromEnv({ SQUIRE_SALE_OPENS_AT: "friday" })).toThrow();
  });
});

// ------------------------------------------------------------------------------------------------ checkout + cap

const W = (i: number) => `Wallet${String(i).padStart(4, "0")}`.padEnd(44, "1");

function launchShop(o: { cap?: number; displayCap?: number; opensAt?: number; override?: SaleConfig["override"]; testWallets?: string[]; store?: OrderStore; slots?: SlotStore; checkoutOn?: boolean } = {}) {
  const usdc = new FakeUsdc();
  const rig = makeRig({ requirePayment: true, payments: new PaymentRequiredProvider() });
  const cap = o.cap ?? 100;
  const config: SaleConfig = {
    sale: "squire-launch",
    tier: "squire",
    cap,
    displayCap: o.displayCap ?? cap,
    opensAt: o.opensAt ?? rig.clock.t - 1,
    override: o.override ?? "auto",
    testWallets: new Set(o.testWallets ?? []),
    waitlistTiers: ["knight", "paladin", "ascended"],
  };
  const sale = new SquireSale(config, o.slots ?? new InMemorySlotStore(), o.checkoutOn ?? true, () => rig.clock.t);
  const purchases = new PurchaseService({ service: rig.svc, usdc, store: o.store ?? new InMemoryOrderStore(), now: () => rig.clock.t, mainnet: { sale } });
  let n = 0;
  const pay = (q: { reference: string; amountBaseUnits: string }, wallet: string, amount?: bigint) =>
    usdc.addPayment({ signature: `sig${++n}`.padEnd(88, "x"), wallet, reference: q.reference, amountBaseUnits: amount ?? BigInt(q.amountBaseUnits), at: rig.clock.t });
  return { ...rig, usdc, sale, purchases, pay };
}

describe("Squire mainnet checkout", () => {
  it("before the open time only test wallets can buy; the page shows prelaunch", async () => {
    const s = launchShop({ opensAt: Date.now() + 365 * 24 * HOUR, testWallets: [W(9)] });
    s.clock.t = Date.now();
    expect(await err(s.purchases.quoteChallenge({ wallet: W(1), tier: "squire" }))).toBe("403:sale_not_open");
    expect((await s.sale.status()).state).toBe("prelaunch");
    const q = await s.purchases.quoteChallenge({ wallet: W(9), tier: "squire" });
    expect(q).toMatchObject({ cluster: "mainnet-beta", amountUsd: 39, amountBaseUnits: "39000000" });
  });

  it("SQUIRE_SALE_OPEN=true opens it early, =false keeps it closed after the time", async () => {
    const early = launchShop({ opensAt: Date.now() + 365 * 24 * HOUR, override: "open" });
    expect(await err(early.purchases.quoteChallenge({ wallet: W(1), tier: "squire" }))).toBe("ok");
    const held = launchShop({ override: "closed" });
    expect(await err(held.purchases.quoteChallenge({ wallet: W(1), tier: "squire" }))).toBe("403:sale_closed");
    expect((await held.sale.status()).state).toBe("closed");
  });

  it("only Squire is on sale; revives are closed", async () => {
    const s = launchShop();
    for (const t of ["knight", "paladin", "ascended"] as const) expect(await err(s.purchases.quoteChallenge({ wallet: W(1), tier: t }))).toBe("409:waitlist_only");
    expect(await err(s.purchases.quoteRevive({ wallet: W(1), challengeId: "x" }))).toBe("409:revive_closed");
  });

  it("pay -> verify -> open a Squire account, idempotently, with no knight NFT", async () => {
    const s = launchShop();
    const q = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire" });
    const sig = s.pay(q, W(1));
    const a = await s.purchases.confirm(q.orderId, { signature: sig, wallet: W(1) });
    expect(a.status).toBe("fulfilled");
    const b = await s.purchases.confirm(q.orderId, { signature: sig, wallet: W(1) });
    expect(b.order.challengeId).toBe(a.order.challengeId);
    expect((await s.svc.list({ wallet: W(1) })).filter((c) => c.tier === "squire")).toHaveLength(1);
    expect(a.order.knightId).toMatch(/^kn_/); // off-chain knight id, nothing minted
    expect(a.order.knightMint).toBeUndefined();
    expect((await s.sale.status()).sold).toBe(1);
  });

  it("asking for a quote twice returns the same order and does not take a second slot", async () => {
    const s = launchShop({ cap: 2 });
    const a = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire" });
    const b = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire" });
    expect(b.orderId).toBe(a.orderId);
    expect((await s.sale.status()).left).toBe(1);
  });

  it("a signature can pay only one order", async () => {
    const s = launchShop();
    const q1 = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire" });
    const q2 = await s.purchases.quoteChallenge({ wallet: W(2), tier: "squire" });
    const sig = s.pay(q1, W(1));
    expect((await s.purchases.confirm(q1.orderId, { signature: sig, wallet: W(1) })).status).toBe("fulfilled");
    expect(await err(s.purchases.confirm(q2.orderId, { signature: sig, wallet: W(2) }))).toBe("409:signature_reused");
  });

  it("underpaying is rejected and the order stays payable", async () => {
    const s = launchShop();
    const q = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire" });
    const bad = s.pay(q, W(1), 38_000_000n);
    expect(await err(s.purchases.confirm(q.orderId, { signature: bad, wallet: W(1) }))).toBe("402:payment_underpaid");
    expect((await s.purchases.get(q.orderId)).status).toBe("pending");
  });

  it("sells out at the cap, then shows sold out; an expired quote gives its slot back", async () => {
    const s = launchShop({ cap: 3 });
    const qs = [];
    for (let i = 1; i <= 3; i++) qs.push(await s.purchases.quoteChallenge({ wallet: W(i), tier: "squire" }));
    expect(await err(s.purchases.quoteChallenge({ wallet: W(4), tier: "squire" }))).toBe("409:sold_out");
    expect(await s.sale.status()).toMatchObject({ state: "sold_out", left: 0 });
    // Two pay, one walks away.
    for (const i of [0, 1]) expect((await s.purchases.confirm(qs[i]!.orderId, { signature: s.pay(qs[i]!, W(i + 1)), wallet: W(i + 1) })).status).toBe("fulfilled");
    s.clock.t += 16 * 60_000;
    const r = await s.purchases.reconcile();
    expect(r.expired).toBe(1);
    expect(await s.sale.status()).toMatchObject({ state: "open", left: 1, sold: 2 });
    expect(await err(s.purchases.quoteChallenge({ wallet: W(4), tier: "squire" }))).toBe("ok");
    expect(await err(s.purchases.quoteChallenge({ wallet: W(5), tier: "squire" }))).toBe("409:sold_out");
  });

  it("shows display cap 100 as sold out while one extra slot stays available to a test wallet", async () => {
    const tester = W(200);
    const otherTester = W(201);
    const s = launchShop({ cap: 101, displayCap: 100, testWallets: [tester, otherTester] });
    for (let i = 1; i <= 100; i++) {
      const q = await s.purchases.quoteChallenge({ wallet: W(i), tier: "squire" });
      expect((await s.purchases.confirm(q.orderId, { signature: s.pay(q, W(i)), wallet: W(i) })).status).toBe("fulfilled");
    }
    expect(await s.sale.status()).toMatchObject({ state: "sold_out", cap: 100, left: 0, sold: 100 });
    expect(await err(s.purchases.quoteChallenge({ wallet: W(101), tier: "squire" }))).toBe("409:sold_out");
    expect(await s.purchases.testSlotFor(tester)).toBe(true);
    expect(await s.purchases.testSlotFor(otherTester)).toBe(true);
    expect(await s.purchases.testSlotFor(W(101))).toBe(false);
    const extra = await s.purchases.quoteChallenge({ wallet: tester, tier: "squire" });
    // Public status stays sold out and never reports a negative remaining or a cap of 101.
    expect(await s.sale.status()).toMatchObject({ state: "sold_out", cap: 100, left: 0, sold: 100 });
    // The wallet holding the last slot can still pay it. The other test wallet cannot.
    expect(await s.purchases.testSlotFor(tester)).toBe(true);
    expect(await s.purchases.testSlotFor(otherTester)).toBe(false);
    expect((await s.purchases.confirm(extra.orderId, { signature: s.pay(extra, tester), wallet: tester })).status).toBe("fulfilled");
    expect(await s.sale.status()).toMatchObject({ state: "sold_out", cap: 100, left: 0, sold: 100 });
    expect(await s.purchases.testSlotFor(tester)).toBe(false);
    expect(await s.purchases.testSlotFor(otherTester)).toBe(false);
    expect(await err(s.purchases.quoteChallenge({ wallet: W(102), tier: "squire" }))).toBe("409:sold_out");
    expect(await err(s.purchases.quoteChallenge({ wallet: otherTester, tier: "squire" }))).toBe("409:sold_out");
  });

  it("testSlot follows the quote gate: allowlisted wallets only, and never while the public sale is open or checkout is off", async () => {
    const tester = W(9);
    const early = launchShop({ opensAt: Date.now() + 365 * 24 * HOUR, testWallets: [tester], checkoutOn: true });
    early.clock.t = Date.now();
    expect((await early.sale.status()).state).toBe("prelaunch");
    expect(await early.purchases.testSlotFor(tester)).toBe(true);
    expect(await early.purchases.testSlotFor(W(1))).toBe(false);
    expect(await err(early.purchases.quoteChallenge({ wallet: tester, tier: "squire" }))).toBe("ok");
    expect(await err(early.purchases.quoteChallenge({ wallet: W(1), tier: "squire" }))).toBe("403:sale_not_open");

    const off = launchShop({ opensAt: Date.now() + 365 * 24 * HOUR, testWallets: [tester], checkoutOn: false });
    off.clock.t = Date.now();
    expect(await off.purchases.testSlotFor(tester)).toBe(false);

    const open = launchShop({ testWallets: [tester] });
    expect((await open.sale.status()).state).toBe("open");
    expect(await open.purchases.testSlotFor(tester)).toBe(false);
    expect(await open.purchases.testSlotFor(W(1))).toBe(false);

    const closed = launchShop({ override: "closed", testWallets: [tester] });
    expect((await closed.sale.status()).state).toBe("closed");
    expect(await closed.purchases.testSlotFor(tester)).toBe(true);
    expect(await closed.purchases.testSlotFor(W(1))).toBe(false);
    expect(await err(closed.purchases.quoteChallenge({ wallet: tester, tier: "squire" }))).toBe("ok");
    expect(await err(closed.purchases.quoteChallenge({ wallet: W(1), tier: "squire" }))).toBe("403:sale_closed");
  });

  it("a payment that lands after sell-out is flagged refund_due for the admin, and nothing is sent automatically", async () => {
    const s = launchShop({ cap: 1 });
    const late = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire" });
    s.clock.t += 16 * 60_000;
    await s.purchases.reconcile(); // W1's quote expires, slot freed
    const q2 = await s.purchases.quoteChallenge({ wallet: W(2), tier: "squire" });
    expect((await s.purchases.confirm(q2.orderId, { signature: s.pay(q2, W(2)), wallet: W(2) })).status).toBe("fulfilled");
    // W1 pays the old quote anyway.
    const out = await s.purchases.confirm(late.orderId, { signature: s.pay(late, W(1)), wallet: W(1) });
    expect(out.status).toBe("refund_pending");
    expect(out.order).toMatchObject({ status: "refund_due", failure: "sold_out_after_payment" });
    expect(s.usdc.refunds.size).toBe(0);
    expect((await s.purchases.refundsDue()).map((o) => o.id)).toEqual([late.orderId]);
    expect((await s.sale.status()).sold).toBe(1);
    // A reconcile never touches it again, and the admin records the manual refund.
    await s.purchases.reconcile();
    expect(s.usdc.refunds.size).toBe(0);
    const done = await s.purchases.markRefunded(late.orderId, "r".repeat(88));
    expect(done.status).toBe("refunded");
    expect(await s.purchases.refundsDue()).toEqual([]);
  });

  it("a late payment with a slot still free opens the account", async () => {
    const s = launchShop({ cap: 2 });
    const q = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire" });
    s.clock.t += 16 * 60_000;
    await s.purchases.reconcile();
    expect((await s.purchases.get(q.orderId)).status).toBe("expired");
    expect((await s.purchases.confirm(q.orderId, { signature: s.pay(q, W(1)), wallet: W(1) })).status).toBe("fulfilled");
  });

  it("the reconciler picks up a submitted signature that finalized after the buyer left", async () => {
    const s = launchShop();
    const q = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire" });
    const sig = `pending`.padEnd(88, "p");
    expect((await s.purchases.confirm(q.orderId, { signature: sig, wallet: W(1) })).status).toBe("pending");
    s.usdc.addPayment({ signature: sig, wallet: W(1), reference: q.reference, amountBaseUnits: 39_000_000n, at: s.clock.t });
    const r = await s.purchases.reconcile();
    expect(r.fulfilled).toBe(1);
    expect((await s.purchases.get(q.orderId)).status).toBe("fulfilled");
  });

  it("paid tiers cannot be opened without a payment", async () => {
    const s = launchShop();
    expect(await err(s.svc.create({ tier: "squire", wallet: W(1) }))).toBe("402:payment_required");
  });
});

// ------------------------------------------------------------------------------------------------ the cap under a race

async function raceHolds(slots: SlotStore, cap: number, buyers: number) {
  const now = Date.now();
  const res = await Promise.all(Array.from({ length: buyers }, (_, i) => slots.hold("race", cap, `ord_${i}`, now, now + 60_000)));
  return { won: res.filter(Boolean).length, counts: await slots.counts("race", now) };
}

describe("Squire cap race", () => {
  it("in memory: 300 buyers, 100 slots, exactly 100 win", async () => {
    const r = await raceHolds(new InMemorySlotStore(), 100, 300);
    expect(r.won).toBe(100);
    expect(r.counts.held).toBe(100);
  });

  it("Postgres store: 120 concurrent buyers for 40 slots never oversell", async () => {
    const t = await createTestDb();
    try {
      const r = await raceHolds(new PgSlotStore(t.db), 40, 120);
      expect(r.won).toBe(40);
      expect(r.counts.held).toBe(40);
      const rows = (await t.db.query<{ n: number | string }>("SELECT COUNT(*) AS n FROM sale_slots WHERE sale = 'race'")).rows[0]!;
      expect(Number(rows.n)).toBe(40);
    } finally {
      await t.close();
    }
  }, 60_000);

  it.runIf(realPostgresRequested() || process.env.GARUDA_TEST_RACE_PG === "1")("real Postgres: 400 concurrent buyers for 100 slots, checkout end to end", async () => {
    const t = await createTestDb({ forceReal: true });
    try {
      const slots = new PgSlotStore(t.db);
      const r = await raceHolds(slots, 100, 400);
      expect(r.won).toBe(100);
      // Whole checkout path on the real database: 150 wallets quote at once.
      const s = launchShop({ cap: 100, slots: new PgSlotStore(t.db), store: new PgOrderStore(t.db) });
      const out = await Promise.all(Array.from({ length: 150 }, (_, i) => err(s.purchases.quoteChallenge({ wallet: W(i), tier: "squire" }))));
      expect(out.filter((x) => x === "ok")).toHaveLength(100);
      expect(out.filter((x) => x === "409:sold_out")).toHaveLength(50);
    } finally {
      await t.close();
    }
  }, 120_000);

  it("Postgres checkout: 150 wallets quote at once for 100 Squire", async () => {
    const t = await createTestDb();
    try {
      const s = launchShop({ cap: 100, slots: new PgSlotStore(t.db), store: new PgOrderStore(t.db) });
      const out = await Promise.all(Array.from({ length: 150 }, (_, i) => err(s.purchases.quoteChallenge({ wallet: W(i), tier: "squire" }))));
      expect(out.filter((x) => x === "ok")).toHaveLength(100);
      expect(out.filter((x) => x === "409:sold_out")).toHaveLength(50);
      expect(await s.sale.status()).toMatchObject({ state: "sold_out", left: 0 });
    } finally {
      await t.close();
    }
  }, 60_000);
});

// ------------------------------------------------------------------------------------------------ waitlist

describe("tier waitlist", () => {
  it("joins Knight, Paladin and Ascended; once per tier and email; Squire has no waitlist", async () => {
    const w = new TierWaitlist(new InMemoryWaitlistStore(), ["knight", "paladin", "ascended"]);
    expect(await w.join({ tier: "knight", email: "A@Example.com" })).toEqual({ status: "joined", tier: "knight" });
    expect(await w.join({ tier: "knight", email: "a@example.com" })).toEqual({ status: "already", tier: "knight" });
    expect(await w.join({ tier: "ascended", email: "a@example.com" })).toEqual({ status: "joined", tier: "ascended" });
    expect(await err(w.join({ tier: "squire", email: "a@example.com" }))).toBe("400:not_waitlisted");
    expect(await err(w.join({ tier: "knight", email: "not-an-email" }))).toBe("400:invalid_email");
    expect(await w.counts()).toEqual({ knight: 1, ascended: 1 });
  });

  it("Postgres store keeps one row per tier and email", async () => {
    const t = await createTestDb();
    try {
      const w = new TierWaitlist(new PgWaitlistStore(t.db), ["knight", "paladin", "ascended"]);
      await w.join({ tier: "paladin", email: "b@example.com", wallet: W(1) });
      expect((await w.join({ tier: "paladin", email: "B@example.com" })).status).toBe("already");
      expect(await w.counts()).toEqual({ paladin: 1 });
    } finally {
      await t.close();
    }
  });
});

// ------------------------------------------------------------------------------------------------ HTTP

describe("launch HTTP routes", () => {
  async function api(o: { checkoutOn?: boolean; past?: boolean } = {}) {
    const s = launchShop({ checkoutOn: o.checkoutOn ?? false, opensAt: o.past ? undefined : Date.now() + 365 * 24 * HOUR });
    const waitlist = new TierWaitlist(new InMemoryWaitlistStore(), s.sale.config.waitlistTiers);
    const app = buildApp({ service: s.svc, auth: undefined, rateLimits: false, adminToken: "t".repeat(32), launch: { sale: s.sale, waitlist } });
    return { s, app, waitlist };
  }

  it("GET /launch shows the prelaunch state with checkout off, and /health is not changed by it", async () => {
    const { app } = await api();
    const r = await app.inject({ method: "GET", url: "/launch" });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ squire: { state: "prelaunch", cap: 100, left: 100, checkout: false }, waitlist: ["knight", "paladin", "ascended"] });
    const h = (await app.inject({ method: "GET", url: "/health" })).json();
    expect(JSON.stringify(h)).not.toMatch(/squire|launch|waitlist/i);
  });

  it("after the open time with checkout still off it reads closed, never open", async () => {
    const { app } = await api({ past: true });
    expect((await app.inject({ method: "GET", url: "/launch" })).json().squire.state).toBe("closed");
  });

  it("POST /waitlist never echoes the email", async () => {
    const { app, waitlist } = await api();
    const r = await app.inject({ method: "POST", url: "/waitlist", payload: { tier: "knight", email: "c@example.com" } });
    expect(r.statusCode).toBe(201);
    expect(r.body).not.toContain("example.com");
    const again = await app.inject({ method: "POST", url: "/waitlist", payload: { tier: "knight", email: "c@example.com" } });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ status: "already", tier: "knight" });
    expect((await app.inject({ method: "POST", url: "/waitlist", payload: { tier: "squire", email: "c@example.com" } })).statusCode).toBe(400);
    expect(await waitlist.counts()).toEqual({ knight: 1 });
  });

  it("admin launch summary has counts only", async () => {
    const { app } = await api();
    await app.inject({ method: "POST", url: "/waitlist", payload: { tier: "paladin", email: "d@example.com" } });
    expect((await app.inject({ method: "GET", url: "/admin/launch" })).statusCode).toBe(401);
    const r = await app.inject({ method: "GET", url: "/admin/launch", headers: bearer("t".repeat(32)) });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ waitlist: { paladin: 1 }, refundsDue: 0 });
    expect(r.body).not.toContain("example.com");
  });

  it("signed in: the waitlist entry carries the wallet; quotes go through /purchases on the mainnet sale", async () => {
    const usdc = new FakeUsdc();
    const rig = makeRig({ requirePayment: true, payments: new PaymentRequiredProvider() });
    const { AuthService, InMemoryAuthStore } = await import("../src/index.js");
    const auth = new AuthService({ store: new InMemoryAuthStore(), domain: "garuda" });
    const config = { ...saleConfigFromEnv({}), opensAt: rig.clock.t - 1 };
    const sale = new SquireSale(config, new InMemorySlotStore(), true, () => rig.clock.t);
    const purchases = new PurchaseService({ service: rig.svc, usdc, now: () => rig.clock.t, mainnet: { sale } });
    const store = new InMemoryWaitlistStore();
    const waitlist = new TierWaitlist(store, config.waitlistTiers);
    const app = buildApp({ service: rig.svc, purchases, auth, rateLimits: false, launch: { sale, waitlist, blockhash: async () => ({ blockhash: "bh", lastValidBlockHeight: 1 }) } });
    const w = newWallet();
    const tok = await signIn(app, w);
    await app.inject({ method: "POST", url: "/waitlist", headers: bearer(tok), payload: { tier: "ascended", email: "e@example.com" } });
    expect(store.rows[0]!.wallet).toBe(w.address);
    const q = await app.inject({ method: "POST", url: "/purchases/challenge", headers: bearer(tok), payload: { tier: "squire" } });
    expect(q.statusCode).toBe(201);
    expect(q.json()).toMatchObject({ cluster: "mainnet-beta", amountUsd: 39 });
    const k = await app.inject({ method: "POST", url: "/purchases/challenge", headers: bearer(tok), payload: { tier: "knight" } });
    expect(k.statusCode).toBe(409);
    expect((await app.inject({ method: "GET", url: "/purchases/blockhash", headers: bearer(tok) })).json()).toEqual({ blockhash: "bh", lastValidBlockHeight: 1 });
    // Display-only override: the public counter reads 93 while one slot is held.
    expect((await app.inject({ method: "GET", url: "/launch" })).json().squire).toMatchObject({ state: "open", left: 93 });
  });

  it("SQUIRE_DISPLAY_LEFT changes only the reported left, never the cap or the slot limits", async () => {
    expect(saleConfigFromEnv({}).displayLeft).toBe(93);
    expect(saleConfigFromEnv({ SQUIRE_DISPLAY_LEFT: "auto" }).displayLeft).toBeNull();
    expect(saleConfigFromEnv({ SQUIRE_DISPLAY_LEFT: "90" }).displayLeft).toBe(90);
    expect(() => saleConfigFromEnv({ SQUIRE_DISPLAY_LEFT: "lots" })).toThrow();
    const base = saleConfigFromEnv({ SQUIRE_SALE_OPEN: "true" });
    const slots = new InMemorySlotStore();
    const shown = new SquireSale({ ...base, displayLeft: 93 }, slots, true);
    const real = new SquireSale({ ...base, displayLeft: null }, slots, true);
    expect(await shown.status()).toMatchObject({ state: "open", cap: 100, left: 93 });
    expect(await real.status()).toMatchObject({ state: "open", cap: 100, left: 100 });
    expect(shown.slotLimit("anyone")).toBe(real.slotLimit("anyone"));
    for (let i = 0; i < 100; i++) expect(await shown.hold(`o${i}`, Date.now() + HOUR, "anyone")).toBe(true);
    expect(await shown.hold("o100", Date.now() + HOUR, "anyone")).toBe(false);
    expect(await shown.status()).toMatchObject({ state: "sold_out", left: 0 });
  });

  it("GET /launch sets testSlot only for the signed-in allowlisted wallet, and never lists wallets", async () => {
    const { AuthService, InMemoryAuthStore } = await import("../src/index.js");
    const tester = newWallet();
    const stranger = newWallet();
    const s = launchShop({ cap: 2, displayCap: 1, testWallets: [tester.address], checkoutOn: true });
    const sold = await s.purchases.quoteChallenge({ wallet: W(1), tier: "squire" });
    expect((await s.purchases.confirm(sold.orderId, { signature: s.pay(sold, W(1)), wallet: W(1) })).status).toBe("fulfilled");
    expect(await s.sale.status()).toMatchObject({ state: "sold_out", cap: 1, left: 0, sold: 1 });
    const auth = new AuthService({ store: new InMemoryAuthStore(), domain: "garuda" });
    const waitlist = new TierWaitlist(new InMemoryWaitlistStore(), s.sale.config.waitlistTiers);
    const app = buildApp({
      service: s.svc,
      purchases: s.purchases,
      auth,
      rateLimits: false,
      launch: { sale: s.sale, waitlist, blockhash: async () => ({ blockhash: "bh", lastValidBlockHeight: 1 }) },
    });

    const pub = await app.inject({ method: "GET", url: "/launch" });
    expect(pub.statusCode).toBe(200);
    expect(pub.json().squire).toMatchObject({ state: "sold_out", cap: 1, left: 0, sold: 1, checkout: true });
    expect(pub.json().squire.testSlot).toBeUndefined();
    expect(pub.body).not.toContain(tester.address);
    expect(String(pub.headers.vary)).toMatch(/Authorization/i);

    const probed = await app.inject({ method: "GET", url: `/launch?wallet=${encodeURIComponent(tester.address)}` });
    expect(probed.json().squire.testSlot).toBeUndefined();
    expect(probed.body).not.toContain(tester.address);

    const forged = await app.inject({ method: "GET", url: "/launch", headers: bearer(tester.address) });
    expect(forged.statusCode).toBe(200);
    expect(forged.json().squire.testSlot).toBeUndefined();

    const strangerTok = await signIn(app, stranger);
    const strangerRes = await app.inject({ method: "GET", url: "/launch", headers: bearer(strangerTok) });
    expect(strangerRes.json().squire.testSlot).toBeUndefined();
    expect(strangerRes.body).not.toContain(tester.address);

    const tok = await signIn(app, tester);
    const mine = await app.inject({ method: "GET", url: "/launch", headers: bearer(tok) });
    expect(mine.json().squire).toMatchObject({ state: "sold_out", cap: 1, left: 0, sold: 1, testSlot: true });
    expect(mine.body).not.toContain(tester.address);
    expect(mine.body).not.toContain(stranger.address);
    expect(String(mine.headers["cache-control"])).toMatch(/private/);

    const extra = await app.inject({ method: "POST", url: "/purchases/challenge", headers: bearer(tok), payload: { tier: "squire" } });
    expect(extra.statusCode).toBe(201);
    expect((await app.inject({ method: "GET", url: "/launch", headers: bearer(tok) })).json().squire.testSlot).toBe(true);
    expect((await app.inject({ method: "GET", url: "/launch" })).json().squire.testSlot).toBeUndefined();
    const quoted = extra.json() as { orderId: string; reference: string; amountBaseUnits: string };
    expect((await s.purchases.confirm(quoted.orderId, { signature: s.pay(quoted, tester.address), wallet: tester.address })).status).toBe("fulfilled");
    const after = await app.inject({ method: "GET", url: "/launch", headers: bearer(tok) });
    expect(after.json().squire).toMatchObject({ state: "sold_out", cap: 1, left: 0, sold: 1 });
    expect(after.json().squire.testSlot).toBeUndefined();
    expect(after.body).not.toContain(tester.address);
  });
});
