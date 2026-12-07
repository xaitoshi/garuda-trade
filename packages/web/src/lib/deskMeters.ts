import type { ChallengeState } from "./types";

export type MeterTone = "ok" | "amber" | "red";

/**
 * Colour for a loss limit. `usedPct` is the server's 0..1 fraction (`dailyUsedPct`, `drawdownUsedPct`).
 * Amber from 70% used, red from 90% or when the account is already breached. No new threshold is invented.
 */
export function limitTone(usedPct: number, breached = false): MeterTone {
  if (breached || usedPct >= 0.9) return "red";
  if (usedPct >= 0.7) return "amber";
  return "ok";
}

export function deskPhase(c: Pick<ChallengeState, "demo" | "stage">): "DEMO" | "EVAL" | "FUNDED" {
  if (c.demo) return "DEMO";
  if (c.stage === "funded") return "FUNDED";
  return "EVAL";
}

/** Compact size for the account chip: $5k, $10k. */
export function compactSize(n: number): string {
  const sign = n < 0 ? "-" : "";
  const a = Math.abs(n);
  if (a >= 1000 && Math.abs(a / 1000 - Math.round(a / 1000)) < 1e-6) return `${sign}$${Math.round(a / 1000)}k`;
  if (a >= 1000) return `${sign}$${(a / 1000).toFixed(1)}k`;
  return `${sign}$${Math.round(a)}`;
}

export function shortChallengeId(id: string): string {
  return id.replace(/^ch_/, "").slice(0, 4);
}

export interface DeskMeters {
  balance: number;
  targetClosed: number;
  targetLimit: number | null;
  targetPct: number;
  drawdownUsed: number;
  drawdownLimit: number;
  drawdownPct: number;
  dailyUsed: number;
  dailyLimit: number;
  dailyPct: number;
  breached: boolean;
}

/** Read the bar from the payload the terminal already shows. Fractions stay the server's. */
export function deskMeters(c: ChallengeState): DeskMeters {
  const r = c.risk;
  const p = c.pathToFunded;
  const targetLimit = p ? p.targetProfit : r.targetEquity !== null ? r.targetEquity - r.startingBalance : null;
  const targetClosed = p ? Math.max(0, p.closedProfit) : Math.max(0, r.balance - r.startingBalance);
  const targetPct = targetLimit && targetLimit > 0 ? Math.min(1, Math.max(0, targetClosed / targetLimit)) : Math.max(0, r.targetProgressPct ?? 0);
  const drawdownLimit = Math.max(0, r.startingBalance - r.drawdownFloor);
  const drawdownPct = Math.max(0, r.drawdownUsedPct);
  const dailyPct = Math.max(0, r.dailyUsedPct);
  return {
    balance: c.account.equity,
    targetClosed,
    targetLimit,
    targetPct,
    drawdownUsed: drawdownPct * drawdownLimit,
    drawdownLimit,
    drawdownPct,
    dailyUsed: dailyPct * r.dailyLossLimit,
    dailyLimit: r.dailyLossLimit,
    dailyPct,
    breached: r.status === "wounded" || Boolean(r.breach),
  };
}
