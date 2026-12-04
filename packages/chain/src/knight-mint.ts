/**
 * Mainnet knight minting for Squire checkout. Separate from GARUDA_CHAIN (that switch stays devnet-only).
 * Off unless KNIGHT_MINT_ENABLED=true (exact). A bad or partial setting stays off.
 */
const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export interface KnightMintEnv {
  KNIGHT_MINT_ENABLED?: string;
  /** Solana CLI keypair file (64-byte JSON array). Mode 0600. Never commit it. */
  KNIGHT_MINT_KEYPAIR_PATH?: string;
  /** Metaplex Core collection address (the mint key is its update authority). */
  KNIGHT_COLLECTION?: string;
  /** Mainnet RPC. Falls back to CHECKOUT_RPC_URL. */
  KNIGHT_MINT_RPC_URL?: string;
  CHECKOUT_RPC_URL?: string;
}

export type KnightMintConfig =
  | { on: false; reason: string }
  | { on: true; rpcUrl: string; keypairPath: string; collection: string };

/** KNIGHT_MINT_ENABLED=true (exact) plus a keypair path, a collection address, and an RPC. Anything else stays off. */
export function knightMintConfig(env: KnightMintEnv): KnightMintConfig {
  if ((env.KNIGHT_MINT_ENABLED ?? "").trim() !== "true") return { on: false, reason: "KNIGHT_MINT_ENABLED is not true" };
  const keypairPath = (env.KNIGHT_MINT_KEYPAIR_PATH ?? "").trim();
  if (!keypairPath) return { on: false, reason: "KNIGHT_MINT_KEYPAIR_PATH is not set" };
  const collection = (env.KNIGHT_COLLECTION ?? "").trim();
  if (!ADDR.test(collection)) return { on: false, reason: "KNIGHT_COLLECTION is not a valid Solana address" };
  const rpcUrl = (env.KNIGHT_MINT_RPC_URL ?? "").trim() || (env.CHECKOUT_RPC_URL ?? "").trim();
  if (!rpcUrl) return { on: false, reason: "KNIGHT_MINT_RPC_URL and CHECKOUT_RPC_URL are both unset" };
  return { on: true, rpcUrl, keypairPath, collection };
}

/** The collection CLI sends a transaction only with --yes, and never when --dry-run is also present. */
export function knightCollectionWillSend(argv: readonly string[]): boolean {
  return argv.includes("--yes") && !argv.includes("--dry-run");
}

/** The backfill CLI mints only with --yes, and never when --dry-run is also present. Default is dry-run. */
export function knightBackfillWillMint(argv: readonly string[]): boolean {
  return argv.includes("--yes") && !argv.includes("--dry-run");
}
