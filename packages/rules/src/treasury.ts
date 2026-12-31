/**
 * Published Garuda treasury. The vault address lives here and nowhere else.
 * /verify, /stats, and the API balance read import this module.
 */

export const TREASURY_VAULT = "7QKjTW92diaNkjLmrUmMsZfrQJdxsoTEUUg6DYvXqZYd";

export const TREASURY = {
  label: "Garuda treasury",
  kind: "2-of-3 Squads multisig on Solana",
  address: TREASURY_VAULT,
  explorerUrl: `https://solscan.io/account/${TREASURY_VAULT}`,
} as const;

/** Circle USDC on Solana mainnet. Used only to read the vault token account. */
export const TREASURY_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/** Public mainnet RPC. Read-only. No signer, no transaction. */
export const TREASURY_RPC = "https://api.mainnet-beta.solana.com";
