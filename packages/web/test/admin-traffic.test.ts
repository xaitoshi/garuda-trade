import { describe, expect, it } from "vitest";
import { chartBars, deviceLabel, pctText, trafficTiles, type AdminTraffic } from "../src/lib/adminTraffic";

const daily = [
  { date: "2026-12-12", views: 0, visitors: 0, sessions: 0 },
  { date: "2026-12-13", views: 50, visitors: 20, sessions: 25 },
  { date: "2026-12-14", views: 100, visitors: 40, sessions: 55 },
];
const t: AdminTraffic = {
  generatedAt: 0,
  tz: "Asia/Singapore",
  range: "7d",
  days: 3,
  totals: { views: 150, visitors: 60, sessions: 80 },
  daily,
  topPages: [],
  topReferrers: [],
  directSessions: 0,
  topUtmSources: [],
  devices: [],
  conversion: { anonVisitors: 50, connectedVisitors: 5, ratePct: 10, alreadySignedInSessions: 2 },
  newWallets: null,
};

describe("admin traffic helpers", () => {
  it("scales the bars to the busiest day and never divides by zero", () => {
    const { bars, max } = chartBars(daily, 300, 100, 0);
    expect(max).toBe(100);
    expect(bars.map((b) => b.h)).toEqual([0, 50, 100]);
    expect(bars.map((b) => b.hv)).toEqual([0, 20, 40]);
    expect(bars.map((b) => b.w)).toEqual([100, 100, 100]);
    expect(chartBars([{ date: "2026-12-14", views: 0, visitors: 0, sessions: 0 }], 300, 100).bars[0]!.h).toBe(0);
    expect(chartBars([], 300, 100).bars).toEqual([]);
  });

  it("fits the bars inside the chart width including gaps", () => {
    const { bars } = chartBars(Array.from({ length: 30 }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, "0")}`, views: i, visitors: i, sessions: i })), 640, 100, 3);
    const last = bars.at(-1)!;
    expect(last.x + last.w).toBeCloseTo(640, 5);
  });

  it("shows n/a, never 0, for a number the server could not compute", () => {
    expect(pctText(null)).toBe("n/a");
    expect(pctText(10)).toBe("10%");
    expect(pctText(12.34)).toBe("12.3%");
    const tiles = trafficTiles(t);
    expect(tiles.map((x) => x.label)).toEqual(["Page views", "Unique visitors", "Sessions", "Visitors who signed in", "New wallets"]);
    expect(tiles[0]!.value).toBe("150");
    expect(tiles[3]!.value).toBe("10%");
    expect(tiles[3]!.sub).toBe("5 of 50 signed-out visitors");
    expect(tiles[4]!.value).toBe("n/a");
  });

  it("labels devices", () => {
    expect(deviceLabel("mobile")).toBe("Mobile");
    expect(deviceLabel("unknown")).toBe("Unknown");
  });
});
