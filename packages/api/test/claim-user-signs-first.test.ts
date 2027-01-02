import { describe, expect, it, vi } from "vitest";
import { FakeKnights, fakeSignUserMint } from "@garuda/chain";
import { buildApp } from "../src/app.js";
import { CLAIM_MINT_TTL_MS, ClaimCodeService, InMemoryClaimStore, challengeIdForClaim } from "../src/claim-codes.js";
import { PaymentRequiredProvider } from "../src/purchases.js";
import { AuthService } from "../src/auth.js";
import { makeRig } from "./helpers.js";
import { bearer, newWallet, signIn } from "./http-helpers.js";

const WALLET = "So11111111111111111111111111111111111111112";
const OTHER = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

/** Mainnet-like: knights on, deferKnightMint, user signs first (docs/prd/claim-user-signs-first.md). */
function setup() {
  const knights = new FakeKnights();
  const rig = makeRig({ requirePayment: true, payments: new PaymentRequiredProvider(), knights, deferKnightMint: true });
  const store = new InMemoryClaimStore();
  const codes = new ClaimCodeService(store, rig.svc, () => rig.clock.t, { knights, cluster: "mainnet-beta" });
  const app = buildApp({ service: rig.svc, claimCodes: codes, rateLimits: false, now: () => rig.clock.t });
  const prepare = (code: string, wallet = WALLET, knight = "Pip") => app.inject({ method: "POST", url: "/claim/prepare", payload: { code, wallet, knight, tier: "squire" } });
  const submit = (code: string, transaction: string, ticket: string, wallet = WALLET) => app.inject({ method: "POST", url: "/claim/submit", payload: { code, wallet, transaction, ticket } });
  const redeem = (code: string, wallet = WALLET) => app.inject({ method: "POST", url: "/claim/redeem", payload: { code, wallet } });
  return { rig, knights, store, codes, app, prepare, submit, redeem };
}

