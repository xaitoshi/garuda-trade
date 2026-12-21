import { describe, expect, it } from "vitest";
import { closedText, priceDecimals, px } from "../src/lib/format";
import { GROUPS, groupIdFor } from "../src/lib/marketGroups";
import { TOKEN_ICONS } from "../src/lib/tokens";
import { roundSize, sizeStep } from "../src/lib/trade";

describe("FX price formatting", () => {
  it("shows EURUSD and GBPUSD at 5 decimals and USDJPY at 3, as Phoenix quotes them", () => {
    expect(px(1.07706, "EURUSD")).toBe("1.07706");
    expect(px(1.28976, "GBPUSD")).toBe("1.28976");
    expect(px(161.871, "USDJPY")).toBe("161.871");
    expect(px(1.07706, "EURUSD-PERP")).toBe("1.07706");
    expect(px(1.1, "eurusd")).toBe("1.10000");
  });

  it("leaves every other market on the magnitude rule", () => {
    expect(px(1.07706)).toBe("1.08");
    expect(px(83.4567, "SOL")).toBe("83.46");
    expect(px(64_250.123, "BTC")).toBe("64,250.12");
    expect(px(0.1234567, "DOGE")).toBe("0.1235");
    expect(priceDecimals("SOL")).toBeUndefined();
    expect(priceDecimals(undefined)).toBeUndefined();
    expect(priceDecimals("EURUSD")).toBe(5);
    expect(priceDecimals("USDJPY")).toBe(3);
  });
});

describe("FX in the market picker", () => {
  it("has an FX group that takes the fx class and nothing else", () => {
    const fx = GROUPS.find((g) => g.id === "fx")!;
    expect(fx.label).toBe("FX");
    expect(fx.test("fx")).toBe(true);
    for (const c of ["major_crypto", "other_crypto", "equity", "index_other", "commodity_major", "commodity_other"]) expect(fx.test(c)).toBe(false);
  });

  it("keeps every class in exactly one group, and FX out of the others", () => {
    const classes = ["major_crypto", "other_crypto", "equity", "index_sp500_nasdaq", "index_other", "commodity_major", "commodity_other", "fx", "compute", "pre_ipo"];
    for (const c of classes) expect(GROUPS.filter((g) => g.test(c))).toHaveLength(1);
    expect(groupIdFor("fx")).toBe("fx");
    expect(groupIdFor("commodity_major")).toBe("commodities");
    expect(groupIdFor("equity")).toBe("stocks");
    expect(groupIdFor("major_crypto")).toBe("crypto");
    expect(groupIdFor(undefined)).toBe("crypto");
  });

  it("has icon art for the three pairs", () => {
    for (const s of ["EURUSD", "GBPUSD", "USDJPY"]) expect(TOKEN_ICONS[s]).toBe(s + ".svg");
  });
});

describe("FX order size", () => {
  it("steps by the Phoenix base lot: 0.1 for EURUSD and GBPUSD, 0.001 for USDJPY", () => {
    expect(sizeStep(1.07706)).toBeCloseTo(0.1, 10);
    expect(sizeStep(1.28976)).toBeCloseTo(0.1, 10);
    expect(sizeStep(161.871)).toBeCloseTo(0.001, 10);
    expect(roundSize(1234.5678, 1.07706)).toBe(1234.5);
    expect(roundSize(10.9876, 161.871)).toBe(10.987);
  });
});

describe("closed market text", () => {
  it("says why in plain words", () => {
    expect(closedText("after_hours")).toMatch(/outside trading hours/);
    expect(closedText("market_closed:after_hours")).toMatch(/outside trading hours/);
    expect(closedText("session_closed")).toMatch(/session is not open/);
    expect(closedText("market_paused")).toMatch(/paused/);
    expect(closedText("unknown_market")).toMatch(/does not list/);
    expect(closedText(undefined)).toBe("Market closed");
    expect(closedText("something_else")).toBe("Closed: something else");
  });
});

describe("FX pairs Phoenix listed on 2026-12-15", () => {
  it("print at the decimals Phoenix quotes: USDKRW 2, USDCHF/USDCAD/AUDUSD 5", () => {
    expect(px(1348.62, "USDKRW")).toBe("1,348.62");
    expect(px(0.87016, "USDCHF")).toBe("0.87016");
    expect(px(1.44432, "USDCAD")).toBe("1.44432");
    expect(px(0.64246, "AUDUSD")).toBe("0.64246");
    expect(px(0.64246, "AUDUSD-PERP")).toBe("0.64246");
    for (const [s, d] of [["USDKRW", 2], ["USDCHF", 5], ["USDCAD", 5], ["AUDUSD", 5]] as const) expect(priceDecimals(s)).toBe(d);
  });

  it("have icon art", () => {
    for (const s of ["USDKRW", "USDCHF", "USDCAD", "AUDUSD"]) expect(TOKEN_ICONS[s]).toBe(s + ".svg");
  });

  it("size in steps the Phoenix base lot accepts (lots: USDKRW 0.0001, USDCHF 1, USDCAD 0.1, AUDUSD 1)", () => {
    expect(sizeStep(1348.62)).toBeCloseTo(0.0001, 10);
    expect(sizeStep(0.87016)).toBe(1);
    expect(sizeStep(1.44432)).toBeCloseTo(0.1, 10);
    expect(sizeStep(0.64246)).toBe(1);
    expect(roundSize(7.41239, 1348.62)).toBe(7.4123);
    expect(roundSize(11492.7, 0.87016)).toBe(11492);
    expect(roundSize(6923.48, 1.44432)).toBe(6923.4);
    expect(roundSize(15565.9, 0.64246)).toBe(15565);
  });
});
