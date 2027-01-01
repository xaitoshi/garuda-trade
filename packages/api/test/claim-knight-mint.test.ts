import { describe, expect, it } from "vitest";
import { FakeKnights } from "@garuda/chain";
import { createTestDb } from "@garuda/db";
import { buildApp } from "../src/app.js";
import { CLAIM_MINT_TTL_MS, ClaimCodeService, InMemoryClaimStore, PgClaimStore, challengeIdForClaim } from "../src/claim-codes.js";
import { PaymentRequiredProvider } from "../src/purchases.js";
import { makeRig } from "./helpers.js";

const WALLET = "So11111111111111111111111111111111111111112";
const OTHER = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

/** Mainnet-like: knights configured with deferKnightMint, so create() never mints by itself. */
function setup(o: { knights?: boolean } = {}) {
  const knights = new FakeKnights();
  const withKnights = o.knights ?? true;
  const rig = makeRig({ requirePayment: true, payments: new PaymentRequiredProvider(), ...(withKnights ? { knights, deferKnightMint: true } : {}) });
  const store = new InMemoryClaimStore();
  const codes = new ClaimCodeService(store, rig.svc, () => rig.clock.t, withKnights ? { knights, cluster: "mainnet-beta" } : {});
  const app = buildApp({ service: rig.svc, claimCodes: codes, rateLimits: false, now: () => rig.clock.t });
  const prepare = (code: string, wallet = WALLET, extra: Record<string, unknown> = {}) => app.inject({ method: "POST", url: "/claim/prepare", payload: { code, wallet, ...extra } });
  const confirm = (code: string, wallet = WALLET) => app.inject({ method: "POST", url: "/claim/confirm", payload: { code, wallet } });
  const redeem = (code: string, wallet = WALLET) => app.inject({ method: "POST", url: "/claim/redeem", payload: { code, wallet } });
  return { rig, knights, store, codes, app, prepare, confirm, redeem };
}

