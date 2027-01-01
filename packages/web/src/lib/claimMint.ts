import { ComputeBudgetProgram, Transaction, type Connection } from "@solana/web3.js";
import { api, ApiError, errorText } from "./api";
import { codeErrorText, isWalletAlreadyClaimed } from "./claimCode";
import type { PaySigner } from "./session";
import type { ChallengeState, TierId } from "./types";

/**
 * Free Squire claim with the knight (docs/prd/claim-knight-mint.md, docs/prd/claim-user-signs-first.md): the server builds the
 * knight mint UNSIGNED, the user's wallet signs it first (sign only, the user pays the network fee and the asset rent, $0 USDC),
 * then the server checks it, adds its own signatures, sends it and opens the account. Without knights (dev, stub) prepare
 * opens the account directly.
 */
export type ClaimPrepare =
  | { status: "sign"; challengeId: string; asset: string; transaction: string; ticket: string; blockhash: string; lastValidBlockHeight: number; expiresAt: number; cluster: string }
  | { status: "minted"; challengeId: string; asset: string }
  | { status: "opened"; state: ChallengeState; replayed: boolean };

export interface ClaimConfirm {
  state: ChallengeState;
  replayed: boolean;
  asset: string;
}

export interface ClaimSubmit extends ClaimConfirm {
  /** Base58 signature of the mint the server sent. Absent when the knight had already landed. */
  signature?: string;
}

export type ClaimStep = "prepare" | "wallet" | "retry" | "minting";
export const CLAIM_STEP_TEXT: Record<ClaimStep, string> = {
  prepare: "Preparing your knight...",
  wallet: "Approve in your wallet...",
  retry: "That took a little long. Approve once more in your wallet...",
  minting: "Minting your knight...",
};

export interface ClaimContext {
  signer: PaySigner;
  /** Devnet connection from the wallet adapter. Mainnet uses Garuda's RPC proxy. Kept for callers; the server sends now. */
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
export const CLAIM_STILL_PROCESSING = "Your knight was sent but is still minting. Refresh in a minute or look in Accounts. Do not claim again.";

/** Plain fallback when a claim fails and there is no specific reason. */
export const CLAIM_FAILED_FALLBACK = "The claim could not be completed. Try again.";

/** Pay-step line when the wallet cannot cover the network fee and knight rent. */
export const CLAIM_LOW_SOL = "This wallet does not have enough SOL to cover gas fees.";

export const base64Bytes = (b64: string): Uint8Array => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const bytesBase64 = (bytes: Uint8Array): string => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};

const solText = (lamports: number) => (lamports / 1e9).toFixed(4).replace(/0+$/, "").replace(/\.$/, "");

/** Low-SOL line for the Pay step. Includes the approximate amount when the API sent `needLamports`. */
export function lowSolClaimText(needLamports?: number): string {
  if (typeof needLamports === "number" && Number.isFinite(needLamports) && needLamports > 0) {
    return `${CLAIM_LOW_SOL} It needs about ${solText(needLamports)} SOL.`;
  }
  return `${CLAIM_LOW_SOL}`;
}

function needLamportsOf(e: ApiError): number | undefined {
  const d = e.detail;
  if (d && typeof d === "object" && "needLamports" in d) {
    const n = (d as { needLamports: unknown }).needLamports;
    if (typeof n === "number" && Number.isFinite(n) && n > 0) return n;
  }
  const m = /about\s+([0-9]*\.?[0-9]+)\s+SOL/i.exec(e.message);
  if (!m) return undefined;
  const sol = Number(m[1]);
  return Number.isFinite(sol) && sol > 0 ? Math.round(sol * 1e9) : undefined;
}

const CODE_CLAIM_CODES = new Set([
  "code_required",
  "code_not_found",
  "code_expired",
  "code_revoked",
  "code_already_redeemed",
  "code_exhausted",
  "code_squire_only",
  "code_is_free_squire",
  "wallet_already_claimed",
  "wallet_required",
  "unauthorized",
  "rate_limited",
  "not_found",
]);

/** A readable reason when the wallet did not sign the claim transaction. */
export function claimSendError(e: unknown): string {
  const msg = errorText(e);
  if (/reject|declin|denied|cancel/i.test(msg)) return "You declined the transaction in your wallet.";
  if (/insufficient|lamports|not enough sol|debit an account|no record of a prior credit/i.test(msg)) return CLAIM_LOW_SOL;
  return msg.trim() || CLAIM_FAILED_FALLBACK;
}

/** Pay-step message for a failed free Squire claim. Never returns an empty string. */
export function claimErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "insufficient_sol") return lowSolClaimText(needLamportsOf(e));
    if (isWalletAlreadyClaimed(e) || (e.reason && CODE_CLAIM_CODES.has(e.code)) || CODE_CLAIM_CODES.has(e.code) || e.status === 429 || e.status === 401) {
      return codeErrorText(e);
    }
    if (e.code === "network") return e.message.trim() || "Cannot reach the Garuda API";
    if (e.code === "invalid_request" || e.code === "internal_error") return CLAIM_FAILED_FALLBACK;
    const msg = e.message.trim();
    if (!msg || msg === e.code) return CLAIM_FAILED_FALLBACK;
    return msg;
  }
  if (e instanceof Error) {
    const mapped = claimSendError(e);
    return mapped.trim() || CLAIM_FAILED_FALLBACK;
  }
  return CLAIM_FAILED_FALLBACK;
}

