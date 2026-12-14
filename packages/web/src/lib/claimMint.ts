import { Transaction, type Connection } from "@solana/web3.js";
import { api, ApiError, errorText } from "./api";
import { BROWSER_CONFIRM_TIMEOUT_MS, isMainnet, mainnetConnection, waitForSignature } from "./pay";
import type { PaySigner } from "./session";
import type { ChallengeState, TierId } from "./types";

/**
 * Free Squire claim with the knight (docs/prd/claim-knight-mint.md): the server builds the knight mint, the user's wallet signs
 * and sends it (paying the Solana network fee and the asset rent, $0 USDC), then the server opens the account once the knight is
 * onchain. Without knights (dev, stub) prepare opens the account directly.
 */
export type ClaimPrepare =
  | { status: "sign"; challengeId: string; asset: string; transaction: string; blockhash: string; lastValidBlockHeight: number; expiresAt: number; cluster: string }
  | { status: "minted"; challengeId: string; asset: string }
  | { status: "opened"; state: ChallengeState; replayed: boolean };

export interface ClaimConfirm {
  state: ChallengeState;
  replayed: boolean;
  asset: string;
}

export type ClaimStep = "prepare" | "wallet" | "minting";
export const CLAIM_STEP_TEXT: Record<ClaimStep, string> = {
  prepare: "Preparing your knight...",
  wallet: "Approve in your wallet...",
  minting: "Minting your knight...",
};

export interface ClaimContext {
  signer: PaySigner;
  /** Devnet connection from the wallet adapter. Mainnet uses Garuda's RPC proxy. */
  connection: Connection;
  /** Confirm polling: tries x waitMs. Default about 2 minutes. */
  tries?: number;
  waitMs?: number;
}

export interface ClaimResult {
  state: ChallengeState;
  /** Set when a knight was minted in this claim. */
  asset?: string;
  cluster?: string;
  signature?: string;
}

/** Shown when the knight was sent but the server has not seen it yet. Never tells the user to claim again. */
export const CLAIM_STILL_PROCESSING = "Your knight was sent but is still minting. Refresh in a minute or look in Barracks. Do not claim again.";

export const base64Bytes = (b64: string): Uint8Array => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/** A readable reason when the wallet did not send the claim transaction. */
export function claimSendError(e: unknown): string {
  const msg = errorText(e);
  if (/reject|declin|denied|cancel/i.test(msg)) return "You declined the transaction in your wallet.";
  if (/insufficient|lamports|not enough sol|debit an account|no record of a prior credit/i.test(msg)) return "This wallet needs a little SOL to pay the network fee and the knight's rent.";
  return msg;
}

export async function claimWithKnight(code: string, knight: string | undefined, tier: TierId | undefined, ctx: ClaimContext, onStep?: (s: ClaimStep) => void): Promise<ClaimResult> {
  onStep?.("prepare");
  const p = await api.prepareClaim(code, knight, tier);
  if (p.status === "opened") return { state: p.state };
  let signature: string | undefined;
  let cluster: string | undefined;
  if (p.status === "sign") {
    cluster = p.cluster;
    const payer = ctx.signer.publicKey;
    if (!payer || !ctx.signer.send) throw new Error("Connect a wallet to claim");
    const tx = Transaction.from(base64Bytes(p.transaction));
    if (!tx.feePayer || !tx.feePayer.equals(payer)) throw new Error("This claim was prepared for another wallet. Sign in again and retry.");
    const conn = isMainnet(p) ? mainnetConnection() : ctx.connection;
    onStep?.("wallet");
    try {
      signature = await ctx.signer.send(tx, conn, p.cluster);
    } catch (e) {
      throw new Error(claimSendError(e));
    }
    onStep?.("minting");
    await waitForSignature(conn, signature, BROWSER_CONFIRM_TIMEOUT_MS);
  } else {
    onStep?.("minting");
  }
  const out = await confirmClaimMint(code, ctx.tries ?? 60, ctx.waitMs ?? 2000);
  return { state: out.state, asset: out.asset, cluster, signature };
}

/** Poll /claim/confirm while the knight is not visible yet (409 mint_not_found) or the server hiccups (5xx). */
export async function confirmClaimMint(code: string, tries = 60, waitMs = 2000): Promise<ClaimConfirm> {
  for (let i = 0; i < tries; i++) {
    try {
      return await api.confirmClaim(code);
    } catch (e) {
      const retry = e instanceof ApiError && (e.code === "mint_not_found" || e.status >= 500 || e.status === 429);
      if (!retry) throw e;
    }
    if (i < tries - 1) await new Promise((r) => setTimeout(r, waitMs));
  }
  throw new Error(CLAIM_STILL_PROCESSING);
}