describe("free Squire claim mints the knight in a user-signed transaction", () => {
  it("prepare builds the user-paid mint and holds a use; confirm opens the Squire with the knight once it lands", async () => {
    const { knights, codes, prepare, confirm } = setup();
    const [code] = await codes.generate({ actor: "ops" });
    const p = await prepare(code!.code, WALLET, { knight: "Pip", tier: "squire" });
    expect(p.statusCode).toBe(200);
    const id = challengeIdForClaim(code!.code, WALLET);
    expect(p.json()).toMatchObject({ status: "sign", challengeId: id, asset: knights.assetAddress(id), cluster: "mainnet-beta" });
    expect(typeof p.json().transaction).toBe("string");
    // the user pays: fee payer and rent payer are the claiming wallet, and the server never minted
    const built = knights.userMints.get(p.json().asset)!;
    expect(built).toMatchObject({ owner: WALLET, payer: WALLET, name: "Knight Pip", frozen: true });
    expect(built.attrs).toMatchObject({ tier: "squire", level: 1, status: "active", challengeId: id });
    expect(knights.mintCalls).toBe(0);
    // nothing opened and the code is not used yet
    expect((await codes.list())[0]).toMatchObject({ uses: 0, status: "unused" });

    const early = await confirm(code!.code);
    expect(early.statusCode).toBe(409);
    expect(early.json()).toMatchObject({ error: "mint_not_found" });

    knights.landUserMint(p.json().asset);
    const c = await confirm(code!.code);
    expect(c.statusCode).toBe(201);
    expect(c.json()).toMatchObject({ replayed: false, asset: p.json().asset });
    expect(c.json().state).toMatchObject({ id, tier: "squire", stage: "evaluation", knight: "Pip", knightId: p.json().asset });
    expect(c.json().state.account.startingBalance).toBe(5_000);
    expect(knights.mintCalls).toBe(0); // Garuda paid for nothing
    expect((await codes.list())[0]).toMatchObject({ uses: 1, status: "claimed" });
  });

  it("confirm is idempotent and a re-prepare never makes a second knight", async () => {
    const { knights, codes, prepare, confirm } = setup();
    const [code] = await codes.generate({ actor: "ops" });
    const a = (await prepare(code!.code)).json();
    const b = (await prepare(code!.code)).json();
    expect(b.status).toBe("sign");
    expect(b.asset).toBe(a.asset); // same claim id, same asset address
    knights.landUserMint(a.asset);
    // landed but confirm never ran: prepare says go confirm
    expect((await prepare(code!.code)).json()).toMatchObject({ status: "minted", asset: a.asset });
    const first = await confirm(code!.code);
    const again = await confirm(code!.code);
    expect(first.statusCode).toBe(201);
    expect(again.statusCode).toBe(201);
    expect(again.json()).toMatchObject({ replayed: true });
    expect(again.json().state.id).toBe(first.json().state.id);
    expect((await codes.list())[0]!.uses).toBe(1);
    // after the claim, the same wallet cannot prepare that code again
    const re = await prepare(code!.code);
    expect(re.statusCode).toBe(409);
    expect(re.json()).toMatchObject({ error: "code_already_redeemed" });
  });

  it("a one-use code held by wallet A is used up for wallet B until the hold lapses", async () => {
    const { rig, codes, prepare } = setup();
    const [code] = await codes.generate({ actor: "ops" });
    expect((await prepare(code!.code, WALLET)).statusCode).toBe(200);
    const b = await prepare(code!.code, OTHER);
    expect(b.statusCode).toBe(409);
    expect(b.json()).toMatchObject({ error: "code_exhausted" });
    const chk = await codes.check(code!.code, WALLET, "squire");
    expect(chk).toMatchObject({ valid: true }); // the holder can still check its own code
    rig.clock.t += CLAIM_MINT_TTL_MS + 1;
    expect((await prepare(code!.code, OTHER)).statusCode).toBe(200);
  });

  it("a knight that lands after the hold lapsed still opens the account (the user already paid the fee)", async () => {
    const { rig, knights, codes, prepare, confirm } = setup();
    const [code] = await codes.generate({ actor: "ops" });
    const p = (await prepare(code!.code)).json();
    rig.clock.t += CLAIM_MINT_TTL_MS + 60_000;
    await codes.revoke(code!.code);
    knights.landUserMint(p.asset);
    const c = await confirm(code!.code);
    expect(c.statusCode).toBe(201);
    expect(c.json().state.knightId).toBe(p.asset);
  });

  it("the old signature-free redeem is refused when knights are on, so no account opens without its knight", async () => {
    const { rig, codes, redeem } = setup();
    const [code] = await codes.generate({ actor: "ops" });
    const r = await redeem(code!.code);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ error: "mint_required" });
    expect((await rig.svc.store.summaries()).length).toBe(0);
    expect((await codes.list())[0]!.uses).toBe(0);
  });

  it("revoked, expired, unknown and discount codes fail at prepare before anything is built", async () => {
    const { rig, knights, codes, prepare } = setup();
    const [rev] = await codes.generate({ actor: "ops" });
    await codes.revoke(rev!.code);
    expect((await prepare(rev!.code)).json()).toMatchObject({ error: "code_revoked" });
    const [exp] = await codes.generate({ actor: "ops", expiresAt: rig.clock.t + 1_000 });
    rig.clock.t += 2_000;
    expect((await prepare(exp!.code)).json()).toMatchObject({ error: "code_expired" });
    expect((await prepare("SQNOPE1234")).statusCode).toBe(404);
    const [dc] = await codes.generate({ actor: "ops", kind: "usd_off", value: 5 });
    expect((await prepare(dc!.code)).json()).toMatchObject({ error: "code_not_free" });
    expect((await prepare(rev!.code, WALLET, { tier: "knight" })).json()).toMatchObject({ error: "code_squire_only" });
    expect(knights.userMintCalls).toBe(0);
  });

  it("confirm refuses a knight that is not genuine or not owned by the wallet", async () => {
    const { knights, codes, prepare, confirm } = setup();
    const [code] = await codes.generate({ actor: "ops" });
    const p = (await prepare(code!.code)).json();
    knights.landUserMint(p.asset);
    knights.assets.get(p.asset)!.owner = OTHER;
    const c = await confirm(code!.code);
    expect(c.statusCode).toBe(409);
    expect(c.json()).toMatchObject({ error: "mint_mismatch" });
  });

  it("without knights (dev, stub) prepare opens the account directly, as before", async () => {
    const { codes, prepare, redeem } = setup({ knights: false });
    const [a, b] = await codes.generate({ actor: "ops", count: 2 });
    const p = await prepare(a!.code, WALLET, { knight: "Pip" });
    expect(p.statusCode).toBe(201);
    expect(p.json()).toMatchObject({ status: "opened", state: { tier: "squire", knight: "Pip" } });
    // one free claim per wallet (GAR-52): the second code is claimed by a different wallet
    expect((await redeem(b!.code, OTHER)).statusCode).toBe(201);
  });
});

describe("free Squire claim with knight: Postgres store", () => {
  it("the hold and the use round-trip through claim_redemptions (unique code+wallet kept)", async () => {
    const t = await createTestDb();
    const knights = new FakeKnights();
    const rig = makeRig({ requirePayment: true, payments: new PaymentRequiredProvider(), knights, deferKnightMint: true });
    const store = new PgClaimStore(t.db);
    const codes = new ClaimCodeService(store, rig.svc, () => rig.clock.t, { knights, cluster: "devnet" });
    const [code] = await codes.generate({ actor: "ops" });
    const p = await codes.prepareMint(code!.code, WALLET, "Pip");
    expect(p.status).toBe("sign");
    await codes.prepareMint(code!.code, WALLET, "Pip"); // refresh the same hold row
    let row = (await store.get(code!.code))!;
    expect(row.redemptions).toHaveLength(1);
    expect(row.redemptions[0]).toMatchObject({ status: "reserved", wallet: WALLET });
    knights.landUserMint((p as { asset: string }).asset);
    const c = await codes.confirmMint(code!.code, WALLET);
    expect(c.state.knightId).toBe((p as { asset: string }).asset);
    row = (await store.get(code!.code))!;
    expect(row).toMatchObject({ uses: 1 });
    expect(row.redemptions[0]).toMatchObject({ status: "used", challengeId: c.state.id });
    expect(row.redemptions[0]!.expiresAt).toBeUndefined();
  });
});

