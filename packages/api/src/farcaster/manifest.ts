/**
 * The Farcaster account that owns this mini app and hosts the Garuda channel.
 * The signed manifest is hosted by Farcaster. This repo does not publish one.
 */
export const FARCASTER_OWNER = {
  username: "xaitoshi",
  fid: 1490687,
  domain: "garuda.markets",
} as const;

/** Anthony's hosted manifest. Production nginx 307s /.well-known/farcaster.json here. */
export const HOSTED_MANIFEST_URL = "https://api.farcaster.xyz/miniapps/hosted-manifest/01a24f26-4fb9-57c2-333c-2d1b9f6bb094";

/** Public URL is https://garuda.markets/api/webhook. Nginx strips /api, so the process serves this path. */
export const WEBHOOK_PATH = "/webhook";

/**
 * Origin for mini app embeds, launch URLs, and OG images.
 * `GARUDA_PUBLIC_URL` stays the API origin (knight NFT metadata). When it ends in `/api`,
 * the site origin is that value without the suffix. `MINIAPP_ORIGIN` (or `MINIAPP_PUBLIC_URL`) overrides it.
 * No new variable is required in production: `https://garuda.markets/api` becomes `https://garuda.markets`.
 */
export function miniappOrigin(env: NodeJS.ProcessEnv = process.env, fallback = "https://garuda.markets"): string {
  const explicit = (env.MINIAPP_ORIGIN ?? env.MINIAPP_PUBLIC_URL ?? "").trim();
  const raw = explicit || (env.GARUDA_PUBLIC_URL ?? "").trim() || fallback;
  return raw.replace(/\/+$/, "").replace(/\/api$/i, "") || fallback.replace(/\/+$/, "");
}

/** Hosted manifest castShareUrl. */
export const CAST_SHARE_PATH = "/m/share";

/** Not a signature. Replaced only by the Manifest tool output for garuda.markets. */
export const ACCOUNT_ASSOCIATION_PLACEHOLDER = {
  header: "UNSIGNED_PLACEHOLDER",
  payload: "UNSIGNED_PLACEHOLDER",
  signature: "UNSIGNED_PLACEHOLDER",
} as const;

export interface FarcasterManifest {
  accountAssociation: { header: string; payload: string; signature: string };
  miniapp: {
    version: "1";
    name: string;
    homeUrl: string;
    iconUrl: string;
    splashImageUrl: string;
    splashBackgroundColor: string;
    subtitle: string;
    description: string;
    primaryCategory: "finance";
    tags: string[];
  };
}

/** Local shape only. Not served. The hosted manifest is the one Farcaster reads, and it sets castShareUrl. */
export function manifestDocument(origin: string): FarcasterManifest {
  const o = origin.replace(/\/$/, "");
  return {
    accountAssociation: { ...ACCOUNT_ASSOCIATION_PLACEHOLDER },
    miniapp: {
      version: "1",
      name: "Garuda",
      homeUrl: `${o}/m`,
      iconUrl: `${o}/m/icon.png`,
      splashImageUrl: `${o}/m/splash.png`,
      splashBackgroundColor: "#08090a",
      subtitle: "Onchain prop firm",
      description: "Verified trades, payouts, and challenge progress from Garuda. Start a challenge with USDC.",
      primaryCategory: "finance",
      tags: ["trading", "propfirm", "solana"],
    },
  };
}
