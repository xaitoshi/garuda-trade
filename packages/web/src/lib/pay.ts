import { ComputeBudgetProgram, Connection, PublicKey, SendTransactionError, Transaction, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { ASSOCIATED_TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { EARLY_RPC, RPC_PROXY_URL } from "./config";
import { createProxyFirstFetch } from "./rpcFetch";
import { api, ApiError } from "./api";
import { isFundingCancel } from "./cardFund";
import type { PaySigner } from "./session";
import type { ConfirmOutcome, PaymentInstructions } from "./types";

/** 200k units at 50,000 microlamports is a 0.00001 SOL priority fee on top of the 0.000005 SOL base fee. */
const PAY_COMPUTE_UNIT_LIMIT = 200_000;
const PAY_COMPUTE_UNIT_PRICE = 50_000;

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
  // Mainnet: explicit compute limits, as Phantom asks, so it can predict the outcome. The limit leaves room for the
  // Lighthouse assertions Phantom adds when it signs.
  if (isMainnet(q)) {
    tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: PAY_COMPUTE_UNIT_LIMIT }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PAY_COMPUTE_UNIT_PRICE }));
  }
  // Mainnet: make sure the receiver's USDC account exists (a no-op when it already does), so the transfer cannot fail on it.
  if (isMainnet(q)) tx.add(createAssociatedTokenAccountIdempotentInstruction(payer, to, treasury, mint));
  return tx.add(ix);
}

export const isMainnet = (q: { cluster: string }) => q.cluster.startsWith("mainnet");

/** Buyer USDC balance in base units. 0 only when the token account is confirmed missing: RPC trouble throws, it is not "no money". */
export async function readUsdcBalance(conn: Connection, mint: PublicKey, owner: PublicKey): Promise<bigint> {
  const from = getAssociatedTokenAddressSync(mint, owner);
  try {
    const bal = await conn.getTokenAccountBalance(from, "confirmed");
    return BigInt(bal.value.amount);
  } catch (e) {
    if (isMissingTokenAccountError(e)) return 0n;
    throw e;
  }
}
let mainnetConn: Connection | undefined;
/** Tests replace the cached mainnet connection so checkout never talks to a live RPC. */
export function replaceMainnetConnection(conn: Connection | undefined): void {
  mainnetConn = conn;
}
/**
 * Browser connection for mainnet checkout. It goes through Garuda's own RPC proxy (POST /api/rpc); the public RPC
 * (EARLY_RPC) is only the fallback when the proxy fails. HTTP only: nothing here needs a websocket.
 */
export const mainnetConnection = () =>
  (mainnetConn ??= new Connection(RPC_PROXY_URL ?? EARLY_RPC, {
    commitment: "confirmed",
    fetch: createProxyFirstFetch({ proxyUrl: RPC_PROXY_URL, publicUrl: EARLY_RPC }),
  }));

/** Solana charges 5,000 lamports per signature. Checkout has one signer: the buyer. */
export const BASE_TX_FEE_LAMPORTS = 5000;

export const notEnoughUsdcMessage = (amountUsd: number) => `Not enough USDC: this needs $${amountUsd.toFixed(2)} on Solana`;
export const NOT_ENOUGH_SOL_MESSAGE = "Not enough SOL: this wallet needs a little SOL to pay the network fee.";

const noUsdcAccountMessage = (payer: PublicKey, mint: string) =>
  `Your wallet ${payer.toBase58()} has no Solana USDC yet. Send USDC (mint ${mint.slice(0, 6)}...) and a little SOL for fees to that address, then pay again.`;

const isFundsError = (e: unknown) => e instanceof Error && (e.message.startsWith("Not enough") || e.message.startsWith("Your wallet"));

/** JSON-RPC answered that the token account is not on chain. Timeouts and transport errors do not match. */
export function isMissingTokenAccountError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /could not find account/i.test(msg);
}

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
  await assertUsdcForCheckout({ conn, from, need, q, payer, main });
  const tx = buildPaymentTx(q, payer);
  const { blockhash } = main ? await api.blockhash() : await conn.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  const mode = sponsorMode(ctx);
  tx.feePayer = payer;
  if (mode === "server") applySponsorFeePayer(tx, payer, new PublicKey(ctx.sponsor!.feePayer!));
  if (!mode) await assertSolForFee(conn, payer, tx);
  // With Privy sponsorship the real fee payer is not in the transaction yet, so simulating it would say nothing useful.
  if (main && mode !== "privy") await assertSimulates(conn, tx);
  onStep?.("wallet");
  const signature = mode
    ? await sendSponsoredPayment(q, ctx, tx, conn, mode)
    // Phantom's guidance: the wallet only signs, we send through our own RPC with preflight. Wallets that cannot sign without
    // sending keep the old path.
    : main && ctx.signer.sign ? await sendSigned(conn, await ctx.signer.sign(tx, q.cluster)) : await ctx.signer.send(tx, conn, q.cluster);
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

