import { describe, expect, it } from "vitest";
import { priceDecimals, px } from "../src/lib/format";
import { GROUPS, groupIdFor } from "../src/lib/marketGroups";
import { TOKEN_ICONS } from "../src/lib/tokens";
import { roundSize, sizeStep } from "../src/lib/trade";

describe("GPU compute markets in the terminal", () => {
  it("prints H100 at 3 decimals", () => {
    expect(priceDecimals("H100")).toBe(3);
    expect(px(2.62, "H100")).toBe("2.620");
    expect(px(2.727, "H100-PERP")).toBe("2.727");
    expect(px(10.346, "B300")).toBe("10.346");
  });

  it("has a Compute group that takes only the compute class", () => {
    const g = GROUPS.find((x) => x.id === "compute")!;
    expect(g.label).toBe("Compute");
    expect(g.test("compute")).toBe(true);
    expect(g.test("commodity_major")).toBe(false);
    expect(groupIdFor("compute")).toBe("compute");
    expect(GROUPS.filter((x) => x.test("compute"))).toHaveLength(1);
  });

  it("steps GPU-hour size by 0.001 and has icon art", () => {
    expect(sizeStep(2.727, "H100")).toBe(0.001);
    expect(roundSize(12.3456, 2.727, "H100")).toBe(12.345);
    for (const s of ["H100", "H200", "B200", "B300"]) expect(TOKEN_ICONS[s]).toBe(s + ".svg");
  });
});
