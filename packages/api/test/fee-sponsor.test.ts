import { createPrivateKey, sign } from "node:crypto";
import { ComputeBudgetProgram, Keypair, PublicKey, SendTransactionError, Transaction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { describe, expect, it } from "vitest";
import { AuthService, InMemoryOrderStore, PaymentRequiredProvider, PurchaseService, SolanaCheckoutFeeSponsor, assertSponsoredCheckoutTx, buildApp } from "../src/index.js";
import type { UsdcChain, VerifyPaymentInput, VerifyPaymentResult } from "@garuda/chain";
import { makeRig } from "./helpers.js";
import { base58Encode } from "../src/base58.js";
import { bearer, newWallet, signIn, type TestWallet } from "./http-helpers.js";

const BH = "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k";
const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

function walletFromKeypair(kp: Keypair): TestWallet {
  const key = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, Buffer.from(kp.secretKey.subarray(0, 32))]), format: "der", type: "pkcs8" });
  return {
    address: kp.publicKey.toBase58(),
    signMessage(message, enc = "base58") {
      const sig = sign(null, Buffer.from(message, "utf8"), key);
      return enc === "base58" ? base58Encode(sig) : sig.toString("base64");
    },
  };
}

class TestUsdc implements UsdcChain {
  readonly mint = Keypair.generate().publicKey.toBase58();
  readonly treasury = Keypair.generate().publicKey.toBase58();
  readonly decimals = 6;
  async verifyPayment(_i: VerifyPaymentInput): Promise<VerifyPaymentResult> {
    return { status: "pending" };
  }
  async refund() {
    return { signature: "refund", alreadyRefunded: false };
  }
}

function paymentTx(opts: {
  buyer: Keypair;
  feePayer: PublicKey;
  mint: PublicKey;
  treasury: PublicKey;
  reference: PublicKey;
  amount: bigint;
  close?: boolean;
}) {
  const from = getAssociatedTokenAddressSync(opts.mint, opts.buyer.publicKey);
  const to = getAssociatedTokenAddressSync(opts.mint, opts.treasury, true);
  const tx = new Transaction();
  tx.add(createAssociatedTokenAccountIdempotentInstruction(opts.feePayer, to, opts.treasury, opts.mint));
  const ix = createTransferCheckedInstruction(from, opts.mint, to, opts.buyer.publicKey, opts.amount, 6);
  ix.keys.push({ pubkey: opts.reference, isSigner: false, isWritable: false });
  tx.add(ix);
  if (opts.close) {
    tx.add({
      keys: [
        { pubkey: from, isSigner: false, isWritable: true },
        { pubkey: opts.buyer.publicKey, isSigner: false, isWritable: true },
        { pubkey: opts.buyer.publicKey, isSigner: true, isWritable: false },
      ],
      programId: TOKEN_PROGRAM_ID,
      data: Buffer.from([9]),
    });
  }
  tx.feePayer = opts.feePayer;
  tx.recentBlockhash = BH;
  tx.partialSign(opts.buyer);
  return tx;
}

const wire = (tx: Transaction) => Buffer.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false })).toString("base64");

