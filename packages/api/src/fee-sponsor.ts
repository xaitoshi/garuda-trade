import { readFileSync } from "node:fs";
import { Connection, Keypair, PublicKey, SendTransactionError, Transaction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ServiceError } from "./service.js";

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";

export interface CheckoutPaymentExpect {
  wallet: string;
  mint: string;
  treasury: string;
  amountBaseUnits: string;
  decimals: number;
  reference: string;
  cluster: string;
}

export interface CheckoutFeeSponsor {
  /** Dedicated fee-payer address. Never the treasury or platform key. */
  feePayer: string;
  cluster: string;
  sponsor(input: { orderId: string; wallet: string; transaction: string; expect: CheckoutPaymentExpect }): Promise<{ signature: string }>;
}

export interface FeeSponsorOptions {
  keypair: Keypair;
  rpcUrl: string;
  cluster: string;
  /** Refuse to start if this matches the fee payer (treasury / platform / receiver). */
  forbiddenPayers?: string[];
  send?: (tx: Transaction) => Promise<string>;
}

/** CHECKOUT_FEE_SPONSOR=true (exact). Anything else keeps sponsorship off. */
export function checkoutFeeSponsorEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.CHECKOUT_FEE_SPONSOR ?? "").trim() === "true";
}

export function loadFeePayerKeypair(env: NodeJS.ProcessEnv = process.env): Keypair | undefined {
  const inline = env.CHECKOUT_FEE_PAYER_KEYPAIR?.trim();
  const path = env.CHECKOUT_FEE_PAYER_KEYPAIR_PATH?.trim();
  if (!inline && !path) return undefined;
  let bytes: number[];
  if (inline) {
    bytes = JSON.parse(inline) as number[];
  } else {
    bytes = JSON.parse(readFileSync(path!, "utf8")) as number[];
  }
  if (!Array.isArray(bytes) || bytes.length !== 64) throw new Error("CHECKOUT_FEE_PAYER_KEYPAIR must be a 64-byte JSON array");
  return Keypair.fromSecretKey(Uint8Array.from(bytes));
}

/**
 * Decode and check a buyer-signed checkout payment. The fee payer may only pay the network fee (and the treasury
 * USDC account rent on mainnet). Any other instruction, CloseAccount, or a transfer out of the sponsor is refused.
 */
export function assertSponsoredCheckoutTx(tx: Transaction, expect: CheckoutPaymentExpect, feePayer: string): void {
  const payer = new PublicKey(feePayer);
  const buyer = new PublicKey(expect.wallet);
  const mint = new PublicKey(expect.mint);
  const treasury = new PublicKey(expect.treasury);
  const reference = new PublicKey(expect.reference);
  if (!tx.feePayer || !tx.feePayer.equals(payer)) throw new ServiceError(400, "sponsor_wrong_payer", "This payment must use the checkout fee payer");
  if (payer.equals(buyer) || payer.equals(treasury)) throw new ServiceError(400, "sponsor_forbidden_payer", "The fee payer cannot be the buyer or the treasury");

  const buyerSigner = tx.signatures.find((s) => s.publicKey.equals(buyer));
  if (!buyerSigner?.signature) throw new ServiceError(400, "sponsor_unsigned", "The buyer must sign the payment");

  // Every extra signature costs the fee payer 5,000 lamports: exactly the fee payer and the buyer.
  if (tx.signatures.length !== 2) throw new ServiceError(400, "sponsor_bad_tx", "Sponsored checkout takes exactly two signers");
  assertPriorityFee(tx);

  const from = getAssociatedTokenAddressSync(mint, buyer);
  const to = getAssociatedTokenAddressSync(mint, treasury, true);
  const ixs = tx.instructions.filter((ix) => ix.programId.toBase58() !== COMPUTE_BUDGET);
  if (ixs.length < 1 || ixs.length > 2) throw new ServiceError(400, "sponsor_bad_tx", "Sponsored checkout may only create the treasury USDC account and transfer the quoted USDC");

  let transfer = ixs[ixs.length - 1]!;
  if (ixs.length === 2) {
    assertAtaCreate(ixs[0]!, { payer, treasury, mint, to });
  }
  assertTransferChecked(transfer, {
    from,
    mint,
    to,
    owner: buyer,
    amount: BigInt(expect.amountBaseUnits),
    decimals: expect.decimals,
    reference,
    feePayer: payer,
  });

  for (const ix of tx.instructions) {
    const pid = ix.programId.toBase58();
    if (pid !== TOKEN_PROGRAM && pid !== ATA_PROGRAM && pid !== COMPUTE_BUDGET) {
      throw new ServiceError(400, "sponsor_bad_tx", "Sponsored checkout cannot include other programs");
    }
    if (pid === TOKEN_PROGRAM && ix.data.length > 0 && ix.data[0] === 9) {
      throw new ServiceError(400, "sponsor_close_account", "Sponsored checkout cannot close token accounts");
    }
    for (const k of ix.keys) {
      if (k.pubkey.equals(payer) && k.isWritable && pid === TOKEN_PROGRAM) {
        throw new ServiceError(400, "sponsor_drain", "The fee payer cannot be a writable token account on this payment");
      }
    }
  }
}

