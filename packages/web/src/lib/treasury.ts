/**
 * Browser helpers for the published treasury. The vault address itself lives in @garuda/rules.
 */
export { TREASURY, TREASURY_RPC, TREASURY_USDC_MINT, TREASURY_VAULT } from "@garuda/rules";

export function formatTreasuryUsdc(n: number): string {
  return `${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDC`;
}

export function formatTreasurySol(n: number): string {
  const digits = n >= 1 ? 4 : 6;
  return `${n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: digits })} SOL`;
}
