import { TIERS, type TierId } from "@garuda/risk-engine";

/**
 * Knight tiers, lowest to highest (rulebook section 16). A knight's tier is the tier of the challenge it was minted
 * for, and moves up only when its funded account graduates (Squire Lv.3 levelling up becomes Knight Lv.1, and so on).
 */
/** Scaling ladder, lowest to highest. Tier numbers 1..4 stay on these four. Pixel Knight is minted and does not graduate. */
export const KNIGHT_TIERS = ["squire", "knight", "paladin", "ascended"] as const;
export type KnightTier = (typeof KNIGHT_TIERS)[number] | "pixel_knight";
export const ALL_KNIGHT_TIERS = ["pixel_knight", ...KNIGHT_TIERS] as const satisfies readonly KnightTier[];

/**
 * Status lives onchain in the Attributes plugin: active (live challenge), funded (live funded account), wounded
 * (latest fight breached) or idle (nothing live, transferable). `ascended` is a legacy value from the old level model;
 * it still parses but is no longer written.
 */
export const KNIGHT_STATUSES = ["active", "funded", "wounded", "ascended", "idle"] as const;
export type KnightStatus = (typeof KNIGHT_STATUSES)[number];

/** Ladder index, 0 for Squire. Pixel Knight is not on the ladder. */
export const tierIndex = (t: KnightTier): number => (t === "pixel_knight" ? -1 : KNIGHT_TIERS.indexOf(t));
export const isKnightTierName = (x: string): x is KnightTier => x === "pixel_knight" || (KNIGHT_TIERS as readonly string[]).includes(x);
export const isKnightTier = (t: TierId): t is KnightTier => t !== "demo";

/** Everything the platform keeps in a knight's onchain Attributes plugin, plus what the chain says about the asset. */
export interface KnightAttrs {
  /** The knight's tier: the tier of its live (or latest) account. Art and metadata follow the tier. */
  tier: KnightTier;
  /** Funded level within the tier (Funded scaling): 1 until the funded account levels up; 1 again after a breach. */
  level: number;
  status: KnightStatus;
  /** Id of that challenge. */
  challengeId: string;
  /** Challenges passed. */
  wins: number;
  /** Revives used (the knight's scars). */
  revives: number;
}

export interface KnightInfo extends KnightAttrs {
  /** Asset address (this is the knight id). */
  asset: string;
  /** Current owner wallet. */
  owner: string;
  /** Transfer lock (Metaplex Core PermanentFreezeDelegate). True while the knight has a live account. */
  frozen: boolean;
  name: string;
  uri: string;
  /** True when the asset belongs to the Garuda collection with the Garuda update authority (a forged lookalike is not). */
  genuine: boolean;
}

export interface MintKnightInput {
  /** Wallet that receives the knight. */
  owner: string;
  name: string;
  attrs: KnightAttrs;
  /** Order id: the asset address is derived from it, so a retry mints the SAME asset (never a second one). */
  orderId: string;
  /** Mint already frozen (the knight enters a live challenge right away). */
  frozen: boolean;
}

export interface MintKnightResult {
  asset: string;
  /** Mint transaction signature (undefined when the asset already existed: an idempotent retry). */
  signature?: string;
  alreadyMinted: boolean;
}

export interface UpdateKnightInput {
  asset: string;
  attrs: KnightAttrs;
  frozen: boolean;
  /** Knight name stays as minted; only the per-tier metadata URI changes when the knight graduates. */
  name?: string;
}

/**
 * The knight NFT seam. `MetaplexCoreKnights` is the Metaplex Core implementation (devnet, or mainnet when
 * `allowMainnet` is set by the knight-mint config). `FakeKnights` is the in-memory one for tests. The service only
 * ever asks these questions.
 */
export interface KnightNft {
  readonly collection: string;
  /** Read a knight. Undefined when the address is not an asset at all. Check `genuine` before trusting it. */
  get(asset: string): Promise<KnightInfo | undefined>;
  mint(input: MintKnightInput): Promise<MintKnightResult>;
  /** Write attributes, the per-level URI and the transfer lock in one transaction. No-op when nothing differs. Returns the signature, or undefined when already in sync. */
  update(input: UpdateKnightInput): Promise<string | undefined>;
  /** Knights of the collection a wallet holds. */
  listByOwner(owner: string): Promise<KnightInfo[]>;
  /** Asset address a mint of this order will use. The same order id always yields the same address. */
  assetAddress(orderId: string): string;
}

