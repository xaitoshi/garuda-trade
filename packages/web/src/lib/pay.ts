import { Connection, PublicKey, Transaction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { EARLY_RPC, RPC_PROXY_URL } from "./config";
import { createProxyFirstFetch } from "./rpcFetch";
import { api, ApiError } from "./api";
import type { PaySigner } from "./session";
import type { ConfirmOutcome, PaymentInstructions } from "./types";

/**
 * Build the USDC payment the API verifies: one `transferChecked` from the buyer to the treasury, with the order's
 * `reference` account attached read-only so the server can find the transaction.
 */
export function buildPaymentTx(q: PaymentInstructions, payer: PublicKey): Transaction {
  const mint = new PublicKey(q.mint);
  const treasury = new PublicKey(q.treasury);
  const from = getAssociatedTokenAddressSync(mint, payer);
  const to = getAssociatedTokenAddressSync(mint, treasury, true);
  const ix = createTransferCheckedInstruction(from, mint, to, payer, BigInt(q.amountBaseUnits), q.decimals);
  ix.keys.push({ pubkey: new PublicKey(q.reference), isSigner: false, isWritable: false });
  const tx = new Transaction();
  // Mainnet: make sure the receiver's USDC account exists (a no-op when it already does), so the transfer cannot fail on it.
  if (isMainnet(q)) tx.add(createAssociatedTokenAccountIdempotentInstruction(payer, to, treasury, mint));
  return tx.add(ix);
}

export const isMainnet = (q: { cluster: string }) => q.cluster.startsWith("mainnet");

/** Buyer USDC balance in base units. 0 when the token account does not exist yet. */
export async function readUsdcBalance(conn: Connection, mint: PublicKey, owner: PublicKey): Promise<bigint> {
  const from = getAssociatedTokenAddressSync(mint, owner);
  try {
    const bal = await conn.getTokenAccountBalance(from, "confirmed");
    return BigInt(bal.value.amount);
  } catch {
    return 0n;
  }
}
let mainnetConn: Connection | undefined;
/**
 * Browser connection for mainnet checkout. It goes through Garuda's own RPC proxy (POST /api/rpc); the public RPC
 * (EARLY_RPC) is only the fallback when the proxy fails. HTTP only: nothing here needs a websocket.
 */
export const mainnetConnection = () =>
  (mainnetConn ??= new Connection(RPC_PROXY_URL ?? EARLY_RPC, {
    commitment: "confirmed",
    fetch: createProxyFirstFetch({ proxyUrl: RPC_PROXY_URL, publicUrl: EARLY_RPC }),
  }));

export interface PayContext {
  /** The signed-in wallet: a Privy embedded wallet or a browser wallet. Both pay the same transferChecked. */
  signer: PaySigner;
  connection: Connection;
  /** The stub server has no chain: it registers a simulated transfer instead of the wallet sending one. */
  stub: boolean;
  /**
   * When set, an embedded wallet may pay with Garuda covering the SOL fee. Browser wallets ignore this and keep
   * today's path (buyer is fee payer). Off unless CHECKOUT_FEE_SPONSOR is on.
   */
  sponsor?: { enabled: boolean; privy?: boolean; feePayer?: string };
}

export type PayStep = "wallet" | "sending" | "confirming";

/** Pay a quote and return its signature. Throws a readable error when the wallet lacks USDC or declines. */
export async function payQuote(q: PaymentInstructions, ctx: PayContext, onStep?: (s: PayStep) => void): Promise<string> {
  if (ctx.stub) {
    onStep?.("sending");
    return (await api.stubPay(q.orderId)).signature;
  }
  const payer = ctx.signer.publicKey;
  if (!payer || !ctx.signer.send) throw new Error("Connect a wallet to pay");
  const mint = new PublicKey(q.mint);
  const from = getAssociatedTokenAddressSync(mint, payer);
  const need = BigInt(q.amountBaseUnits);
  const main = isMainnet(q);
  const conn = main ? mainnetConnection() : ctx.connection;
  try {
    const bal = await withTimeout(conn.getTokenAccountBalance(from, "confirmed"), BALANCE_CHECK_TIMEOUT_MS);
    if (BigInt(bal.value.amount) < need) throw new Error(`Not enough USDC: this needs $${q.amountUsd.toFixed(2)} on Solana`);
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("Not enough")) throw e;
    // A hung RPC must not block a buyer who may have the USDC. The wallet and the server still check.
    if (e instanceof RpcTimeoutError) {
      /* skipped, not fatal */
    } else if (!main) {
      // Mainnet: a busy RPC must not block a buyer who has the USDC. The wallet and the server still check.
      throw new Error(`Your wallet ${payer.toBase58()} has no Solana USDC yet. Send USDC (mint ${q.mint.slice(0, 6)}...) and a little SOL for fees to that address, then pay again.`);
    }
  }
  const tx = buildPaymentTx(q, payer);
  const { blockhash } = main ? await api.blockhash() : await conn.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  const sponsored = Boolean(ctx.sponsor?.enabled && ctx.signer.embedded);
  tx.feePayer = payer;
  onStep?.("wallet");
  const signature = await sendCheckoutPayment(q, ctx, tx, conn, sponsored);
  onStep?.("confirming");
  // Do not wait on the browser RPC to confirm: the server confirms (at finalized commitment on mainnet) in
  // confirmPayment. Poll the signature status over plain HTTP for a few seconds, then hand over either way.
  // Errors and timeouts here are not failures.
  await waitForSignature(conn, signature, BROWSER_CONFIRM_TIMEOUT_MS);
  return signature;
}

