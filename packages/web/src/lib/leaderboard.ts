export type LeaderStage = "evaluation" | "funded";
export type LeaderStatus = "active" | "passed" | "breached";
export type LeaderFilter = "all" | "funded" | "evaluation";

export interface LeaderboardRow {
  id: string;
  knight: string;
  tier: string;
  stage: LeaderStage;
  level: number | null;
  size: number;
  equity: number;
  pnlUsd: number;
  returnPct: number;
  status: LeaderStatus;
  payoutsUsd: number;
  wallet?: string;
}

export function filterLeaderboard(rows: LeaderboardRow[], filter: LeaderFilter): LeaderboardRow[] {
  if (filter === "all") return rows;
  return rows.filter((r) => r.stage === filter);
}

export function stageLabel(stage: LeaderStage): string {
  return stage === "funded" ? "Funded" : "Evaluation";
}

export function statusLabel(status: LeaderStatus): string {
  if (status === "breached") return "Breached";
  if (status === "passed") return "Passed";
  return "Active";
}
