/**
 * The Farcaster account that owns this mini app and will host the Garuda channel.
 * The fid belongs in the signed accountAssociation header (`{"fid":1490687,...}`).
 * Until Anthony signs for the domain `garuda.markets`, the header stays a placeholder.
 */
export const FARCASTER_OWNER = {
  username: "xaitoshi",
  fid: 1490687,
  domain: "garuda.markets",
} as const;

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

/** Manifest for one origin. `castShareUrl` is omitted: there is no share extension. */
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
