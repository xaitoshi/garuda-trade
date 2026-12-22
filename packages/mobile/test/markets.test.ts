import { describe, expect, it } from "vitest";
import { changePct, filterMarkets, groupIdFor, groupMarkets, mergeMarketList } from "../src/lib/markets";

describe("market grouping", () => {
  it("maps asset classes onto the V1 mobile groups", () => {
    expect(groupIdFor("major_crypto")).toBe("crypto");
    expect(groupIdFor("compute")).toBe("compute");
    expect(groupIdFor("pre_ipo")).toBe("pre_ipo");
    expect(groupIdFor("fx")).toBe("commod_fx");
    expect(groupIdFor("commodity_major")).toBe("commod_fx");
    expect(groupIdFor("equity")).toBe("stocks");
  });

  it("filters by search and group", () => {
    const rows = mergeMarketList(
      [
        { symbol: "BTC", class: "major_crypto", maxLeverage: 10, tradable: true },
        { symbol: "OPENAI", class: "pre_ipo", maxLeverage: 10, tradable: true },
        { symbol: "EURUSD", class: "fx", maxLeverage: 25, tradable: true },
      ],
    );
    expect(filterMarkets(rows, { query: "open" }).map((m) => m.symbol)).toEqual(["OPENAI"]);
    expect(filterMarkets(rows, { group: "commod_fx" }).map((m) => m.symbol)).toEqual(["EURUSD"]);
    expect(groupMarkets(rows).map((g) => g.id)).toEqual(["crypto", "pre_ipo", "commod_fx"]);
  });

  it("computes 24h change from hourly candles", () => {
    const candles = Array.from({ length: 25 }, (_, i) => ({ open: i === 0 ? 100 : 110 }));
    expect(changePct(candles, 110, 24)).toBeCloseTo(0.1);
  });
});
