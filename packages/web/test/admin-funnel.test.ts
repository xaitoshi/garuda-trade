import { describe, expect, it } from "vitest";
import { activityStats, countText, pctText, rangeSum, stageFill, usdText, type AdminFunnel } from "../src/lib/adminFunnel";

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
