import { findAssociatedTokenPda, mplToolbox } from "@metaplex-foundation/mpl-toolbox";
import { publicKey } from "@metaplex-foundation/umi";
import { createUmi } from "@metaplex-foundation/umi-bundle-defaults";
import { MAINNET_GENESIS_HASH, MAINNET_USDC_MINT } from "./early-access.js";
import type { JsonRpc } from "./rpc.js";
import { USDC_DECIMALS } from "./types.js";
import { verifyUsdcPayment, type RefundInput, type UsdcChain, type VerifyPaymentInput, type VerifyPaymentResult } from "./usdc.js";

/**
 * Squire launch checkout on Solana MAINNET (real USDC). Receive-only: the server never holds the receiver's key, so it
 * cannot move funds. It only reads finalized transactions and checks that the right USDC landed in the receiver's
 * associated token account. Refunds are manual (an admin sends them from the receiver wallet).
 *
 * Off unless CHECKOUT_MAINNET=true (exact). The RPC must report mainnet's genesis hash.
 */
export class ManualRefundRequired extends Error {
  constructor() {
    super("manual_refund_required: mainnet checkout is receive-only, refunds are sent by hand from the receiver wallet");
    this.name = "ManualRefundRequired";
  }
}

const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Associated token account of `owner` for `mint` (pure derivation, no network). */
export function associatedTokenAddress(owner: string, mint: string): string {
  const umi = createUmi("http://127.0.0.1:1").use(mplToolbox());
  return findAssociatedTokenPda(umi, { mint: publicKey(mint), owner: publicKey(owner) })[0].toString();
}

export interface MainnetUsdcOptions {
  rpc: JsonRpc;
  /** GARUDA_PAYMENT_RECEIVER: the wallet whose USDC associated token account receives the fees. */
  receiver: string;
  /** Defaults to Circle USDC on mainnet. Tests may pass another mint. */
  mint?: string;
}

export class MainnetUsdcReceiver implements UsdcChain {
  readonly mint: string;
  readonly treasury: string;
  readonly decimals = USDC_DECIMALS;
  readonly receiverTokenAccount: string;
  readonly cluster = "mainnet-beta" as const;

  constructor(private readonly o: MainnetUsdcOptions) {
    if (!ADDR.test(o.receiver)) throw new Error("GARUDA_PAYMENT_RECEIVER is not a valid Solana address");
    this.mint = o.mint ?? MAINNET_USDC_MINT;
    this.treasury = o.receiver;
    this.receiverTokenAccount = associatedTokenAddress(o.receiver, this.mint);
  }

  /** Mint, receiver's associated token account, amount >= fee, payer signed, reference present, FINALIZED only. */
  verifyPayment(i: VerifyPaymentInput): Promise<VerifyPaymentResult> {
    return verifyUsdcPayment(this.o.rpc, { mint: this.mint, treasury: this.treasury, treasuryTokenAccount: this.receiverTokenAccount, commitment: "finalized" }, i);
  }

  /** Finalized, successful transactions that carry an order's reference key (newest first). */
  async findSignatures(reference: string): Promise<string[]> {
    const rows = (await this.o.rpc.call("getSignaturesForAddress", [reference, { limit: 10, commitment: "finalized" }])) as { signature: string; err: unknown }[] | null;
    return (rows ?? []).filter((r) => !r.err).map((r) => r.signature);
  }

  async latestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }> {
    const r = (await this.o.rpc.call("getLatestBlockhash", [{ commitment: "confirmed" }])) as { value: { blockhash: string; lastValidBlockHeight: number } };
    return r.value;
  }

  async refund(_i: RefundInput): Promise<{ signature: string; alreadyRefunded: boolean }> {
    throw new ManualRefundRequired();
  }
}

/** Refuse to start unless the RPC really is mainnet. */
export async function assertMainnetCluster(rpc: JsonRpc): Promise<void> {
  const h = (await rpc.call("getGenesisHash", [])) as string;
  if (h !== MAINNET_GENESIS_HASH) throw new Error(`checkout RPC is not Solana mainnet (genesis ${h}); refusing to start mainnet checkout`);
}

export interface MainnetCheckoutEnv {
  CHECKOUT_MAINNET?: string;
  GARUDA_PAYMENT_RECEIVER?: string;
  CHECKOUT_RPC_URL?: string;
  GARUDA_CHAIN?: string;
}

export type MainnetCheckoutConfig = { on: false; reason: string } | { on: true; receiver: string; rpcUrl: string; publicRpc: boolean };

/** CHECKOUT_MAINNET=true (exact) + a valid GARUDA_PAYMENT_RECEIVER. Anything else keeps it off, with the reason. */
export function mainnetCheckoutConfig(env: MainnetCheckoutEnv): MainnetCheckoutConfig {
  if ((env.CHECKOUT_MAINNET ?? "").trim() !== "true") return { on: false, reason: "CHECKOUT_MAINNET is not true" };
  const chain = (env.GARUDA_CHAIN ?? "").trim().toLowerCase();
  if (chain && !["off", "false", "0"].includes(chain)) return { on: false, reason: "GARUDA_CHAIN devnet checkout is on: run one checkout at a time" };
  const receiver = (env.GARUDA_PAYMENT_RECEIVER ?? "").trim();
  if (!receiver) return { on: false, reason: "GARUDA_PAYMENT_RECEIVER is not set" };
  if (!ADDR.test(receiver)) return { on: false, reason: "GARUDA_PAYMENT_RECEIVER is not a valid Solana address" };
  const custom = (env.CHECKOUT_RPC_URL ?? "").trim();
  return { on: true, receiver, rpcUrl: custom || "https://api.mainnet-beta.solana.com", publicRpc: !custom };
}
