/** Garuda M3/M4 run on Solana DEVNET only. Everything that talks to an RPC goes through this guard. */
export const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

/** Circle's published devnet USDC mint. A Garuda test mint from `pnpm chain:setup` is a different address. */
export const CIRCLE_DEVNET_USDC_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
export const DEVNET_SOL_FAUCET = "https://faucet.solana.com";
export const CIRCLE_DEVNET_USDC_FAUCET = "https://faucet.circle.com";

const MAINNET_HINTS = ["mainnet", "api.mainnet-beta", "solana-mainnet", "mainnet.helius", "mainnet.rpcpool"];

export class MainnetRefusedError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "MainnetRefusedError";
  }
}

/** Cheap synchronous check on the URL: refuse anything that looks like mainnet. */
export function assertDevnetUrl(url: string): void {
  const u = url.toLowerCase();
  if (MAINNET_HINTS.some((h) => u.includes(h))) throw new MainnetRefusedError(`Refusing RPC endpoint ${url}: Garuda chain code is devnet only`);
}

/** Authoritative check: the endpoint's genesis hash must be devnet's. Call once at startup. */
export async function assertDevnetCluster(rpc: { call(method: string, params?: unknown[]): Promise<unknown> }): Promise<void> {
  const h = (await rpc.call("getGenesisHash", [])) as string;
  if (h !== DEVNET_GENESIS_HASH) throw new MainnetRefusedError(`RPC genesis hash ${h} is not devnet (${DEVNET_GENESIS_HASH}); refusing to run`);
}

export type ChainMode = { on: false } | { on: true; rpcUrl: string; /** Loopback validator dry run. The genesis check is skipped. Mainnet URLs are still refused. */ skipGenesis: boolean };

const CHAIN_OFF = new Set(["", "off", "false", "0"]);

/**
 * Decide whether USDC checkout and knight minting may start.
 * Unset / off: chain stays off (no checkout).
 * `devnet`: on, and only after the RPC URL passes the mainnet-string check. The caller must then check the genesis hash
 * unless `skipGenesis` (explicit local validator on loopback).
 * Anything else, including `mainnet`, refuses to start. There is no mainnet chain mode.
 */
export function resolveChainMode(env: { GARUDA_CHAIN?: string; GARUDA_SOLANA_RPC_URL?: string; GARUDA_CHAIN_ALLOW_LOCAL?: string }): ChainMode {
  const raw = (env.GARUDA_CHAIN ?? "").trim();
  const chain = raw.toLowerCase();
  if (CHAIN_OFF.has(chain)) return { on: false };
  if (chain !== "devnet") {
    throw new MainnetRefusedError(`GARUDA_CHAIN=${raw} is refused. USDC checkout and knight minting run on Solana devnet only. Leave GARUDA_CHAIN unset to run without checkout.`);
  }
  const rpcUrl = (env.GARUDA_SOLANA_RPC_URL ?? "").trim() || "https://api.devnet.solana.com";
  assertDevnetUrl(rpcUrl);
  const loopback = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(rpcUrl);
  const skipGenesis = env.GARUDA_CHAIN_ALLOW_LOCAL === "1" && loopback;
  return { on: true, rpcUrl, skipGenesis };
}
