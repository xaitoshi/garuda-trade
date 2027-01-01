import { describe, expect, it } from "vitest";
import { NA, cardModel, compactUsd, count, sgtStamp, shortDate, statsFileName, type AdminStats } from "../src/lib/adminStats";

const slice = (volumeUsd: number, fills: number, ordersFilled = fills, positionsOpened = 0) => ({ volumeUsd, fills, ordersFilled, positionsOpened });
const days = Array.from({ length: 30 }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, "0")}`, volumeUsd: i * 1000, fills: i }));
const stats: AdminStats = {
  generatedAt: Date.UTC(2026, 11, 14, 14, 20), // 22:20 SGT on 14 Dec
  tz: "Asia/Singapore",
  volume: { paid: slice(1_000_000, 100, 90, 40), demo: slice(240_500, 50, 45, 20), challenge: slice(1_240_500, 150, 135, 60), funded: slice(0, 0) },
  wallets: { total: 321, new24h: 12, new7d: 80, active24h: 41, active7d: 160 },
  accounts: { total: 90, demo: { total: 60, active: 55 }, paid: { total: 28, active: 20, passed: 3, failed: 4 }, funded: { total: 2, active: 2 } },
  squires: { sold: 10, claimed: 12 },
  topMarkets: [{ symbol: "BTC", volumeUsd: 600_000, sharePct: 48.4 }, { symbol: "SOL", volumeUsd: 300_000, sharePct: 24.2 }],
  daily: days,
};

describe("admin share stats helpers", () => {
  it("formats money compactly without inventing digits", () => {
    expect(compactUsd(0)).toBe("$0");
    expect(compactUsd(842.4)).toBe("$842");
    expect(compactUsd(1234)).toBe("$1.23K");
    expect(compactUsd(12_345)).toBe("$12.3K");
    expect(compactUsd(1_240_500)).toBe("$1.24M");
    expect(compactUsd(3_100_000_000)).toBe("$3.10B");
  });

  it("shows n/a for a number the server could not compute, never 0", () => {
    expect(count(null)).toBe(NA);
    expect(count(undefined)).toBe(NA);
    expect(count(0)).toBe("0");
    expect(count(12_345)).toBe("12,345");
  });

  it("stamps in Singapore time whatever the viewer's zone", () => {
    expect(sgtStamp(Date.UTC(2026, 11, 14, 14, 20))).toBe("14 Dec 2026, 10:20 PM SGT");
    expect(sgtStamp(Date.UTC(2026, 11, 14, 16, 5))).toBe("15 Dec 2026, 12:05 AM SGT");
    expect(shortDate("2026-12-07")).toBe("7 Dec");
  });

  it("builds the card model from the stats document", () => {
    const m = cardModel(stats, "16:9", 7);
    expect(m.heroValue).toBe("$1.24M");
    expect(m.heroSub).toBe("Paid $1.00M  ·  Demo $240.5K");
    expect(m.trades.map((t) => t.value)).toEqual(["150", "135", "60"]);
    expect(m.bars).toHaveLength(7);
    expect(m.bars[6]!.value).toBe(29_000);
    expect(m.chartPeak).toBe("peak $29.0K");
    expect(m.chartFrom).toBe("24 Nov");
    expect(m.chartTo).toBe("30 Nov");
    expect(cardModel(stats, "1:1", 30).bars).toHaveLength(30);
    expect(m.markets[0]).toMatchObject({ symbol: "BTC", volume: "$600.0K", pct: "48.4%", rel: 1 });
    expect(m.markets[1]!.rel).toBeCloseTo(0.5, 5);
    const byLabel = Object.fromEntries(m.tiles.map((t) => [t.label, t]));
    expect(byLabel["WALLETS CONNECTED"]).toMatchObject({ value: "321", sub: "+12 in 24h  ·  +80 in 7d" });
    expect(byLabel["ACTIVE CHALLENGES"]!.value).toBe("20");
    expect(byLabel["PASSED / FAILED"]!.value).toBe("3 / 4");
    expect(byLabel["SQUIRES"]).toMatchObject({ value: "22", sub: "10 sold  ·  12 claimed" });
    expect(m.stamp).toBe("14 Dec 2026, 10:20 PM SGT");
  });

  it("funded volume appears only when funded fills exist, and is labelled as ledger fills", () => {
    expect(cardModel(stats, "16:9", 7).fundedLine).toBeNull();
    const withFunded = cardModel({ ...stats, volume: { ...stats.volume, funded: slice(52_000, 9) } }, "16:9", 7);
    expect(withFunded.fundedLine).toContain("ledger fills");
    expect(withFunded.fundedLine).toContain("$52.0K");
    expect(withFunded.heroValue).toBe("$1.24M");
  });

  it("missing sources show n/a and an empty book reads as empty, not as zero volume", () => {
    const bare: AdminStats = { ...stats, wallets: null, squires: { sold: null, claimed: null }, topMarkets: [], daily: days.map((d) => ({ ...d, volumeUsd: 0, fills: 0 })) };
    const m = cardModel(bare, "1:1", 7);
    const byLabel = Object.fromEntries(m.tiles.map((t) => [t.label, t]));
    expect(byLabel["WALLETS CONNECTED"]).toMatchObject({ value: NA });
    expect(byLabel["WALLETS CONNECTED"]!.sub).toBeUndefined();
    expect(byLabel["SQUIRES"]!.value).toBe(NA);
    expect(m.markets).toEqual([]);
    expect(m.chartPeak).toBe("no volume yet");
  });

  it("names the download after the SGT date and the size", () => {
    expect(statsFileName(Date.UTC(2026, 11, 14, 14, 20), "16:9")).toBe("garuda-stats-2026-12-14-16x9.png");
    expect(statsFileName(Date.UTC(2026, 11, 14, 17, 0), "1:1")).toBe("garuda-stats-2026-12-15-1x1.png");
  });

  it("the model carries nothing wallet-, email- or payout-shaped", () => {
    const text = JSON.stringify(cardModel(stats, "16:9", 30));
    expect(text).not.toMatch(/payout|@|wallet address/i);
  });
});