function unexpectedPrepare(p: unknown): boolean {
  if (!p || typeof p !== "object") return true;
  const status = (p as { status?: unknown }).status;
  if (status === "opened") return !(p as { state?: unknown }).state;
  if (status === "minted") return typeof (p as { asset?: unknown }).asset !== "string";
  if (status === "sign") {
    const s = p as { transaction?: unknown; ticket?: unknown };
    return typeof s.transaction !== "string" || !s.transaction || typeof s.ticket !== "string" || !s.ticket;
  }
  return true;
}

/** Times a stale transaction (the user took longer than about a minute in the wallet) is rebuilt and signed again. */
export const CLAIM_SIGN_RETRIES = 2;

/**
 * Core create fits well under this. The price is what the user pays per compute unit (microlamports), a small priority fee
 * so the mint still lands when the network is busy. Wallets that add a fee only when the transaction has none then leave
 * it alone; a wallet that replaces the price is still accepted (docs/prd/claim-mismatch-fix.md).
 */
const CLAIM_COMPUTE_UNIT_LIMIT = 400_000;
const CLAIM_COMPUTE_UNIT_PRICE = 50_000;

function ensureClaimBudget(tx: Transaction): void {
  const budget = ComputeBudgetProgram.programId;
  const ops = new Set(tx.instructions.filter((ix) => ix.programId.equals(budget) && ix.data.length > 0).map((ix) => ix.data[0]));
  const add = [];
  if (!ops.has(2)) add.push(ComputeBudgetProgram.setComputeUnitLimit({ units: CLAIM_COMPUTE_UNIT_LIMIT }));
  if (!ops.has(3)) add.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: CLAIM_COMPUTE_UNIT_PRICE }));
  if (add.length) tx.instructions = [...add, ...tx.instructions];
}

export async function claimWithKnight(code: string, knight: string | undefined, tier: TierId | undefined, ctx: ClaimContext, onStep?: (s: ClaimStep) => void): Promise<ClaimResult> {
  for (let attempt = 0; ; attempt++) {
    if (attempt === 0) onStep?.("prepare");
    const p = await api.prepareClaim(code, knight, tier);
    if (unexpectedPrepare(p)) throw new Error(CLAIM_FAILED_FALLBACK);
    if (p.status === "opened") return { state: p.state };
    if (p.status === "minted") {
      onStep?.("minting");
      const out = await confirmClaimMint(code, ctx.tries ?? 60, ctx.waitMs ?? 2000);
      return { state: out.state, asset: out.asset };
    }
    const payer = ctx.signer.publicKey;
    if (!payer || !ctx.signer.sign) throw new Error(payer ? "This wallet cannot sign transactions. Try Phantom, Solflare or Backpack." : "Connect a wallet to claim");
    let tx: Transaction;
    try {
      tx = Transaction.from(base64Bytes(p.transaction));
    } catch {
      throw new Error(CLAIM_FAILED_FALLBACK);
    }
    if (!tx.feePayer || !tx.feePayer.equals(payer)) throw new Error("This claim was prepared for another wallet. Sign in again and retry.");
    ensureClaimBudget(tx);
    onStep?.(attempt === 0 ? "wallet" : "retry");
    let signed: Transaction;
    try {
      // Sign only: the wallet signs first and never sends. The server adds its signatures and sends.
      signed = await ctx.signer.sign(tx, p.cluster);
    } catch (e) {
      throw new Error(claimSendError(e));
    }
    onStep?.("minting");
    const wire = bytesBase64(new Uint8Array(signed.serialize({ requireAllSignatures: false, verifySignatures: false })));
    try {
      const out = await api.submitClaim(code, wire, p.ticket);
      return { state: out.state, asset: out.asset, cluster: p.cluster, ...(out.signature ? { signature: out.signature } : {}) };
    } catch (e) {
      if (e instanceof ApiError && (e.code === "blockhash_expired" || e.code === "hold_expired") && attempt < CLAIM_SIGN_RETRIES) continue;
      // Sent but not confirmed yet (or the reply was lost): the knight may still land. Poll confirm, never claim twice.
      if (e instanceof ApiError && (e.code === "not_confirmed" || e.code === "timeout" || e.status === 504)) {
        const out = await confirmClaimMint(code, ctx.tries ?? 60, ctx.waitMs ?? 2000);
        return { state: out.state, asset: out.asset, cluster: p.cluster };
      }
      if (e instanceof ApiError && e.code === "message_mismatch") throw new Error("Your wallet changed the claim transaction, so it could not be used. Try again, or use Phantom, Solflare or Backpack.");
      throw e;
    }
  }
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
