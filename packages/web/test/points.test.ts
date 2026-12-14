import { describe, expect, it } from "vitest";
import { earnFor, newEarns, pointsCap, previewPoints, type PointsEntry } from "../src/lib/points";

const e = (id: string, reason: PointsEntry["reason"], points: number, kind: PointsEntry["kind"] = "earn"): PointsEntry => ({ id, kind, reason, points, status: "posted", createdAt: 1 });

describe("checkout points preview", () => {
  it("earns 10% of what is paid", () => {
    expect(earnFor(39)).toBe(390);
    expect(earnFor(19.5)).toBe(195);
    expect(earnFor(0)).toBe(0);
  });
  it("caps at 50% and never reaches $0", () => {
    expect(pointsCap(39)).toBe(1950);
    expect(previewPoints(39, 99_999, true)).toEqual({ pointsUsed: 1950, pointsUsd: 19.5, totalUsd: 19.5 });
    expect(previewPoints(39, 390, true).totalUsd).toBe(35.1);
    expect(previewPoints(30, 99_999, true).totalUsd).toBe(15); // after a $9 code
    expect(previewPoints(0.01, 99_999, true).totalUsd).toBe(0.01);
    expect(previewPoints(39, 99_999, false).pointsUsed).toBe(0);
  });
  it("bursts only for new credits, big for a pass or funded bonus", () => {
    const h = [e("c", "pass", 975), e("b", "purchase", 390), e("a", "purchase", 390)];
    expect(newEarns(h, null)).toEqual({ points: 0, big: false, latest: "c" });
    expect(newEarns(h, "b")).toEqual({ points: 975, big: true, latest: "c" });
    expect(newEarns(h.slice(1), "a")).toEqual({ points: 390, big: false, latest: "b" });
    expect(newEarns(h, "c").points).toBe(0);
    // "" = this browser saw the wallet with no credits yet: every credit is new
    expect(newEarns(h.slice(1), "")).toEqual({ points: 780, big: false, latest: "b" });
    expect(newEarns([], null)).toEqual({ points: 0, big: false, latest: null });
    expect(newEarns([e("s", "checkout", -100, "spend"), ...h], "c").points).toBe(0);
  });
});