export type SponsorMode = "server" | "privy";

/** Who covers the SOL fee: Garuda's own fee payer, Privy, or (null) the buyer. Browser wallets always pay their own fee. */
export function sponsorMode(ctx: { signer: PaySigner; sponsor?: PayContext["sponsor"] }): SponsorMode | null {
  if (!ctx.sponsor?.enabled || !ctx.signer.embedded) return null;
  if (ctx.sponsor.feePayer && ctx.signer.sign) return "server";
  return ctx.sponsor.privy !== false && ctx.signer.sendSponsored ? "privy" : null;
}

/** The treasury account rent is named on the buyer: move it to the fee payer so a wallet that holds only USDC can pay. */
function applySponsorFeePayer(tx: Transaction, buyer: PublicKey, feePayer: PublicKey): void {
  tx.feePayer = feePayer;
  for (const ix of tx.instructions) {
    if (ix.keys[0]?.pubkey.equals(buyer) && ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)) ix.keys[0] = { ...ix.keys[0], pubkey: feePayer };
  }
}

export const UNCLEAR_PAYMENT_MESSAGE = "We could not confirm whether the payment was sent. Do not pay again yet: refresh this page in a minute, or look in Barracks.";

/**
 * Send with the fee covered. Exactly one attempt through one route: trying the other route after an unclear failure could
 * send the USDC twice, because each route produces its own signature.
 */
async function sendSponsoredPayment(q: PaymentInstructions, ctx: PayContext, tx: Transaction, conn: Connection, mode: SponsorMode): Promise<string> {
  if (mode === "privy") {
    try {
      return await ctx.signer.sendSponsored!(tx, conn, q.cluster);
    } catch (e) {
      if (isFundingCancel(e)) throw e;
      throw new Error(UNCLEAR_PAYMENT_MESSAGE);
    }
  }
  const signed = await ctx.signer.sign!(tx, q.cluster);
  const wire = bytesBase64(new Uint8Array(signed.serialize({ requireAllSignatures: false, verifySignatures: false })));
  try {
    return (await api.sponsorPayment(q.orderId, wire)).signature;
  } catch (e) {
    // 4xx is a refusal before anything was sent. Anything else may have reached Solana.
    if (e instanceof ApiError && e.status >= 400 && e.status < 500) throw e;
    throw new Error(UNCLEAR_PAYMENT_MESSAGE);
  }
}

/** The most a self-paid checkout can cost in SOL: base fee plus priority fee, with some room. */
export const MIN_SOL_FOR_CHECKOUT_LAMPORTS = 20_000;

/** Before buying USDC with a card: the wallet must be able to finish the checkout, or the buyer is left holding USDC. */
export async function assertCanFinishCheckout(conn: Connection, ctx: { signer: PaySigner; sponsor?: PayContext["sponsor"] }): Promise<void> {
  if (sponsorMode(ctx)) return;
  if (!ctx.signer.publicKey) throw new Error("Connect a wallet to pay");
  let lamports: number;
  try {
    lamports = await withTimeout(conn.getBalance(ctx.signer.publicKey, "confirmed"), BALANCE_CHECK_TIMEOUT_MS);
  } catch {
    throw new Error("Could not check your wallet right now. Your card was not charged. Please try again.");
  }
  if (lamports < MIN_SOL_FOR_CHECKOUT_LAMPORTS) throw new Error("This wallet has no SOL for the network fee, so the card was not charged. Add a little SOL first, then pay with a card.");
}

/** How long to give the browser RPC to confirm before handing over to the server poll. */
export const BROWSER_CONFIRM_TIMEOUT_MS = 5000;

/** How long the pre-sign USDC balance check may take before it is skipped (non-fatal). */
export const BALANCE_CHECK_TIMEOUT_MS = 8000;

/**
 * Stop before the wallet when USDC is confirmed missing or short. RPC trouble is not fatal on mainnet:
 * a timeout, rate limit, or network error must not block a buyer who may have funds.
 */
