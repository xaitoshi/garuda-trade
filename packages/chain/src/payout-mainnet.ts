import { MAINNET_USDC_MINT } from "./early-access.js";

/**
 * Automated Solana mainnet USDC payouts. Separate from GARUDA_CHAIN (that switch stays devnet-only).
 * Off unless GARUDA_PAYOUT_MAINNET=true (exact). When the flag is on, a bad setting throws so the
 * server refuses to start rather than leaving payouts half-configured.
 */
const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const CHAIN_OFF = new Set(["", "off", "false", "0"]);
const MIN_ADMIN_TOKEN = 24;

export interface MainnetPayoutEnv {
  GARUDA_PAYOUT_MAINNET?: string;
  /** Mainnet RPC. Falls back to CHECKOUT_RPC_URL. */
  GARUDA_PAYOUT_RPC_URL?: string;
  /** Defaults to Circle USDC on mainnet. */
  GARUDA_PAYOUT_USDC_MINT?: string;
  /** Dedicated payout treasury keypair file. Mode 0600. Never commit it. */
  GARUDA_PAYOUT_KEYPAIR_PATH?: string;
  GARUDA_CHAIN?: string;
  GARUDA_ADMIN_TOKEN?: string;
  CHECKOUT_RPC_URL?: string;
}

export type MainnetPayoutConfig =
  | { on: false; reason: string }
  | { on: true; rpcUrl: string; mint: string; keypairPath: string };

/**
 * GARUDA_PAYOUT_MAINNET=true (exact) plus admin token, keypair path, and RPC.
 * Unset / any other flag value: off. Flag on with a missing or conflicting setting: throws.
 */
export function mainnetPayoutConfig(env: MainnetPayoutEnv): MainnetPayoutConfig {
  if ((env.GARUDA_PAYOUT_MAINNET ?? "").trim() !== "true") {
    return { on: false, reason: "GARUDA_PAYOUT_MAINNET is not true" };
  }
  const chain = (env.GARUDA_CHAIN ?? "").trim().toLowerCase();
  if (!CHAIN_OFF.has(chain)) {
    throw new Error("GARUDA_PAYOUT_MAINNET=true cannot run while GARUDA_CHAIN is on (leave GARUDA_CHAIN=off)");
  }
  const token = (env.GARUDA_ADMIN_TOKEN ?? "").trim();
  if (!token) throw new Error("GARUDA_ADMIN_TOKEN is required when GARUDA_PAYOUT_MAINNET=true so payouts cannot sit in pending_approval");
  if (token.length < MIN_ADMIN_TOKEN) throw new Error(`GARUDA_ADMIN_TOKEN must be at least ${MIN_ADMIN_TOKEN} characters`);
  const keypairPath = (env.GARUDA_PAYOUT_KEYPAIR_PATH ?? "").trim();
  if (!keypairPath) throw new Error("GARUDA_PAYOUT_KEYPAIR_PATH is required when GARUDA_PAYOUT_MAINNET=true");
  const rpcUrl = (env.GARUDA_PAYOUT_RPC_URL ?? "").trim() || (env.CHECKOUT_RPC_URL ?? "").trim();
  if (!rpcUrl) throw new Error("GARUDA_PAYOUT_RPC_URL or CHECKOUT_RPC_URL is required when GARUDA_PAYOUT_MAINNET=true");
  const mint = (env.GARUDA_PAYOUT_USDC_MINT ?? "").trim() || MAINNET_USDC_MINT;
  if (!ADDR.test(mint)) throw new Error("GARUDA_PAYOUT_USDC_MINT is not a valid Solana address");
  return { on: true, rpcUrl, mint, keypairPath };
}

/** Mainnet payouts never auto-approve: every request waits for an admin. */
export const MAINNET_PAYOUT_AUTO_MAX_USD = 0;