describe("free claim: the wallet signs first, the server co-signs and sends", () => {
  it("prepare returns an unsigned tx and a ticket; submit of the wallet-signed tx lands the knight once and opens the Squire", async () => {
    const { knights, codes, prepare, submit } = setup();
    const [code] = await codes.generate({ actor: "ops" });
    const p = (await prepare(code!.code)).json();
    expect(p).toMatchObject({ status: "sign", cluster: "mainnet-beta" });
    expect(typeof p.ticket).toBe("string");
    expect(knights.submitSends).toBe(0);
    const s = await submit(code!.code, fakeSignUserMint(p.transaction, WALLET), p.ticket);
    expect(s.statusCode).toBe(201);
    const id = challengeIdForClaim(code!.code, WALLET);
    expect(s.json()).toMatchObject({ replayed: false, asset: p.asset, signature: expect.any(String) });
    expect(s.json().state).toMatchObject({ id, tier: "squire", knight: "Pip", knightId: p.asset });
    expect(knights.submitSends).toBe(1);
    expect(knights.mintCalls).toBe(0); // Garuda paid for nothing
    expect((await codes.list())[0]).toMatchObject({ uses: 1, status: "claimed" });
  });

  it("is idempotent: a second submit, or two at once, sends once and opens one account", async () => {
    const { knights, codes, prepare, submit } = setup();
    const [code] = await codes.generate({ actor: "ops" });
    const p = (await prepare(code!.code)).json();
    const signed = fakeSignUserMint(p.transaction, WALLET);
    const [a, b] = await Promise.all([submit(code!.code, signed, p.ticket), submit(code!.code, signed, p.ticket)]);
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    expect([a.json().replayed, b.json().replayed].sort()).toEqual([false, true]);
    expect(a.json().state.id).toBe(b.json().state.id);
    const c = await submit(code!.code, signed, p.ticket);
    expect(c.json()).toMatchObject({ replayed: true });
    expect(knights.submitSends).toBe(1);
    expect((await codes.list())[0]!.uses).toBe(1);
  });

  it("logs an accepted Lighthouse guard with the truncated program id", async () => {
    const { codes, prepare, submit } = setup();
    const [code] = await codes.generate({ actor: "ops" });
    const p = (await prepare(code!.code)).json();
    const edited = JSON.parse(Buffer.from(p.transaction, "base64").toString()) as { message: string; signatures: Record<string, string> };
    const body = JSON.parse(edited.message) as { blockhash: string; lighthouse?: string[]; budget?: string[] };
    body.lighthouse = ["before", "before", "after"];
    body.budget = ["limit", "price"];
    body.blockhash = "refreshed";
    const tx = fakeSignUserMint(Buffer.from(JSON.stringify({ message: JSON.stringify(body), signatures: {} })).toString("base64"), WALLET);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const s = await submit(code!.code, tx, p.ticket);
    const logged = info.mock.calls.map((c) => String(c[0])).join("\n");
    info.mockRestore();
    expect(s.statusCode).toBe(201);
    expect(logged).toMatch(/\[claim-submit\] accepted payer=/);
    expect(logged).toContain("lighthouse=3 L2TE..3S95");
    expect(logged).toContain("budget=2");
    expect(logged).not.toContain(WALLET);
    expect(logged).not.toContain("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95");
  });

  it("refuses a changed message, another wallet's transaction and bad signatures; nothing opens and the hold stays", async () => {
    const { knights, codes, prepare, submit } = setup();
    const [code] = await codes.generate({ actor: "ops", maxUses: 2 });
    const p = (await prepare(code!.code)).json();
    const q = (await prepare(code!.code, OTHER, "Pip Two")).json();
    // the message changed after signing (decoded, edited, re-encoded)
    const t = JSON.parse(Buffer.from(fakeSignUserMint(p.transaction, WALLET), "base64").toString());
    t.message = t.message.replace(WALLET, OTHER);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const tampered = await submit(code!.code, Buffer.from(JSON.stringify(t)).toString("base64"), p.ticket);
    const logged = errors.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toMatch(/\[claim-submit\] message_mismatch payer=/);
    expect(logged).not.toContain(WALLET);
    expect(logged).not.toContain(p.transaction);
    errors.mockRestore();
    expect(tampered.statusCode).toBe(400);
    expect(tampered.json()).toMatchObject({ error: "message_mismatch" });
    expect(tampered.json().detail).toBeUndefined();
    // OTHER (signed in, with its own hold) submits WALLET's signed transaction
    const stolen = await submit(code!.code, fakeSignUserMint(p.transaction, WALLET), p.ticket, OTHER);
    expect(stolen.statusCode).toBe(400);
    expect(stolen.json()).toMatchObject({ error: "message_mismatch" });
    // OTHER's own ticket with WALLET's transaction
    expect((await submit(code!.code, fakeSignUserMint(p.transaction, WALLET), q.ticket, OTHER)).json()).toMatchObject({ error: "message_mismatch" });
    // not signed, or signed by someone else
    const unsigned = await submit(code!.code, p.transaction, p.ticket);
    expect(unsigned.statusCode).toBe(400);
    expect(unsigned.json()).toMatchObject({ error: "bad_signature" });
    expect((await submit(code!.code, fakeSignUserMint(p.transaction, OTHER), p.ticket)).json()).toMatchObject({ error: "bad_signature" });
    expect(knights.submitSends).toBe(0);
    expect((await codes.list())[0]).toMatchObject({ uses: 0 });
    expect(await codes.freeSquireUsage()).toMatchObject({ used: 0, held: 2 });
    // the real one still works
    expect((await submit(code!.code, fakeSignUserMint(p.transaction, WALLET), p.ticket)).statusCode).toBe(201);
  });

  it("stale blockhash: submit says blockhash_expired, prepare again reuses the hold and the asset, then submit lands", async () => {
    const { knights, codes, prepare, submit } = setup();
    const [code] = await codes.generate({ actor: "ops" });
    const p = (await prepare(code!.code)).json();
    knights.staleBlockhashes.add(p.blockhash);
    const s = await submit(code!.code, fakeSignUserMint(p.transaction, WALLET), p.ticket);
    expect(s.statusCode).toBe(409);
    expect(s.json()).toMatchObject({ error: "blockhash_expired" });
    expect(s.json().message).toMatch(/Approve once more/);
    const p2 = (await prepare(code!.code)).json();
    expect(p2).toMatchObject({ status: "sign", asset: p.asset });
    expect(p2.blockhash).not.toBe(p.blockhash);
    expect(p2.ticket).toBe(p.ticket); // a new blockhash is the same mint
    expect(await codes.freeSquireUsage()).toMatchObject({ held: 1 }); // still one hold, not two
    const ok = await submit(code!.code, fakeSignUserMint(p2.transaction, WALLET), p.ticket);
    expect(ok.statusCode).toBe(201);
    expect(knights.submitSends).toBe(1);
  });

  it("a lapsed hold must prepare again; an RPC failure on send is 502 and a retry lands", async () => {
    const { rig, knights, codes, prepare, submit } = setup();
    const [code] = await codes.generate({ actor: "ops" });
    const p = (await prepare(code!.code)).json();
    rig.clock.t += CLAIM_MINT_TTL_MS + 1;
    const late = await submit(code!.code, fakeSignUserMint(p.transaction, WALLET), p.ticket);
    expect(late.statusCode).toBe(409);
    expect(late.json()).toMatchObject({ error: "hold_expired" });
    const p2 = (await prepare(code!.code)).json();
    knights.failSubmits = 1;
    const down = await submit(code!.code, fakeSignUserMint(p2.transaction, WALLET), p2.ticket);
    expect(down.statusCode).toBe(502);
    expect(down.json()).toMatchObject({ error: "send_failed" });
    expect((await submit(code!.code, fakeSignUserMint(p2.transaction, WALLET), p2.ticket)).statusCode).toBe(201);
  });

  it("a wallet without SOL gets insufficient_sol at prepare with the amount needed, and no hold is taken", async () => {
    const { knights, codes, prepare } = setup();
    const [code] = await codes.generate({ actor: "ops" });
    knights.noSolWallets.add(WALLET);
    const p = await prepare(code!.code);
    expect(p.statusCode).toBe(409);
    expect(p.json()).toMatchObject({ error: "insufficient_sol", detail: { needLamports: 3_000_000, haveLamports: 0 } });
    expect(await codes.freeSquireUsage()).toMatchObject({ held: 0, used: 0 });
  });

  it("keeps the old protections: redeem is mint_required, submit needs a code, a landed knight opens via submit without a send", async () => {
    const { knights, codes, prepare, submit, redeem } = setup();
    const [code] = await codes.generate({ actor: "ops" });
    expect((await redeem(code!.code)).json()).toMatchObject({ error: "mint_required" });
    expect((await submit("SQNOPE1234", "eyJtZXNzYWdlIjoiIn0=", "tkt_0000000000")).statusCode).toBe(404);
    const p = (await prepare(code!.code)).json();
    knights.landUserMint(p.asset); // landed some other way (old client, retry after a timeout)
    const s = await submit(code!.code, fakeSignUserMint(p.transaction, WALLET), p.ticket);
    expect(s.statusCode).toBe(201);
    expect(s.json().signature).toBeUndefined();
    expect(knights.submitSends).toBe(0);
  });

  it("with auth on: submit is an account route (401 signed out) and always uses the session wallet, not the body", async () => {
    const knights = new FakeKnights();
    const rig = makeRig({ requirePayment: true, payments: new PaymentRequiredProvider(), knights, deferKnightMint: true });
    const codes = new ClaimCodeService(new InMemoryClaimStore(), rig.svc, () => rig.clock.t, { knights, cluster: "mainnet-beta" });
    const app = buildApp({ service: rig.svc, claimCodes: codes, auth: new AuthService({ now: () => rig.clock.t }), rateLimits: false, now: () => rig.clock.t });
    const [code] = await codes.generate({ actor: "ops", maxUses: 2 });
    const alice = newWallet();
    const mallory = newWallet();
    const ta = await signIn(app, alice);
    const tm = await signIn(app, mallory);
    expect((await app.inject({ method: "POST", url: "/claim/submit", payload: { code: code!.code, transaction: "eyJtZXNzYWdlIjoiIn0=", ticket: "tkt_0000000000" } })).statusCode).toBe(401);
    const p = (await app.inject({ method: "POST", url: "/claim/prepare", headers: bearer(ta), payload: { code: code!.code, knight: "Pip", tier: "squire" } })).json();
    await app.inject({ method: "POST", url: "/claim/prepare", headers: bearer(tm), payload: { code: code!.code, tier: "squire" } });
    const signed = fakeSignUserMint(p.transaction, alice.address);
    // mallory claims to be alice in the body: ignored, the session wallet is mallory
    const m = await app.inject({ method: "POST", url: "/claim/submit", headers: bearer(tm), payload: { code: code!.code, wallet: alice.address, transaction: signed, ticket: p.ticket } });
    expect(m.statusCode).toBe(400);
    expect(m.json()).toMatchObject({ error: "message_mismatch" });
    const a = await app.inject({ method: "POST", url: "/claim/submit", headers: bearer(ta), payload: { code: code!.code, transaction: signed, ticket: p.ticket } });
    expect(a.statusCode).toBe(201);
    expect(a.json().state.wallet ?? alice.address).toBe(alice.address);
    expect(knights.submitSends).toBe(1);
  });
});
