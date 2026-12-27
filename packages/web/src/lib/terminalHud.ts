import { compactSize, deskPhase } from "./deskMeters";
import { usd } from "./format";
import type { ChallengeState } from "./types";

export const STATS_EXPANDED_KEY = "garuda.terminal.statsExpanded";
export const ORDER_BOOK_COLLAPSED_KEY = "garuda.terminal.orderBookCollapsed";

export function readStatsExpanded(storage: Pick<Storage, "getItem"> | null = typeof localStorage === "undefined" ? null : localStorage): boolean {
  try {
    const v = storage?.getItem(STATS_EXPANDED_KEY);
    return v === "1" || v === "true";
  } catch {
    return false;
  }
}

export function writeStatsExpanded(on: boolean, storage: Pick<Storage, "setItem"> | null = typeof localStorage === "undefined" ? null : localStorage): void {
  try {
    storage?.setItem(STATS_EXPANDED_KEY, on ? "1" : "0");
  } catch {
    /* private mode */
  }
}

export function readOrderBookCollapsed(storage: Pick<Storage, "getItem"> | null = typeof localStorage === "undefined" ? null : localStorage): boolean {
  try {
    const v = storage?.getItem(ORDER_BOOK_COLLAPSED_KEY);
    return v === "1" || v === "true";
  } catch {
    return false;
  }
}

export function writeOrderBookCollapsed(on: boolean, storage: Pick<Storage, "setItem"> | null = typeof localStorage === "undefined" ? null : localStorage): void {
  try {
    storage?.setItem(ORDER_BOOK_COLLAPSED_KEY, on ? "1" : "0");
  } catch {
    /* private mode */
  }
}

export function dailyLocked(c: Pick<ChallengeState, "dailyLocked" | "risk">): boolean {
  return Boolean(c.dailyLocked || c.risk.dailyLocked);
}

export function pairUsd(used: number, limit: number | null, digits = 0): string {
  const left = usd(Math.max(0, used), digits);
  if (limit === null) return left;
  return `${left} / ${usd(Math.max(0, limit), digits)}`;
}

export interface CompactHud {
  phase: "DEMO" | "EVAL" | "FUNDED";
  size: string;
  badge: string;
  equity: number;
  targetClosed: number;
  targetLimit: number | null;
  dailyUsed: number;
  dailyLimit: number;
  drawdownUsed: number;
  drawdownLimit: number;
  /** Knight HP from the daily-loss buffer, 0..100. */
  knightHp: number;
  /** Phoenix HP from remaining profit-target distance, 0..100. Full when there is no target. */
  phoenixHp: number;
  hasBoss: boolean;
  locked: boolean;
}

/**
 * Collapsed and expanded HUD surfaces are mutually exclusive.
 * Phones always keep the two-row slim bar, even if a saved preference had Stats open.
 */
export function hudSurfaces(expanded: boolean, phone = false): { slimBar: boolean; expandedHud: boolean } {
  if (phone) return { slimBar: true, expandedHud: false };
  return { slimBar: !expanded, expandedHud: expanded };
}

/** Numbers the slim terminal bar reads from the challenge payload. */
export function compactHud(c: ChallengeState): CompactHud {
  const r = c.risk;
  const phase = deskPhase(c);
  const size = compactSize(c.account.startingBalance);
  const targetLimit = r.targetEquity !== null ? r.targetEquity - r.startingBalance : null;
  const targetClosed = Math.max(0, r.balance - r.startingBalance);
  const drawdownLimit = Math.max(0, r.startingBalance - r.drawdownFloor);
  const drawdownUsed = Math.max(0, r.drawdownUsedPct) * drawdownLimit;
  const dailyUsed = Math.max(0, r.dailyUsedPct) * r.dailyLossLimit;
  const knightHp = 100 - Math.max(0, Math.min(1, r.dailyUsedPct)) * 100;
  const hasBoss = r.targetProgressPct !== null;
  const phoenixHp = hasBoss ? Math.max(0, 100 - r.targetProgressPct! * 100) : 100;
  return {
    phase,
    size,
    badge: `${phase} · ${size.toUpperCase()}`,
    equity: c.account.equity,
    targetClosed,
    targetLimit,
    dailyUsed,
    dailyLimit: r.dailyLossLimit,
    drawdownUsed,
    drawdownLimit,
    knightHp,
    phoenixHp,
    hasBoss,
    locked: dailyLocked(c),
  };
}
