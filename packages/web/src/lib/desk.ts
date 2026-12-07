import bs58 from "bs58";

export type DeskWalletKind = "browser" | "ready" | "missing";

export interface MiniappSigner {
  publicKey?: { toString(): string } | string;
  /** Farcaster's provider returns the address from connect. The wallet-adapter shape already has publicKey. */
  request?: (req: { method: "connect" }) => Promise<{ publicKey: string }>;
  signMessage: (message: Uint8Array | string) => Promise<Uint8Array | { signature: string | Uint8Array } | string>;
}

export interface SolanaProbe {
  inMiniApp: () => Promise<boolean>;
  /** The Farcaster provider and test doubles do not share one signMessage signature, so this stays unknown. */
  getSolanaProvider: () => Promise<unknown>;
}

/** Screenshot and test seam. Production never sets this. */
export function readDeskWalletOverride(): DeskWalletKind | null {
  const v = (globalThis as { __GARUDA_DESK_WALLET__?: string }).__GARUDA_DESK_WALLET__;
  return v === "browser" || v === "ready" || v === "missing" ? v : null;
}

/**
 * Outside a Farcaster client the desk uses the normal browser session.
 * Inside one, a Solana provider that can signMessage is required. Otherwise the desk shows the fallback and does not post.
 */
export async function tradingWalletStatus(probe: SolanaProbe): Promise<DeskWalletKind> {
  const forced = readDeskWalletOverride();
  if (forced) return forced;
  try {
    if (!(await probe.inMiniApp())) return "browser";
  } catch {
    return "browser";
  }
  try {
    const p = await probe.getSolanaProvider();
    if (!p || typeof p !== "object" || typeof (p as { signMessage?: unknown }).signMessage !== "function") return "missing";
    return "ready";
  } catch {
    return "missing";
  }
}

export interface NonceClient {
  nonce: (wallet: string) => Promise<{ nonce: string; message: string }>;
  verify: (wallet: string, nonce: string, signature: string) => Promise<{ token: string; wallet: string; expiresAt: number }>;
}

function signatureToBase58(signed: Uint8Array | { signature: string | Uint8Array } | string): string {
  if (typeof signed === "string") return signed;
  if (signed instanceof Uint8Array) return bs58.encode(signed);
  return typeof signed.signature === "string" ? signed.signature : bs58.encode(signed.signature);
}

/** Option A: the Farcaster Solana wallet signs the existing nonce. The bearer is the same session the site already uses. */
export async function signInWithSolanaProvider(provider: MiniappSigner, client: NonceClient) {
  let wallet = !provider.publicKey ? "" : typeof provider.publicKey === "string" ? provider.publicKey : provider.publicKey.toString();
  if (!wallet && provider.request) wallet = (await provider.request({ method: "connect" })).publicKey;
  if (!wallet) throw new Error("This Farcaster app has no Solana wallet.");
  const { nonce, message } = await client.nonce(wallet);
  const signed = await provider.signMessage(message);
  return client.verify(wallet, nonce, signatureToBase58(signed));
}

export const GARUDA_TERMINAL = "https://garuda.markets/terminal";

export function fundedTerminalUrl(id: string) {
  return `https://garuda.markets/terminal/${id}`;
}

/** Both flags have to be on before the desk posts. The web flag is the build; the API flag is /health. */
export function deskOrdersAllowed(webFlag: boolean, apiFlag: boolean) {
  return webFlag && apiFlag;
}

/** Cast a listed close. The caller only shows the button when listing.listed is true. */
export async function castClose(fillId: string, origin = globalThis.location?.origin ?? "https://garuda.markets") {
  const url = `${origin}/m/trade/${fillId}`;
  const { sdk } = await import("@farcaster/miniapp-sdk");
  const compose = (sdk.actions as { composeCast?: (a: { text: string; embeds?: string[] }) => Promise<unknown> }).composeCast;
  if (!compose) return;
  await compose({ text: "Closed on Garuda.", embeds: [url] });
}
