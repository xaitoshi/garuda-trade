/** Knight ceremony copy, share intent, and the QA preview. No network, no posting. */

export interface Ceremony {
  id: string;
  kind: "unlock" | "funded" | "level_up";
  ts: number;
  fromTier: string;
  fromLevel: number;
  fromSize: number;
  toTier: string;
  toLevel: number;
  toSize: number;
  seenAt?: number;
}

export type ArtLevel = 1 | 2 | 3 | 4 | "pixel";

const NAME: Record<string, string> = { none: "Unsworn", demo: "Demo", pixel_knight: "Pixel Knight", squire: "Squire", knight: "Knight", paladin: "Paladin", ascended: "Ascended" };

export function tierName(tier: string): string {
  return NAME[tier] ?? tier;
}

/** Art file key. Pixel Knight is "pixel", not Squire's 1. Demo and unknown tiers still use 1. */
export function artLevel(tier: string): ArtLevel {
  if (tier === "pixel_knight") return "pixel";
  if (tier === "knight") return 2;
  if (tier === "paladin") return 3;
  if (tier === "ascended") return 4;
  return 1;
}

export function ceremonyArtSrc(tier: string, state: "active" | "victory"): string {
  return `/art/knights/${tier === "none" ? 1 : artLevel(tier)}-${state}.png`;
}

/** Leaderboard and public profile. Pixel Knight does not scale, so it has no Lv.n. */
export function publicTierLabel(tier: string, level?: number | null): string {
  if (tier === "pixel_knight") return "Pixel Knight";
  return `${tier}${level ? ` Lv.${level}` : ""}`;
}

/** Funded and level-up only. Eval unlock / first terminal entry is not a ceremony. */
export function isTransitionCeremony(c: Pick<Ceremony, "kind">): boolean {
  return c.kind === "funded" || c.kind === "level_up";
}

export function ceremonyCopy(c: Ceremony): { eyebrow: string; from: string; to: string } {
  if (c.kind === "unlock") return { eyebrow: "Sworn", from: "Unsworn", to: "Squire" };
  if (c.kind === "funded") {
    const to = c.toTier === "pixel_knight" ? "Funded Pixel Knight" : `${tierName(c.toTier)} Lv.${c.toLevel}`;
    return { eyebrow: "Funded", from: `${tierName(c.fromTier)} challenge`, to };
  }
  const graduated = c.fromTier !== c.toTier;
  return {
    eyebrow: graduated ? "Graduation" : "Level Up",
    from: `${tierName(c.fromTier)} Lv.${c.fromLevel}`,
    to: `${tierName(c.toTier)} Lv.${c.toLevel}`,
  };
}

export function money(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: n % 1 ? 2 : 0 });
}

export function ceremonyShareText(c: Ceremony): string {
  const { to } = ceremonyCopy(c);
  return `I just reached ${to} on Garuda. ${money(c.toSize)} account. https://garuda.markets`;
}

/** Opens the X compose window. Nothing is posted until the trader sends it. */
export function xIntentUrl(text: string): string {
  return `https://x.com/intent/tweet?text=${encodeURIComponent(text)}`;
}

export const PREVIEW_CEREMONY: Ceremony = {
  id: "preview",
  kind: "level_up",
  ts: 0,
  fromTier: "squire",
  fromLevel: 3,
  fromSize: 8333.33,
  toTier: "knight",
  toLevel: 1,
  toSize: 10_000,
};

export function unseenCeremony(list: Ceremony[] | undefined): Ceremony | undefined {
  return list?.find((c) => !c.seenAt && isTransitionCeremony(c));
}

/** Barracks replay: last funded or level-up. Unlock records stay in history and never play. */
export function replayableCeremony(list: Ceremony[] | undefined): Ceremony | undefined {
  if (!list?.length) return undefined;
  for (let i = list.length - 1; i >= 0; i--) {
    const c = list[i];
    if (c && isTransitionCeremony(c)) return c;
  }
  return undefined;
}