describe("sponsored checkout payment", () => {
  it("accepts the exact checkout transfer and refuses a CloseAccount drain", () => {
    const buyer = Keypair.generate();
    const fee = Keypair.generate();
    const mint = Keypair.generate().publicKey;
    const treasury = Keypair.generate().publicKey;
    const reference = Keypair.generate().publicKey;
    const expectPay = {
      wallet: buyer.publicKey.toBase58(),
      mint: mint.toBase58(),
      treasury: treasury.toBase58(),
      amountBaseUnits: "25000000",
      decimals: 6,
      reference: reference.toBase58(),
      cluster: "devnet",
    };
    const ok = paymentTx({ buyer, feePayer: fee.publicKey, mint, treasury, reference, amount: 25_000_000n });
    expect(() => assertSponsoredCheckoutTx(ok, expectPay, fee.publicKey.toBase58())).not.toThrow();
    const drain = paymentTx({ buyer, feePayer: fee.publicKey, mint, treasury, reference, amount: 25_000_000n, close: true });
    expect(() => assertSponsoredCheckoutTx(drain, expectPay, fee.publicKey.toBase58())).toThrow(/only create|CloseAccount|cannot|other programs/i);
  });

  describe("what a buyer can make the fee payer spend", () => {
    const build = (edit: (tx: Transaction) => void) => {
      const buyer = Keypair.generate(), fee = Keypair.generate();
      const mint = Keypair.generate().publicKey, treasury = Keypair.generate().publicKey, reference = Keypair.generate().publicKey;
      const tx = paymentTx({ buyer, feePayer: fee.publicKey, mint, treasury, reference, amount: 25_000_000n });
      edit(tx);
      tx.signatures = [];
      tx.partialSign(buyer);
      const want = { wallet: buyer.publicKey.toBase58(), mint: mint.toBase58(), treasury: treasury.toBase58(), amountBaseUnits: "25000000", decimals: 6, reference: reference.toBase58(), cluster: "devnet" };
      return { tx, want, fee };
    };
    const check = (edit: (tx: Transaction) => void) => { const r = build(edit); return () => assertSponsoredCheckoutTx(r.tx, r.want, r.fee.publicKey.toBase58()); };
    const limit = (units: number) => ComputeBudgetProgram.setComputeUnitLimit({ units });
    const price = (microLamports: number) => ComputeBudgetProgram.setComputeUnitPrice({ microLamports });

    it("accepts the priority fee the web app sets", () => {
      expect(check((tx) => tx.instructions.unshift(limit(200_000), price(50_000)))).not.toThrow();
    });
    it("refuses a priority fee that would drain the key, with or without a limit", () => {
      expect(check((tx) => tx.instructions.unshift(limit(1_400_000), price(1_000_000_000)))).toThrow(/too high/);
      expect(check((tx) => tx.instructions.unshift(price(50_000)))).toThrow(/too high/);
    });
    it("refuses repeated budget instructions and an extra signer", () => {
      expect(check((tx) => tx.instructions.unshift(price(1), price(1_000_000_000)))).toThrow(/one compute/);
      expect(check((tx) => tx.instructions.at(-1)!.keys.splice(4, 0, { pubkey: Keypair.generate().publicKey, isSigner: true, isWritable: false }))).toThrow(/two signers/);
    });
    it("a preflight rejection is a 409, an unclear send is not", async () => {
      const run = (send: () => Promise<string>) => {
        const r = build(() => undefined);
        return new SolanaCheckoutFeeSponsor({ keypair: r.fee, rpcUrl: "http://127.0.0.1:1", cluster: "devnet", send }).sponsor({ orderId: "o", wallet: r.want.wallet, transaction: wire(r.tx), expect: r.want });
      };
      await expect(run(async () => { throw new SendTransactionError({ action: "simulate", signature: "", transactionMessage: "Transaction simulation failed: x", logs: [] }); })).rejects.toMatchObject({ code: "sponsor_rejected" });
      await expect(run(async () => { throw new Error("socket hang up"); })).rejects.toThrow("socket hang up");
    });
  });

  it("refuses to use the treasury as the fee payer", () => {
    const treasury = Keypair.generate();
    expect(() => new SolanaCheckoutFeeSponsor({ keypair: treasury, rpcUrl: "http://127.0.0.1:1", cluster: "devnet", forbiddenPayers: [treasury.publicKey.toBase58()], send: async () => "x" })).toThrow(/treasury/);
  });
});

