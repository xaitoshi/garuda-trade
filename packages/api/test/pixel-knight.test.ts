import { describe, expect, it } from "vitest";
import { CHALLENGE_FEES_USD, FakeUsdc } from "@garuda/chain";
import { DEFAULT_PAYOUT_POLICY, drawdownFloor, isScalingTier, targetEquity } from "@garuda/risk-engine";
import {
  ClaimCodeService,
  InMemoryClaimStore,
  InMemoryOrderStore,
  InMemorySlotStore,
  PIXEL_KNIGHT_CAP,
  PIXEL_KNIGHT_SALE,
  PaymentRequiredProvider,
  PurchaseService,
  ServiceError,
  SquireSale,
  pixelKnightSaleConfig,
  type SaleConfig,
} from "../src/index.js";
import { DAY, makeRig, passEvaluation } from "./helpers.js";
import { WALLET_A, earn, makePayoutRig } from "./payout-helpers.js";

const W = (i: number) => `Wallet${String(i).padStart(4, "0")}`.padEnd(44, "1");
const err = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    if (e instanceof ServiceError) return `${e.status}:${e.code}`;
    throw e;
  }
};

function shop(o: { squireCap?: number; pixelCap?: number } = {}) {
  const usdc = new FakeUsdc();
  const rig = makeRig({ requirePayment: true, payments: new PaymentRequiredProvider() });
  const now = () => rig.clock.t;
  const squireCap = o.squireCap ?? 100;
  const pixelCap = o.pixelCap ?? PIXEL_KNIGHT_CAP;
  const squireConfig: SaleConfig = {
    sale: "squire-launch",
    tier: "squire",
    cap: squireCap,
    displayCap: squireCap,
    opensAt: rig.clock.t - 1,
    override: "auto",
    testWallets: new Set(),
    waitlistTiers: ["knight", "paladin", "ascended"],
  };
  const pixelConfig: SaleConfig = { ...pixelKnightSaleConfig(squireConfig), cap: pixelCap, displayCap: pixelCap };
  const slots = new InMemorySlotStore();
  const sale = new SquireSale(squireConfig, slots, true, now);
  const pixelKnight = new SquireSale(pixelConfig, slots, true, now);
  const codes = new ClaimCodeService(new InMemoryClaimStore(), rig.svc, now);
  const purchases = new PurchaseService({
    service: rig.svc,
    usdc,
    store: new InMemoryOrderStore(),
    now,
    mainnet: { sale, pixelKnight },
    claimCodes: codes,
  });
  return { ...rig, usdc, slots, sale, pixelKnight, purchases, codes, pixelConfig };
}

