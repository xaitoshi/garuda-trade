import { describe, expect, it } from "vitest";
import { filterLeaderboard, stageLabel, statusLabel, type LeaderboardRow } from "../src/lib/leaderboard";

const row = (partial: Partial<LeaderboardRow> & Pick<LeaderboardRow, "id" | "stage">): LeaderboardRow => ({
  knight: partial.knight ?? partial.id,
  tier: "squire",
  level: null,
  size: 5_000,
  equity: 5_100,
  pnlUsd: 100,
  returnPct: 2,
  status: "active",
  payoutsUsd: 0,
  ...partial,
});

describe("leaderboard filters", () => {
  const rows = [
    row({ id: "eval", stage: "evaluation", knight: "Ash" }),
    row({ id: "fund", stage: "funded", knight: "Pip", level: 1 }),
  ];

  it("defaults to every stage and can narrow to funded or evaluation", () => {
    expect(filterLeaderboard(rows, "all").map((r) => r.id)).toEqual(["eval", "fund"]);
    expect(filterLeaderboard(rows, "funded").map((r) => r.id)).toEqual(["fund"]);
    expect(filterLeaderboard(rows, "evaluation").map((r) => r.id)).toEqual(["eval"]);
  });

  it("labels stage and status for the board", () => {
    expect(stageLabel("evaluation")).toBe("Evaluation");
    expect(stageLabel("funded")).toBe("Funded");
    expect(statusLabel("breached")).toBe("Breached");
  });
});