describe("POST /purchases/:id/sponsor", () => {
  async function rigApp(opts: { rates?: boolean } = {}) {
    const usdc = new TestUsdc();
    const rig = makeRig({ requirePayment: true, payments: new PaymentRequiredProvider() });
    const purchases = new PurchaseService({ service: rig.svc, usdc, store: new InMemoryOrderStore(), now: () => rig.clock.t });
    const fee = Keypair.generate();
    const sent: string[] = [];
    const sponsor = new SolanaCheckoutFeeSponsor({
      keypair: fee,
      rpcUrl: "http://127.0.0.1:1",
      cluster: "devnet",
      send: async () => {
        const sig = "5".repeat(88);
        sent.push(sig);
        return sig;
      },
    });
    const app = buildApp({
      service: rig.svc,
      purchases,
      auth: new AuthService({ now: () => rig.clock.t }),
      rateLimits: opts.rates ? undefined : false,
      now: () => rig.clock.t,
      privyAppId: "public-app-id",
      checkoutFeeSponsor: { enabled: true, privy: true, sponsor },
    });
    return { app, usdc, fee, sent, rig };
  }

  it("health exposes the public Privy app id and never a secret, and fee sponsor stays off by default", async () => {
    const rig = makeRig();
    const app = buildApp({ service: rig.svc, privyAppId: "public-app-id" });
    const h = (await app.inject({ method: "GET", url: "/health" })).json();
    expect(h.privyAppId).toBe("public-app-id");
    expect(JSON.stringify(h)).not.toMatch(/secret/i);
    expect(h.checkoutFeeSponsor).toEqual({ enabled: false });
    const off = await app.inject({ method: "POST", url: "/purchases/ord_x/sponsor", payload: { transaction: "a".repeat(80) } });
    expect(off.statusCode).toBe(404);
  });

  it("sponsors a valid open order and rejects a foreign wallet, a drain tx, and an expired quote", async () => {
    const { app, usdc, fee, sent, rig } = await rigApp();
    const buyerKp = Keypair.generate();
    const buyer = walletFromKeypair(buyerKp);
    const token = await signIn(app, buyer);
    const quoteRes = await app.inject({ method: "POST", url: "/purchases/challenge", headers: bearer(token), payload: { tier: "squire" } });
    expect(quoteRes.statusCode).toBe(201);
    const quote = quoteRes.json();
    const mint = new PublicKey(usdc.mint);
    const treasury = new PublicKey(usdc.treasury);
    const ok = paymentTx({
      buyer: buyerKp,
      feePayer: fee.publicKey,
      mint,
      treasury,
      reference: new PublicKey(quote.reference),
      amount: BigInt(quote.amountBaseUnits),
    });
    const paid = await app.inject({ method: "POST", url: `/purchases/${quote.orderId}/sponsor`, headers: bearer(token), payload: { transaction: wire(ok) } });
    expect(paid.statusCode).toBe(200);
    expect(paid.json().signature).toBe("5".repeat(88));
    expect(sent).toHaveLength(1);

    const drain = paymentTx({
      buyer: buyerKp,
      feePayer: fee.publicKey,
      mint,
      treasury,
      reference: new PublicKey(quote.reference),
      amount: BigInt(quote.amountBaseUnits),
      close: true,
    });
    const drained = await app.inject({ method: "POST", url: `/purchases/${quote.orderId}/sponsor`, headers: bearer(token), payload: { transaction: wire(drain) } });
    expect(drained.statusCode).toBe(400);

    const otherTok = await signIn(app, newWallet());
    const stolen = await app.inject({ method: "POST", url: `/purchases/${quote.orderId}/sponsor`, headers: bearer(otherTok), payload: { transaction: wire(ok) } });
    expect(stolen.statusCode).toBe(403);

    rig.clock.t += 31 * 60_000;
    const expired = await app.inject({ method: "POST", url: `/purchases/${quote.orderId}/sponsor`, headers: bearer(token), payload: { transaction: wire(ok) } });
    expect(expired.statusCode).toBe(410);
  });

  it("rate limits sponsor calls per wallet", async () => {
    const { app, usdc, fee } = await rigApp({ rates: true });
    const buyerKp = Keypair.generate();
    const token = await signIn(app, walletFromKeypair(buyerKp));
    const quote = (await app.inject({ method: "POST", url: "/purchases/challenge", headers: bearer(token), payload: { tier: "squire" } })).json();
    const tx = paymentTx({
      buyer: buyerKp,
      feePayer: fee.publicKey,
      mint: new PublicKey(usdc.mint),
      treasury: new PublicKey(usdc.treasury),
      reference: new PublicKey(quote.reference),
      amount: BigInt(quote.amountBaseUnits),
    });
    const body = { transaction: wire(tx) };
    let last = 0;
    for (let i = 0; i < 7; i++) {
      last = (await app.inject({ method: "POST", url: `/purchases/${quote.orderId}/sponsor`, headers: bearer(token), payload: body })).statusCode;
    }
    expect(last).toBe(429);
  });
});
