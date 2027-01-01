import { describe, expect, it } from "vitest";
import { activityStats, countText, pctText, projectGoalRevenue, rangeSum, recentDailyPace, stageFill, usdText, type AdminFunnel } from "../src/lib/adminFunnel";

const daily: AdminFunnel["daily"] = [
  { date: "2026-12-01", visitors: 10, connected: 4, demo: 2, free: 1, paid: 0, revenueUsd: 0 },
  { date: "2026-12-02", visitors: 8, connected: 3, demo: 1, free: 0, paid: 1, revenueUsd: 39 },
  { date: "2026-12-03", visitors: 6, connected: 2, demo: 0, free: 1, paid: 1, revenueUsd: 79 },
];

describe("admin funnel helpers", () => {
  it("labels untracked stages and never turns a missing count into zero", () => {
    expect(countText(null, false)).toBe("untracked");
    expect(countText(null, true)).toBe("untracked");
    expect(countText(0, true)).toBe("0");
    expect(pctText(null)).toBe("—");
    expect(usdText(null)).toBe("untracked");
    expect(usdText(100_000)).toBe("$100.0K");
  });

  it("sums a dragged day range from real daily rows", () => {
    expect(rangeSum(daily, 0, 2)).toMatchObject({ demo: 3, free: 2, paid: 2, visitors: 24, revenueUsd: 118 });
    expect(rangeSum(daily, 2, 1)).toMatchObject({ from: "2026-12-02", to: "2026-12-03", paid: 2 });
  });

  it("reads streak, longest and busiest weekday from activity views", () => {
    const days = [
      { date: "2026-12-14", views: 0, visitors: 0 },
      { date: "2026-12-15", views: 4, visitors: 2 },
      { date: "2026-12-16", views: 5, visitors: 3 },
      { date: "2026-12-17", views: 0, visitors: 0 },
      { date: "2026-12-18", views: 9, visitors: 4 },
    ];
    const s = activityStats(days);
    expect(s.streak).toBe(1);
    expect(s.longest).toBe(2);
    expect(s.record).toBe(9);
    expect(stageFill(5, 10)).toBe(0.5);
  });
});

function revenueDays(from: string, nets: number[]) {
  let cum = 0;
  return nets.map((netUsd, i) => {
    cum += netUsd;
    const [y, m, d] = from.split("-").map(Number);
    const date = new Date(Date.UTC(y!, m! - 1, d! + i)).toISOString().slice(0, 10);
    return { date, netUsd, cumulativeUsd: cum };
  });
}

describe("revenue goal projection", () => {
  const daily = revenueDays("2026-12-01", Array.from({ length: 32 }, (_, i) => (i < 18 ? 200 : 400)));
  const base = { daily, goalUsd: 100_000, windowFrom: "2026-12-01", windowTo: "2027-03-31", today: "2027-01-01" };

  it("uses trailing pace, and 0% is a flat extrapolation rather than a freeze", () => {
    expect(recentDailyPace(daily)).toBe(400);
    const flat = projectGoalRevenue({ ...base, growthPct: 0 });
    expect(flat.series[0]).toMatchObject({ date: "2026-12-01", kind: "actual" });
    expect(flat.series.find((p) => p.date === "2027-01-01")?.kind).toBe("actual");
    expect(flat.series.find((p) => p.date === "2027-01-02")?.kind).toBe("projected");
    expect(flat.projectedEndUsd).toBeGreaterThan(flat.actualUsd);
    const day2 = flat.series.find((p) => p.date === "2027-01-02")!;
    const day3 = flat.series.find((p) => p.date === "2027-01-03")!;
    expect(day3.cumulativeUsd - day2.cumulativeUsd).toBeCloseTo(day2.cumulativeUsd - flat.actualUsd, 6);
  });

  it("0% and 20% weekly growth produce different 31 Mar totals, and higher growth never lowers the projection", () => {
    const zero = projectGoalRevenue({ ...base, growthPct: 0 });
    const twenty = projectGoalRevenue({ ...base, growthPct: 20 });
    const twentyFive = projectGoalRevenue({ ...base, growthPct: 25 });
    expect(twenty.projectedEndUsd).toBeGreaterThan(zero.projectedEndUsd);
    expect(twentyFive.projectedEndUsd).toBeGreaterThan(twenty.projectedEndUsd);
    expect(twenty.series.find((p) => p.date === "2027-03-31")?.cumulativeUsd).toBe(twenty.projectedEndUsd);
  });

  it("reports the first date the projection hits the $100K goal", () => {
    const fast = revenueDays("2026-12-01", Array.from({ length: 32 }, () => 2_000));
    const hit = projectGoalRevenue({ daily: fast, goalUsd: 100_000, growthPct: 0, windowFrom: "2026-12-01", windowTo: "2027-03-31", today: "2027-01-01" });
    expect(hit.hitDate).toBeTruthy();
    expect(hit.hitDate! > "2027-01-01").toBe(true);
    const before = hit.series.find((p) => p.date === hit.hitDate)!;
    const prev = hit.series[hit.series.findIndex((p) => p.date === hit.hitDate) - 1]!;
    expect(before.cumulativeUsd).toBeGreaterThanOrEqual(100_000);
    expect(prev.cumulativeUsd).toBeLessThan(100_000);

    const slow = projectGoalRevenue({ ...base, growthPct: 0 });
    expect(slow.projectedEndUsd).toBeLessThan(100_000);
    expect(slow.hitDate).toBeNull();
  });
});