describe("Pixel Knight sale", () => {
  it("has its own 100-account sale id", () => {
    const cfg = pixelKnightSaleConfig({ opensAt: 1, override: "open", testWallets: new Set(["A"]) });
    expect(cfg).toMatchObject({ sale: PIXEL_KNIGHT_SALE, tier: "pixel_knight", cap: 100, displayCap: 100 });
    expect(PIXEL_KNIGHT_CAP).toBe(100);
    expect(cfg.sale).not.toBe("squire-launch");
  });

  it("a full Pixel Knight cap does not move the Squire counter", async () => {
    const s = shop();
    for (let i = 1; i <= 100; i++) expect(await s.pixelKnight.hold(`pk${i}`, s.clock.t + 60_000, W(i))).toBe(true);
    expect(await s.pixelKnight.hold("overflow", s.clock.t + 60_000, W(1))).toBe(false);
    expect(await s.pixelKnight.status()).toMatchObject({ left: 0, cap: 100, state: "sold_out" });
    expect(await s.sale.status()).toMatchObject({ left: 100, sold: 0, state: "open" });
    expect(await s.sale.hold("sq1", s.clock.t + 60_000, W(1))).toBe(true);
    expect((await s.pixelKnight.status()).left).toBe(0);
    expect((await s.sale.status()).left).toBe(99);
  });

  it("mainnet checkout allows Pixel Knight and keeps Knight, Paladin and Ascended on the waitlist", async () => {
    const s = shop({ pixelCap: 1, squireCap: 2 });
    const q = await s.purchases.quoteChallenge({ wallet: W(1), tier: "pixel_knight" });
    expect(q).toMatchObject({ tier: "pixel_knight", amountUsd: 10, cluster: "mainnet-beta", quantity: 1 });
    expect(q.amountBaseUnits).toBe("10000000");
    expect(await s.pixelKnight.status()).toMatchObject({ left: 0, sold: 0 });
    expect(await s.sale.status()).toMatchObject({ left: 2, sold: 0 });
    expect(await err(s.purchases.quoteChallenge({ wallet: W(2), tier: "pixel_knight" }))).toBe("409:sold_out");
    const squire = await s.purchases.quoteChallenge({ wallet: W(2), tier: "squire" });
    expect(squire.amountUsd).toBe(CHALLENGE_FEES_USD.squire);
    expect(await s.sale.status()).toMatchObject({ left: 1, sold: 0 });
    expect((await s.pixelKnight.status()).left).toBe(0);
    for (const t of ["knight", "paladin", "ascended"] as const) expect(await err(s.purchases.quoteChallenge({ wallet: W(3), tier: t }))).toBe("409:waitlist_only");
  });

  it("a wallet can buy 10 Pixel Knights and not an 11th", async () => {
    const s = shop();
    const q = await s.purchases.quoteChallenge({ wallet: W(1), tier: "pixel_knight", quantity: 10 });
    expect(q).toMatchObject({ quantity: 10, amountUsd: 100 });
    expect(await err(s.purchases.quoteChallenge({ wallet: W(1), tier: "pixel_knight", quantity: 1 }))).toBe("409:wallet_limit");
    expect(await s.sale.status()).toMatchObject({ left: 100, sold: 0 });
  });
});

