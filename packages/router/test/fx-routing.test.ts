import { describe, expect, it } from "vitest";
import { FUNDED_LIVE_MARKETS } from "@garuda/rules";
import { fundedLiveConfigFromEnv } from "../src/funded-live.js";

describe("funded routing allowlist for the Phoenix FX markets", () => {
  it("defaults to EURUSD, GBPUSD and USDJPY, the symbols Phoenix lists, with routing off and dry run on", () => {
    const cfg = fundedLiveConfigFromEnv({});
    expect(cfg.markets).toEqual(["EURUSD", "GBPUSD", "USDJPY"]);
    expect([...FUNDED_LIVE_MARKETS]).toEqual(cfg.markets);
    expect(cfg.enabled).toBe(false);
    expect(cfg.dryRun).toBe(true);
    expect(cfg.allowMainnet).toBe(false);
  });

  it("takes the -PERP spelling in an override and keeps the symbol the venue knows", () => {
    expect(fundedLiveConfigFromEnv({ FUNDED_LIVE_MARKETS: "eurusd-perp, usdjpy" }).markets).toEqual(["EURUSD", "USDJPY"]);
  });

  it("can route the four new Phoenix FX pairs only when the allowlist names them (default unchanged)", () => {
    expect(fundedLiveConfigFromEnv({}).markets).not.toContain("USDKRW");
    expect(fundedLiveConfigFromEnv({ FUNDED_LIVE_MARKETS: "EURUSD,GBPUSD,USDJPY,usdkrw-perp,USDCHF,USDCAD,AUDUSD" }).markets).toEqual(["EURUSD", "GBPUSD", "USDJPY", "USDKRW", "USDCHF", "USDCAD", "AUDUSD"]);
  });

  it("does not route GPU compute markets on the default funded allowlist", () => {
    const cfg = fundedLiveConfigFromEnv({});
    for (const s of ["H100", "H200", "B200", "B300", "OPENAI", "ANT", "DEEPSEEK", "DATABRICKS", "PERPLEXITY", "COGNITION", "CBRS", "UNITREE"]) expect(cfg.markets).not.toContain(s);
  });
});