async function assertUsdcForCheckout(o: {
  conn: Connection;
  from: PublicKey;
  need: bigint;
  q: PaymentInstructions;
  payer: PublicKey;
  main: boolean;
}): Promise<void> {
  const missing = () => (o.main ? new Error(notEnoughUsdcMessage(o.q.amountUsd)) : new Error(noUsdcAccountMessage(o.payer, o.q.mint)));
  let accountConfirmedPresent = false;
  if (o.main) {
    try {
      const info = await withTimeout(o.conn.getAccountInfo(o.from, "confirmed"), BALANCE_CHECK_TIMEOUT_MS);
      if (info === null) throw missing();
      accountConfirmedPresent = true;
    } catch (e) {
      if (isFundsError(e)) throw e;
      // Could not confirm presence or absence. Fall through to the balance read.
    }
  }
  try {
    const bal = await withTimeout(o.conn.getTokenAccountBalance(o.from, "confirmed"), BALANCE_CHECK_TIMEOUT_MS);
    if (BigInt(bal.value.amount) < o.need) throw new Error(notEnoughUsdcMessage(o.q.amountUsd));
  } catch (e) {
    if (isFundsError(e)) throw e;
    // A hung RPC must not block a buyer who may have the USDC. The wallet and the server still check.
    if (e instanceof RpcTimeoutError) return;
    if (!o.main) throw missing();
    // Mainnet: only a confirmed missing account stops checkout. A busy RPC still proceeds.
    if (!accountConfirmedPresent && isMissingTokenAccountError(e)) throw missing();
  }
}

/**
 * Stop before the wallet when SOL is confirmed too low for the network fee. A failed balance or fee read is not fatal.
 */
async function assertSolForFee(conn: Connection, payer: PublicKey, tx: Transaction): Promise<void> {
  let lamports: number;
  try {
    lamports = await withTimeout(conn.getBalance(payer, "confirmed"), BALANCE_CHECK_TIMEOUT_MS);
  } catch (e) {
    if (isFundsError(e)) throw e;
    return;
  }
  let fee = BASE_TX_FEE_LAMPORTS;
  try {
    const quoted = await withTimeout(conn.getFeeForMessage(tx.compileMessage(), "confirmed"), BALANCE_CHECK_TIMEOUT_MS);
    if (typeof quoted.value === "number") fee = quoted.value;
  } catch {
    /* base fee is enough to decide a confirmed shortfall */
  }
  if (lamports < fee) throw new Error(NOT_ENOUGH_SOL_MESSAGE);
}

export const WOULD_FAIL_MESSAGE = "This payment would fail on Solana, so nothing was sent. Check the USDC and SOL in your wallet and try again.";
export const NOT_SENT_MESSAGE = "Solana rejected the payment before it was sent, so nothing was charged. Please try again.";
export const EXPIRED_MESSAGE = "That took a little long, so nothing was sent. Pay again and approve it in your wallet.";

/**
 * Simulate before the wallet opens: a transaction that fails is what makes Phantom show "This dApp could be malicious".
 * Only a definite instruction failure stops checkout. RPC trouble, or a blockhash the node has not seen yet, does not.
 */
async function assertSimulates(conn: Connection, tx: Transaction): Promise<void> {
  let err: unknown;
  try {
    const sim = await withTimeout(conn.simulateTransaction(new VersionedTransaction(tx.compileMessage()), { sigVerify: false, commitment: "confirmed" }), BALANCE_CHECK_TIMEOUT_MS);
    err = sim.value.err;
  } catch {
    return;
  }
  if (err && typeof err === "object" && "InstructionError" in err) throw new Error(WOULD_FAIL_MESSAGE);
}

/**
 * Send a wallet-signed payment with preflight. The signature is known before sending, so when the answer is unclear (timeout,
 * dropped connection) it is still returned and the server decides: the buyer must never be told to pay twice.
 */
async function sendSigned(conn: Connection, signed: Transaction): Promise<string> {
  if (!signed.signature) throw new Error("The wallet did not sign the payment.");
  const signature = bs58.encode(signed.signature);
  try {
    await withTimeout(conn.sendRawTransaction(signed.serialize(), { preflightCommitment: "confirmed", maxRetries: 5 }), BALANCE_CHECK_TIMEOUT_MS);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (e instanceof SendTransactionError && /simulation failed/i.test(msg) && !/already been processed/i.test(msg)) {
      throw new Error(/blockhash not found/i.test(msg) ? EXPIRED_MESSAGE : NOT_SENT_MESSAGE);
    }
  }
  return signature;
}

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
