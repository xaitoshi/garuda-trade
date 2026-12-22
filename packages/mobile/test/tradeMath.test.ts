import { describe, expect, it } from "vitest";
import { closeDemoPosition, createDemoAccount, placeDemoOrder } from "../src/lib/demoEngine";
import { estimateLiq, marginFor, sizeForPct } from "../src/lib/tradeMath";

describe("trade math", () => {
  it("sizes a percent of equity at leverage", () => {
    expect(sizeForPct(0.5, 1000, 10, 100, "SOL")).toBe(50);
    expect(marginFor(500, 10)).toBe(50);
    expect(estimateLiq("long", 100, 10)).toBeCloseTo(90);
    expect(estimateLiq("short", 100, 10)).toBeCloseTo(110);
  });
});

describe("demo engine", () => {
  it("opens and closes a long on the local demo account", () => {
    const start = createDemoAccount("demo", "demo-local");
    const opened = placeDemoOrder(start, { symbol: "BTC", side: "buy", size: 0.01, type: "market" }, 50_000);
    expect(opened.accepted).toBe(true);
    expect(opened.state.positions).toHaveLength(1);
    expect(opened.state.positions[0]?.side).toBe("long");
    const closed = closeDemoPosition(opened.state, "BTC", 51_000);
    expect(closed.accepted).toBe(true);
    expect(closed.state.positions).toHaveLength(0);
    expect(closed.state.account.balance).toBeGreaterThan(start.account.startingBalance - 50);
  });

  it("seeds Pixel Knight with no best-day gate", () => {
    const pk = createDemoAccount("pixel_knight", "pixel-local");
    expect(pk.account.startingBalance).toBe(1000);
    expect(pk.pathToFunded?.bestDay.maxShare).toBe(1);
  });
});