/** Most the fee payer spends on priority fees per checkout. The web app asks for 10,000. */
export const MAX_SPONSORED_PRIORITY_LAMPORTS = 50_000n;
/** Solana's per-transaction ceiling: assumed when the transaction sets a price but no limit. */
const MAX_COMPUTE_UNITS = 1_400_000n;

/** The buyer chooses these numbers and the fee payer pays for them, so without a cap one payment could empty the key. */
function assertPriorityFee(tx: Transaction): void {
  let units: bigint | undefined;
  let price: bigint | undefined;
  for (const ix of tx.instructions) {
    if (ix.programId.toBase58() !== COMPUTE_BUDGET) continue;
    if (ix.keys.length === 0 && ix.data[0] === 2 && ix.data.length === 5 && units === undefined) units = BigInt(ix.data.readUInt32LE(1));
    else if (ix.keys.length === 0 && ix.data[0] === 3 && ix.data.length === 9 && price === undefined) price = ix.data.readBigUInt64LE(1);
    else throw new ServiceError(400, "sponsor_bad_tx", "Sponsored checkout may only set one compute limit and one compute price");
  }
  const lamports = ((units ?? MAX_COMPUTE_UNITS) * (price ?? 0n) + 999_999n) / 1_000_000n;
  if (lamports > MAX_SPONSORED_PRIORITY_LAMPORTS) throw new ServiceError(400, "sponsor_fee_too_high", "The network fee on this payment is too high to cover");
}

function assertAtaCreate(ix: Transaction["instructions"][number], want: { payer: PublicKey; treasury: PublicKey; mint: PublicKey; to: PublicKey }): void {
  if (ix.programId.toBase58() !== ATA_PROGRAM) throw new ServiceError(400, "sponsor_bad_tx", "The first extra instruction must create the treasury USDC account");
  if (ix.data.length < 1 || ix.data[0] !== 1) throw new ServiceError(400, "sponsor_bad_tx", "Treasury USDC account create must be idempotent");
  const keys = ix.keys.map((k) => k.pubkey.toBase58());
  if (keys[0] !== want.payer.toBase58()) throw new ServiceError(400, "sponsor_bad_tx", "The fee payer must fund the treasury USDC account rent");
  if (keys[1] !== want.to.toBase58() || keys[2] !== want.treasury.toBase58() || keys[3] !== want.mint.toBase58()) {
    throw new ServiceError(400, "sponsor_bad_tx", "The created account must be the treasury USDC account");
  }
}

