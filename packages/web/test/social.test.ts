import { describe, expect, it } from "vitest";
import { farcasterIntent, pctLabel, rLabel, rrLabel, shareText, sizeLabel, usd, xIntent } from "../src/lib/social";

const author = { handle: "kai", displayName: "Kai", verified: true, funded: null };

describe("social helpers", () => {
  it("builds X and Farcaster intent links and never posts", () => {
    const url = "https://garuda.markets/social/share/abc";
    expect(xIntent("gm & go", url)).toBe("https://x.com/intent/tweet?text=gm%20%26%20go&url=https%3A%2F%2Fgaruda.markets%2Fsocial%2Fshare%2Fabc");
    expect(farcasterIntent("gm", url)).toBe("https://farcaster.xyz/~/compose?text=gm&embeds[]=https%3A%2F%2Fgaruda.markets%2Fsocial%2Fshare%2Fabc");
  });

  it("labels numbers without inventing any", () => {
    expect(rLabel(null)).toBe("no stop");
    expect(rLabel(2.06)).toBe("+2.1R");
    expect(rrLabel(null)).toBe("—");
    expect(rrLabel(2.6)).toBe("1:2.6");
    expect(rrLabel(-0.4)).toBe("-0.4R");
    expect(rLabel(-0.01)).toBe("0.0R");
    expect(pctLabel(null)).toBe("—");
    expect(pctLabel(0.61)).toBe("61%");
    expect(sizeLabel(100_000)).toBe("$100K");
    expect(usd(-12.5, true)).toBe("-$12.50");
    expect(usd(4820)).toBe("$4,820.00");
  });

  it("writes share text from the stored card only", () => {
    const trade = { kind: "trade", pair: "SOL", side: "long", pnlUsd: 612.4, r: 2.1, accountSize: 100_000, stageLabel: "Funded" } as never;
    expect(shareText({ author, body: "x", card: trade })).toBe("SOL long +$612.40 (+2.1R) on a $100K Garuda funded account. Verified by Garuda.");
    expect(shareText({ author, body: "gm", card: null })).toBe("gm @kai on Garuda");
  });
});