describe("Pixel Knight codes and funded account", () => {
  it("prices usd_off and pct_off from the $10 fee and refuses a free Squire code", async () => {
    const s = shop();
    const usd = (await s.codes.generate({ actor: "ops", kind: "usd_off", value: 4 }))[0]!.code;
    const off = await s.purchases.quoteChallenge({ wallet: W(1), tier: "pixel_knight", code: usd });
    expect(off).toMatchObject({ listUsd: 10, discountUsd: 4, amountUsd: 6, discountCode: usd });
    const pct = (await s.codes.generate({ actor: "ops", kind: "pct_off", value: 20 }))[0]!.code;
    const cut = await s.purchases.quoteChallenge({ wallet: W(2), tier: "pixel_knight", code: pct });
    expect(cut).toMatchObject({ listUsd: 10, discountUsd: 2, amountUsd: 8 });
    const free = (await s.codes.generate({ actor: "ops", kind: "free_squire" }))[0]!.code;
    await expect(s.codes.check(free, W(3), "pixel_knight")).rejects.toMatchObject({ code: "code_squire_only" });
    const squire = await s.codes.check(free, W(3), "squire");
    expect(squire).toMatchObject({ kind: "free_squire", tier: "squire", priceUsd: 0 });
  });

  it("a pass opens a funded $1,000 account that does not scale", async () => {
    expect(isScalingTier("pixel_knight")).toBe(false);
    const rig = makeRig();
    const ev = await rig.svc.create({ tier: "pixel_knight", wallet: WALLET_A, knight: "Pip" });
    expect(ev.account.startingBalance).toBe(1_000);
    expect(ev.risk.targetEquity).toBe(targetEquity(1_000));
    expect(ev.risk.drawdownFloor).toBe(drawdownFloor(1_000));
    expect(ev.scaling).toBeNull();
    const passed = await passEvaluation(rig, ev.id);
    expect(passed.status).toBe("passed");
    await rig.svc.claimFunded(ev.id, { actorWallet: WALLET_A });
    await rig.svc.setReviewSettings({ minReviewHours: 0 });
    const claimed = await rig.svc.reviewClaim(ev.id, { decision: "approve", actor: "ops" });
    const fundedId = claimed.pathToFunded?.claim?.fundedId;
    expect(fundedId).toBeTruthy();
    const funded = await rig.svc.getState(fundedId!, { refresh: false });
    expect(funded).toMatchObject({ tier: "pixel_knight", stage: "funded", status: "active" });
    expect(funded.account.startingBalance).toBe(1_000);
    expect(funded.risk.drawdownFloor).toBe(940);
    expect(funded.scaling).toBeNull();

    const pay = makePayoutRig();
    const live = await pay.svc.create({ tier: "pixel_knight", stage: "funded", wallet: WALLET_A, knight: "Pip" });
    expect(live.scaling).toBeNull();
    for (let i = 0; i < 8; i++) await earn(pay, live.id, { size: 8, move: 0.05 });
    pay.clock.t += 3_600_000;
    const before = await pay.svc.getState(live.id, { refresh: false });
    expect(before.account.balance).toBeGreaterThan(1_050);
    await pay.payouts.request(live.id, { actorWallet: WALLET_A });
    await pay.payouts.idle();
    const after = await pay.svc.getState(live.id, { refresh: false });
    expect(after.tier).toBe("pixel_knight");
    expect(after.account.startingBalance).toBe(1_000);
    expect(after.scaling).toBeNull();
  });

  it("passes eval and is payout-eligible with 100% of profit on a single day; Squire still enforces the best-day rule", async () => {
    const r = makeRig();
    const pk = await r.svc.create({ tier: "pixel_knight", wallet: WALLET_A, knight: "Pip" });
    const size = Math.round((1_000 * 2400) / 25_000);
    const trip = async (id: string, move: number, sz: number) => {
      const b = await r.svc.placeOrder(id, { symbol: "SOL", side: "buy", size: sz, type: "market" });
      if (!b.accepted) throw new Error(`buy rejected: ${b.reason}`);
      r.market.setMove("SOL", move);
      const s = await r.svc.placeOrder(id, { symbol: "SOL", side: "sell", size: sz, type: "market", reduceOnly: true });
      r.market.setMove("SOL", 0);
      if (!s.accepted) throw new Error(`sell rejected: ${s.reason}`);
      return s.state;
    };
    let st = await trip(pk.id, 0.02, size);
    r.clock.t += DAY;
    st = await trip(pk.id, 0, size);
    r.clock.t += DAY;
    st = await trip(pk.id, 0, size);
    expect(st.pathToFunded).toMatchObject({ targetMet: true, flat: true, daysMet: true });
    expect(st.pathToFunded!.bestDay.share).toBeGreaterThan(0.99);
    expect(st.pathToFunded!.bestDay.maxShare).toBe(1);
    expect(st.pathToFunded!.bestDay.ok).toBe(true);
    expect(st.status).toBe("passed");

    const sq = await r.svc.create({ tier: "squire", wallet: WALLET_A, knight: "Sq" });
    const sqSize = Math.round((5_000 * 2400) / 25_000);
    let sqSt = await trip(sq.id, 0.02, sqSize);
    r.clock.t += DAY;
    sqSt = await trip(sq.id, 0, sqSize);
    r.clock.t += DAY;
    sqSt = await trip(sq.id, 0, sqSize);
    expect(sqSt.pathToFunded).toMatchObject({ targetMet: true, flat: true, daysMet: true });
    expect(sqSt.pathToFunded!.bestDay.ok).toBe(false);
    expect(sqSt.status).toBe("active");

    const pay = makePayoutRig({ deps: { payoutPolicy: DEFAULT_PAYOUT_POLICY } });
    const fundedPk = await pay.svc.create({ tier: "pixel_knight", stage: "funded", wallet: WALLET_A, knight: "Pip" });
    for (let i = 0; i < 8; i++) await earn(pay, fundedPk.id, { size: 8, move: 0.05 });
    const pkQuote = await pay.svc.payoutQuote(fundedPk.id);
    expect(pkQuote.eligible).toBe(true);
    expect(pkQuote.reason).toBeUndefined();

    const fundedSq = await pay.svc.create({ tier: "squire", stage: "funded", wallet: WALLET_A, knight: "Sq" });
    for (let i = 0; i < 8; i++) await earn(pay, fundedSq.id, { size: 40, move: 0.05 });
    const sqQuote = await pay.svc.payoutQuote(fundedSq.id);
    expect(sqQuote).toMatchObject({ eligible: false, reason: "best_day_rule" });
  });
});
