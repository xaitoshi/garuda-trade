import { PublicKey } from "@solana/web3.js";
import { usePoll } from "./hooks";
import { mainnetConnection, readUsdcBalance } from "./pay";

/** Circle's USDC on Solana mainnet, the only coin checkout takes. */
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/** USDC in the wallet, in dollars, refreshed so an incoming transfer shows up by itself. Undefined until it is known: trouble is never shown as $0. */
export function useUsdcBalance(address: string | null | undefined): { usd: number | undefined; failed: boolean; reload: () => Promise<void> } {
  const q = usePoll(
    async () => Number(await readUsdcBalance(mainnetConnection(), new PublicKey(USDC_MINT), new PublicKey(address!))) / 1e6,
    10_000,
    `usdc-${address}`,
    Boolean(address),
  );
  return { usd: address ? q.data : undefined, failed: q.data === undefined && Boolean(q.error), reload: q.reload };
}
