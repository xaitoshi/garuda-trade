import { createContext, useContext, type ComponentType, type ReactNode } from "react";
import type { ArtKey } from "../lib/knight";
import type { Rules, TierId, TierSpec } from "../lib/types";

/**
 * A world is a whole design of the site: its own pages, header and motion over the same data, sign-in, checkout and trading.
 * Every part is optional; what a world leaves out is the page as it is today, dressed by the world's own stylesheet.
 */
export interface TierCardProps {
  id: TierId; spec: TierSpec; rules: Rules; pill: { kind: string; text: string }; note: string; btn: string;
  locked?: boolean; selected?: boolean; onPick?: () => void; disabled?: boolean; children?: ReactNode;
}
export interface World {
  /** The page at "/". */
  Landing?: ComponentType;
  /** Replaces the header, the section tabs and the back link on every page. `landing` is true at "/". */
  Top?: ComponentType<{ landing: boolean }>;
  /** Replaces the phone bar. */
  MobileNav?: ComponentType;
  /** Always mounted behind (or over) the pages: living backgrounds, page transitions, cursors. */
  Backdrop?: ComponentType<{ pathname: string }>;
  /** /challenges: the heading block. */
  ChallengesIntro?: ComponentType;
  /** /challenges: the choice itself. Each card carries its own working onPick; `children` of a card is an open waitlist form. */
  Tiers?: ComponentType<{ cards: TierCardProps[] }>;
  Accounts?: ComponentType;
  Payouts?: ComponentType;
  Leaderboard?: ComponentType;
  /** The two sides of the battle card of the terminal. `hit` changes when a blow lands on that side. */
  Fighter?: ComponentType<{ who: ArtKey | "phoenix"; label: string; fast?: boolean; out?: boolean; hit: number }>;
  /** Points are drawn as lit dots: orange rim, cream middle, no glow. */
  led?: boolean;
}
export const WorldContext = createContext<World | null>(null);
export const useWorld = () => useContext(WorldContext);