const bytesBase64 = (bytes: Uint8Array): string => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};

/**
 * Send the checkout payment. Default: buyer is fee payer (unchanged). Embedded + sponsor flag: try Privy
 * `sponsor: true`, then the server fee payer if one is configured. Browser wallets never take this path.
 */
async function sendCheckoutPayment(q: PaymentInstructions, ctx: PayContext, tx: Transaction, conn: Connection, sponsored: boolean): Promise<string> {
  if (!sponsored) {
    if (!ctx.signer.send) throw new Error("Connect a wallet to pay");
    return ctx.signer.send(tx, conn, q.cluster);
  }
  if (ctx.sponsor?.privy !== false && ctx.signer.sendSponsored) {
    try {
      return await ctx.signer.sendSponsored(tx, conn, q.cluster);
    } catch (e) {
      if (!ctx.sponsor?.feePayer || !ctx.signer.sign) throw e;
    }
  }
  if (!ctx.sponsor?.feePayer || !ctx.signer.sign) {
    if (!ctx.signer.send) throw new Error("Connect a wallet to pay");
    return ctx.signer.send(tx, conn, q.cluster);
  }
  const payer = ctx.signer.publicKey!;
  const sponsoredTx = buildPaymentTx(q, payer);
  sponsoredTx.recentBlockhash = tx.recentBlockhash;
  sponsoredTx.feePayer = new PublicKey(ctx.sponsor.feePayer);
  // Mainnet ATA create currently names the buyer as rent payer. Point that rent at the fee payer so a USDC-only wallet can pay.
  for (const ix of sponsoredTx.instructions) {
    if (ix.keys[0] && ix.keys[0].pubkey.equals(payer) && ix.programId.toBase58() === "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL") {
      ix.keys[0] = { ...ix.keys[0], pubkey: sponsoredTx.feePayer };
    }
  }
  const signed = await ctx.signer.sign(sponsoredTx, q.cluster);
  const wire = bytesBase64(new Uint8Array(signed.serialize({ requireAllSignatures: false, verifySignatures: false })));
  return (await api.sponsorPayment(q.orderId, wire)).signature;
}

/** How long to give the browser RPC to confirm before handing over to the server poll. */
export const BROWSER_CONFIRM_TIMEOUT_MS = 5000;

/** How long the pre-sign USDC balance check may take before it is skipped (non-fatal). */
export const BALANCE_CHECK_TIMEOUT_MS = 8000;

export class RpcTimeoutError extends Error {
  constructor() {
    super("RPC timeout");
  }
}

/** Reject with RpcTimeoutError after `ms`. The underlying call is left to finish on its own. */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new RpcTimeoutError()), ms);
    p.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}

/**
 * Wait up to `ms` for the signature to show as confirmed (or failed), polling getSignatureStatuses. HTTP only, so it
 * works through the RPC proxy and never opens a websocket. Never rejects and never blocks longer than `ms`.
 */
export async function waitForSignature(conn: Pick<Connection, "getSignatureStatuses">, signature: string, ms: number, intervalMs = 1000): Promise<void> {
  const deadline = Date.now() + ms;
  let stopped = false;
  const poll = async () => {
    while (!stopped) {
      try {
        const r = await conn.getSignatureStatuses([signature]);
        const s = r.value[0];
        if (s && (s.err || s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) return;
      } catch {
        /* keep polling until the deadline */
      }
      await new Promise((r) => setTimeout(r, intervalMs));
    }
  };
  await new Promise<void>((resolve) => {
    const t = setTimeout(resolve, Math.max(0, deadline - Date.now()));
    void poll().then(() => { clearTimeout(t); resolve(); });
  });
  stopped = true;
}

/** Ask the API to verify the payment. A 202 means the transfer is not visible yet: retry for a while. */
export async function confirmPayment(orderId: string, signature: string, tries = 20, waitMs = 1500): Promise<ConfirmOutcome> {
  for (let i = 0; i < tries; i++) {
    try {
      const out = await api.confirm(orderId, signature);
      if (out.status !== "pending") return out;
    } catch (e) {
      // 404/422 right after sending can just mean the node has not indexed it yet.
      if (!(e instanceof ApiError) || (e.status !== 404 && e.status !== 409 && e.status < 500)) throw e;
      if (i === tries - 1) throw e;
    }
    await new Promise((r) => setTimeout(r, waitMs));
  }
  throw new Error(STILL_PROCESSING_MESSAGE);
}

/** Shown when the server poll gives up while the payment is still pending. Never tells the buyer to pay again. */
export const STILL_PROCESSING_MESSAGE = "Your payment was sent but is still processing. Refresh this page in a minute to check, or look in Barracks. Do not pay again.";
