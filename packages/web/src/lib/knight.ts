import { scalingTable } from "@garuda/rules";
import type { ChallengeState, TierId } from "./types";

/**
 * Knight tiers in ladder order, with the art number each one uses (art follows the TIER: /art/knights/<n>-<state>.png).
 * This number is NOT a level. Levels are funded levels within a tier (Funded scaling): "Squire Lv.2", "Knight Lv.1".
 */
export const LEVELS = [
  { level: 1, tier: "squire", name: "Squire" },
  { level: 2, tier: "knight", name: "Knight" },
  { level: 3, tier: "paladin", name: "Paladin" },
  { level: 4, tier: "ascended", name: "Ascended" },
] as const;

/** Art number of a scaling tier (1 Squire .. 4 Ascended). Pixel Knight is not on this ladder. */
export type KnightLevel = 1 | 2 | 3 | 4;
/** File key under /art/knights and /art/cards. "pixel" is Pixel Knight. 1..4 stay Squire..Ascended. */
export type ArtKey = KnightLevel | "pixel";
export type ArtState = "active" | "wounded" | "victory" | "dormant";
export type BossState = "full" | "hurt" | "low" | "defeated";

/** Art number of a scaling tier. Demo falls back to Squire (1). Pixel Knight is not a ladder step, so this returns 1 and is not its art. */
export function levelOfTier(tier: TierId): KnightLevel {
  if (tier === "demo" || tier === "pixel_knight") return 1;
  const i = LEVELS.findIndex((l) => l.tier === tier);
  return ((i < 0 ? 0 : i) + 1) as KnightLevel;
}

/** Which PNG a tier uses. Demo falls back to Squire. Pixel Knight uses pixel-*.png. */
export function artKey(tier: TierId): ArtKey {
  return tier === "pixel_knight" ? "pixel" : levelOfTier(tier);
}

const TIER_LABEL: Record<string, string> = {
  demo: "Demo",
  pixel_knight: "Pixel Knight",
  squire: "Squire",
  knight: "Knight",
  paladin: "Paladin",
  ascended: "Ascended",
};

/** Screen name of a tier id. `pixel_knight` is "Pixel Knight", never "Pixel_knight". */
export function tierDisplayName(tier: string): string {
  return TIER_LABEL[tier] ?? tier;
}

export const levelName = (l: KnightLevel): string => LEVELS[l - 1]!.name;
export const tierOfLevel = (l: number): TierId => LEVELS[Math.min(4, Math.max(1, l)) - 1]!.tier;

/** What the player sees: "Sir Pudding", "Knight", "Knight Lv.2". Everything on screen reads from this. */
export interface KnightView {
  name: string;
  /** Art key of the tier (1..4, or "pixel"). Not a funded level. */
  level: ArtKey;
  /** Tier name: "Knight". */
  levelName: string;
  /** Funded level within the tier; undefined for a challenge account. */
  fundedLevel?: number;
  /** "Knight Lv.2" on a funded account, "Knight" on a challenge. */
  label: string;
  /** "Sir Pudding · Knight Lv.2" */
  title: string;
  tier: TierId;
  demo: boolean;
}

export function displayName(raw: string | undefined, demo = false): string {
  const n = raw?.trim();
  if (!n || n === "Sir Unnamed") return demo ? "Demo recruit" : "Sir Unnamed";
  return n;
}

/** "Squire Lv.2" */
export const tierLevelLabel = (tier: TierId, level: number): string => {
  if (tier === "demo") return `Demo Lv.${level}`;
  if (tier === "pixel_knight") return "Pixel Knight";
  return `${levelName(levelOfTier(tier))} Lv.${level}`;
};

export function knightView(c: Pick<ChallengeState, "knight" | "tier" | "demo"> & Partial<Pick<ChallengeState, "stage" | "scaling">>): KnightView {
  const level = artKey(c.tier);
  const name = displayName(c.knight, c.demo);
  const scales = c.tier !== "demo" && c.tier !== "pixel_knight";
  const fundedLevel = c.stage === "funded" && scales && !c.demo ? (c.scaling?.level ?? 1) : undefined;
  const levelNameText = c.tier === "pixel_knight" ? "Pixel Knight" : c.tier === "demo" ? "Demo" : levelName(levelOfTier(c.tier));
  const label = c.demo || c.tier === "demo" ? "Demo" : c.tier === "pixel_knight" ? "Pixel Knight" : fundedLevel ? tierLevelLabel(c.tier, fundedLevel) : levelNameText;
  return { name, level, levelName: levelNameText, fundedLevel, label, title: `${name} · ${label}`, tier: c.tier, demo: c.demo };
}

/** Funded scaling ladder from `@garuda/rules`, the same module the engine uses. */
export function fallbackScalingTable() {
  return scalingTable();
}

export type UiStatus = "active" | "funded" | "wounded" | "ascended" | "passed" | "dormant" | "archived";

/** One chip per challenge. */
export function uiStatus(c: ChallengeState): UiStatus {
  if (c.status === "wounded") return "wounded";
  if (c.lifecycle === "archived") return "archived";
  if (c.lifecycle === "dormant") return "dormant";
  if (c.status === "passed") return "passed";
  if (c.stage === "funded") return "funded";
  return "active";
}

/** Which PNG the knight panel shows for a challenge. */
export function artState(c: ChallengeState): ArtState {
  const s = uiStatus(c);
  if (s === "wounded") return "wounded";
  if (s === "passed") return "victory";
  if (s === "dormant" || s === "archived") return "dormant";
  return "active";
}

export const knightSrc = (level: ArtKey, state: ArtState): string => `/art/knights/${level}-${state}.png`;
/** Portrait for tall challenge / landing cards. */
export const knightCardSrc = (level: ArtKey): string => `/art/cards/${level}.png`;

/** Boss art by remaining HP (1 = full) and outcome. */
export function bossState(c: Pick<ChallengeState, "status" | "risk">): BossState {
  if (c.status === "passed") return "defeated";
  const hp = 1 - (c.risk.targetProgressPct ?? 0);
  return hp > 0.66 ? "full" : hp > 0.33 ? "hurt" : "low";
}

/** Offline fallback if the suggestion route is down. Checkout prefers the server, which skips names already in use. */
export const KNIGHT_NAMES = ["Sir Pudding", "Lady Ember", "Sir Rook", "Bramble", "Pip", "Tiny", "Dame Ash", "Sir Lag", "Moonpaw", "Nightowl", "Amber Owl", "Quiet Fox", "Silver Wren", "Bold Hawk", "Lady Cedar"] as const;
export const randomKnightName = (seed = Math.random()): string => KNIGHT_NAMES[Math.floor(seed * KNIGHT_NAMES.length) % KNIGHT_NAMES.length]!;

const HOLDER_KEY = "garuda-knight-holder";
/** Stable id so a re-roll can release this browser's previous suggestion. */
export function knightNameHolder(): string {
  try {
    const cur = sessionStorage.getItem(HOLDER_KEY);
    if (cur) return cur;
    const next = `web-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    sessionStorage.setItem(HOLDER_KEY, next);
    return next;
  } catch {
    return `web-${Date.now().toString(36)}`;
  }
}
