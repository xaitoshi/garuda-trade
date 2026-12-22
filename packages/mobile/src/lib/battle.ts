import type { ChallengeState, CombatEntry, Status, TierId } from "./types";

export type ArtKey = 1 | 2 | 3 | 4 | "pixel";
export type ArtState = "active" | "wounded" | "victory" | "dormant";
export type ArenaStatus = "ENGAGED" | "HOLDING" | "WOUNDED" | "DAILY LOCK" | "ASCENDED";

export function artKey(tier: TierId): ArtKey {
  if (tier === "pixel_knight") return "pixel";
  if (tier === "knight") return 2;
  if (tier === "paladin") return 3;
  if (tier === "ascended") return 4;
  return 1;
}

export function artState(c: Pick<ChallengeState, "status" | "lifecycle">): ArtState {
  if (c.status === "wounded") return "wounded";
  if (c.status === "passed") return "victory";
  if (c.lifecycle === "dormant" || c.lifecycle === "archived") return "dormant";
  return "active";
}

export function dailyLockedOf(c: ChallengeState | undefined): boolean {
  return Boolean(c?.dailyLocked || c?.risk.dailyLocked);
}

export function knightHp(c: ChallengeState): number {
  const dailyHp = 100 - Math.max(0, Math.min(1, c.risk.dailyUsedPct)) * 100;
  const ddHp = 100 - Math.max(0, Math.min(1, c.risk.drawdownUsedPct)) * 100;
  return Math.min(dailyHp, ddHp);
}

export function phoenixHp(c: ChallengeState): number {
  if (c.risk.targetProgressPct === null) return 100;
  return Math.max(0, 100 - c.risk.targetProgressPct * 100);
}

export function arenaStatus(c: ChallengeState): ArenaStatus {
  if (c.status === "passed" || c.stage === "funded") return "ASCENDED";
  if (c.status === "wounded") return "WOUNDED";
  if (dailyLockedOf(c)) return "DAILY LOCK";
  if (c.positions.length > 0) return "ENGAGED";
  return "HOLDING";
}

export function latestCombatLine(c: ChallengeState | undefined, resetLabel: string): string {
  const last = c?.combatLog?.[c.combatLog.length - 1];
  if (last?.text) return last.text;
  const name = c?.knight ?? "Knight";
  return `${name} enters the arena · 00:00 UTC reset in ${resetLabel}`;
}

export function seedCombat(name: string, now = Date.now()): CombatEntry[] {
  return [{ ts: now, kind: "dawn", text: `${name} enters the arena` }];
}

export function statusTone(status: Status | ArenaStatus): "ember" | "profit" | "loss" | "mute" {
  if (status === "ASCENDED" || status === "passed") return "profit";
  if (status === "WOUNDED" || status === "wounded" || status === "DAILY LOCK") return "loss";
  if (status === "ENGAGED") return "ember";
  return "mute";
}
