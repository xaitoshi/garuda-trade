import { describe, expect, it } from "vitest";
import { squireLaunch } from "../src/lib/squire";
import type { LaunchStatus } from "../src/lib/types";

const sq = (o: Partial<LaunchStatus["squire"]> = {}): LaunchStatus["squire"] => ({
  tier: "squire",
  state: "sold_out",
  opensAt: Date.parse("2026-12-04T14:00:00Z"),
  cap: 100,
  left: 0,
  sold: 100,
  checkout: true,
  ...o,
});

describe("squire launch card", () => {
  it("keeps a sold-out sale closed for the public", () => {
    expect(squireLaunch(sq())).toEqual({ pill: "Sold out", btn: "Sold out", open: false });
    expect(squireLaunch(sq({ testSlot: false }))).toEqual({ pill: "Sold out", btn: "Sold out", open: false });
  });

  it("lets an allowlisted wallet pay the test slot while the pill still says sold out", () => {
    expect(squireLaunch(sq({ testSlot: true }))).toEqual({ pill: "Sold out", btn: "Test slot", open: true });
  });

  it("leaves an open sale on Pay & start, flag or not", () => {
    const open = sq({ state: "open", left: 3, sold: 97 });
    expect(squireLaunch(open)).toEqual({ pill: "3 of 100 left", btn: "Pay & start", open: true });
    expect(squireLaunch({ ...open, testSlot: true })).toEqual({ pill: "3 of 100 left", btn: "Pay & start", open: true });
  });

  it("keeps prelaunch and closed closed unless the API set testSlot", () => {
    const pre = sq({ state: "prelaunch", left: 100, sold: 0 });
    const prePub = squireLaunch(pre);
    expect(prePub.open).toBe(false);
    expect(prePub.btn).toMatch(/^Opens /);
    expect(squireLaunch({ ...pre, testSlot: true })).toEqual({ pill: prePub.pill, btn: "Test slot", open: true });

    expect(squireLaunch(sq({ state: "closed" }))).toEqual({ pill: "Opening soon", btn: "Opening soon", open: false });
    expect(squireLaunch(sq({ state: "closed", testSlot: true }))).toEqual({ pill: "Opening soon", btn: "Test slot", open: true });
  });
});