/** Buyer-paid knight mint (free Squire claims, docs/prd/claim-knight-mint.md): the user's wallet pays the fee and the rent. */
export interface UserMintInput extends MintKnightInput {
  /** Fee payer and rent payer. Adds the last signature in the wallet. */
  payer: string;
}

export interface UserMintTx {
  /**
   * Legacy transaction, base64 wire format, UNSIGNED: all three signature slots (payer, asset, authority) are empty. The wallet
   * signs first, then the server adds the asset and authority signatures in submitUserMint (docs/prd/claim-user-signs-first.md).
   */
  transaction: string;
  asset: string;
  blockhash: string;
  lastValidBlockHeight: number;
  /**
   * HMAC that binds the canonical mint (instructions and account roles, not a priority fee or the blockhash) to this claim
   * id and payer. Only the server can make one. docs/prd/claim-mismatch-fix.md.
   */
  ticket: string;
}

export interface SubmitUserMintInput {
  /** The transaction from buildUserMint after the wallet signed it, base64 wire format. */
  transaction: string;
  /** The claim id the mint was built for (the asset address derives from it). */
  orderId: string;
  /** The signed-in wallet. Must be the fee payer and have signed. */
  payer: string;
  ticket: string;
}

export interface SubmitUserMintResult {
  asset: string;
  /** Base58 transaction signature (the payer's signature). */
  signature: string;
  /**
   * Set when the wallet edited the transaction in a way the ticket allows (a priority fee, a v0 re-encode).
   * Short, no keys. Absent when the message is the plain legacy mint. docs/prd/claim-mismatch-fix.md.
   */
  changes?: string;
}

export type UserMintErrorCode =
  | "insufficient_sol"
  | "simulation_failed"
  | "message_mismatch"
  | "wrong_payer"
  | "bad_signers"
  | "bad_signature"
  | "blockhash_expired"
  | "send_failed"
  | "not_confirmed";

/** A buyer-paid mint the server refused to build or co-sign, or could not land. */
export class UserMintError extends Error {
  constructor(
    readonly code: UserMintErrorCode,
    message: string,
    readonly detail: { needLamports?: number; haveLamports?: number; diff?: string } = {},
  ) {
    super(message);
    this.name = "UserMintError";
  }
}

/** About what a claim costs the wallet: 3 signatures x 5,000 lamports plus the knight's rent (about 2.63M), with headroom. */
export const USER_MINT_MIN_LAMPORTS = 3_000_000;

export interface UserPaidKnightMint {
  /** Build (never send, never sign) one transaction that creates the order's knight with the user as fee and rent payer. */
  buildUserMint(input: UserMintInput): Promise<UserMintTx>;
  /**
   * The wallet signed the transaction buildUserMint made. Accept it when the canonical mint matches the ticket (a priority
   * fee or a refreshed blockhash may differ), the payer paid and signed the submitted message, then add the asset and
   * authority signatures, send that transaction and confirm. Throws UserMintError. Never sends a different mint.
   */
  submitUserMint(input: SubmitUserMintInput): Promise<SubmitUserMintResult>;
}

/** Fee schedule in USDC (rulebook section 3). */
export const CHALLENGE_FEES_USD: Record<Exclude<TierId, "demo">, number> = {
  pixel_knight: TIERS.pixel_knight.fee,
  squire: TIERS.squire.fee,
  knight: TIERS.knight.fee,
  paladin: TIERS.paladin.fee,
  ascended: TIERS.ascended.fee,
};

export const USDC_DECIMALS = 6;
/** Whole cents to base units, exact (no float drift): 95.20 -> 95_200_000. */
export const usdToBaseUnits = (usd: number, decimals = USDC_DECIMALS): bigint => {
  const cents = Math.round(usd * 100);
  return (BigInt(cents) * 10n ** BigInt(decimals)) / 100n;
};
