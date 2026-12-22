import { describe, expect, it } from "vitest";
import { apiBaseUrl } from "../src/lib/config";
import { hms, msToUtcReset, pctSigned, px, tierLabel, usd, usdSigned } from "../src/lib/format";
import { joinApi } from "../src/lib/api";

describe("format helpers", () => {
  it("formats USD and signed PnL", () => {
    expect(usd(1234.4, 0)).toBe("$1,234");
    expect(usdSigned(-12.5, 2)).toBe("-$12.50");
    expect(pctSigned(0.0123)).toBe("+1.23%");
    expect(pctSigned(-0.05)).toBe("-5.00%");
  });

  it("uses FX and compute price decimals", () => {
    expect(px(1.07706, "EURUSD")).toBe("1.07706");
    expect(px(161.871, "USDJPY")).toBe("161.871");
    expect(px(44727, "BTC")).toBe("44,727.00");
  });

  it("labels Pixel Knight without underscores", () => {
    expect(tierLabel("pixel_knight")).toBe("Pixel Knight");
  });

  it("formats the 00:00 UTC reset countdown", () => {
    expect(hms(0)).toBe("00:00:00");
    expect(hms(3_661_000)).toBe("01:01:01");
    const noon = Date.UTC(2026, 11, 22, 12, 0, 0);
    expect(msToUtcReset(noon)).toBe(12 * 60 * 60 * 1000);
  });
});

describe("API URL helpers", () => {
  it("defaults to production and strips trailing slashes", () => {
    expect(apiBaseUrl(undefined)).toBe("https://garuda.markets/api");
    expect(apiBaseUrl("http://localhost:3000/")).toBe("http://localhost:3000");
  });

  it("joins paths onto the API base", () => {
    expect(joinApi("https://garuda.markets/api", "/markets/BTC")).toBe("https://garuda.markets/api/markets/BTC");
    expect(joinApi("http://localhost:3000", "rules")).toBe("http://localhost:3000/rules");
  });
});