function assertTransferChecked(
  ix: Transaction["instructions"][number],
  want: { from: PublicKey; mint: PublicKey; to: PublicKey; owner: PublicKey; amount: bigint; decimals: number; reference: PublicKey; feePayer: PublicKey },
): void {
  if (ix.programId.toBase58() !== TOKEN_PROGRAM) throw new ServiceError(400, "sponsor_bad_tx", "Checkout payment must be a USDC transferChecked");
  if (ix.data.length < 10 || ix.data[0] !== 12) throw new ServiceError(400, "sponsor_bad_tx", "Checkout payment must be a USDC transferChecked");
  const amount = ix.data.readBigUInt64LE(1);
  const decimals = ix.data[9];
  if (amount !== want.amount || decimals !== want.decimals) throw new ServiceError(400, "sponsor_wrong_amount", "The transfer amount must match the open quote");
  if (ix.keys.length < 5) throw new ServiceError(400, "sponsor_bad_tx", "Checkout payment must carry the order reference");
  if (!ix.keys[0]!.pubkey.equals(want.from) || !ix.keys[1]!.pubkey.equals(want.mint) || !ix.keys[2]!.pubkey.equals(want.to) || !ix.keys[3]!.pubkey.equals(want.owner)) {
    throw new ServiceError(400, "sponsor_bad_tx", "The transfer must move the buyer's USDC to the treasury");
  }
  if (!ix.keys[3]!.isSigner) throw new ServiceError(400, "sponsor_unsigned", "The buyer must authorise the USDC transfer");
  if (ix.keys[0]!.pubkey.equals(want.feePayer) || ix.keys[3]!.pubkey.equals(want.feePayer)) {
    throw new ServiceError(400, "sponsor_drain", "The fee payer cannot be the USDC source or owner");
  }
  const ref = ix.keys[ix.keys.length - 1]!;
  if (!ref.pubkey.equals(want.reference) || ref.isSigner || ref.isWritable) {
    throw new ServiceError(400, "sponsor_bad_tx", "The order reference must be attached read-only");
  }
}

export function decodeCheckoutTx(wire: string): Transaction {
  try {
    const buf = Buffer.from(wire, "base64");
    if (buf.length < 64 || buf.length > 1232) throw new Error("bad size");
    return Transaction.from(buf);
  } catch {
    throw new ServiceError(400, "sponsor_bad_tx", "The payment transaction could not be read");
  }
}

export class SolanaCheckoutFeeSponsor implements CheckoutFeeSponsor {
  readonly feePayer: string;
  readonly cluster: string;
  private readonly keypair: Keypair;
  private readonly send: (tx: Transaction) => Promise<string>;

  constructor(o: FeeSponsorOptions) {
    this.keypair = o.keypair;
    this.feePayer = o.keypair.publicKey.toBase58();
    this.cluster = o.cluster;
    for (const bad of o.forbiddenPayers ?? []) {
      if (bad && bad === this.feePayer) throw new Error("CHECKOUT_FEE_PAYER cannot be the treasury, receiver, or platform key");
    }
    if (o.send) this.send = o.send;
    else {
      const conn = new Connection(o.rpcUrl, "confirmed");
      this.send = async (tx) => conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: "confirmed" });
    }
  }

  async sponsor(input: { orderId: string; wallet: string; transaction: string; expect: CheckoutPaymentExpect }): Promise<{ signature: string }> {
    if (input.expect.wallet !== input.wallet) throw new ServiceError(403, "not_owner", "This order belongs to another wallet");
    if (input.expect.cluster !== this.cluster && !(this.cluster.startsWith("mainnet") && input.expect.cluster.startsWith("mainnet"))) {
      throw new ServiceError(400, "sponsor_wrong_cluster", "This fee payer is not configured for the checkout cluster");
    }
    const tx = decodeCheckoutTx(input.transaction);
    assertSponsoredCheckoutTx(tx, input.expect, this.feePayer);
    tx.partialSign(this.keypair);
    try {
      return { signature: await this.send(tx) };
    } catch (e) {
      // Preflight said no, so nothing was sent: a 4xx lets the buyer try again. Anything else stays a 5xx, which the web app treats as unclear.
      const msg = e instanceof Error ? e.message : "";
      if (e instanceof SendTransactionError && /simulation failed/i.test(msg) && !/already been processed/i.test(msg)) {
        throw new ServiceError(409, "sponsor_rejected", "Solana rejected the payment before it was sent, so nothing was charged. Please try again.");
      }
      throw e;
    }
  }
}
