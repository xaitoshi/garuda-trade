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
    const live = { kind: "live_trade", symbol: "SOL", side: "long", status: "live", upnlUsd: 142.5, roePct: 14.2, knight: "Pip" } as never;
    expect(shareText({ author, body: "x", card: live })).toBe("SOL long live +$142.50 (+14.20%) on Pip. Verified by Garuda.");
  });
});

import { AVATAR_ACCEPT, canShareToSocial, parseAttachParam, socialAttachHref } from "../src/lib/social";

describe("terminal share: prefill parsing", () => {
  it("parses trade:<accountId>:<fillId>", () => {
    expect(parseAttachParam("trade:ch_54b818aa:fill_ch_54b818aa_5")).toEqual({ kind: "trade", accountId: "ch_54b818aa", id: "fill_ch_54b818aa_5" });
    expect(socialAttachHref("ch_1", "fill_ch_1_2")).toBe("/social?attach=trade%3Ach_1%3Afill_ch_1_2");
  });

  it("rejects anything else", () => {
    for (const bad of [null, "", "trade", "trade:ch_1", "payout:po_1:x", "trade:ch_1:fill 2", "trade:ch_1:fill/2", "trade::fill", `trade:ch_1:${"a".repeat(97)}`, "trade:ch_1:fill:extra"]) {
      expect(parseAttachParam(bad), String(bad)).toBeNull();
    }
  });
});

describe("terminal share: eligibility (same as attachable trades)", () => {
  const closing = { size: 10, closedSize: 10, closedDirection: "long" };
  it("shows for closing fills on paid accounts", () => {
    expect(canShareToSocial({ id: "ch_1", tier: "knight", demo: false }, closing)).toBe(true);
    expect(canShareToSocial({ id: "ch_1", tier: "squire" }, { ...closing, closedDirection: "short" })).toBe(true);
  });

  it("hides for demo, opening fills, and missing closed direction", () => {
    expect(canShareToSocial({ id: "ch_1", tier: "demo", demo: true }, closing)).toBe(false);
    expect(canShareToSocial({ id: "ch_1", tier: "knight" }, { size: 10, closedSize: 0 })).toBe(false);
    expect(canShareToSocial({ id: "ch_1", tier: "knight" }, { size: 10 })).toBe(false);
    expect(canShareToSocial({ id: "ch_1", tier: "knight" }, { size: 10, closedSize: 5 })).toBe(false);
    expect(canShareToSocial({ id: "bad id", tier: "knight" }, closing)).toBe(false);
  });
});

describe("profile photos", () => {
  it("accepts only raster image types in the picker", () => {
    expect(AVATAR_ACCEPT).toBe("image/png,image/jpeg,image/webp,image/gif");
    expect(AVATAR_ACCEPT).not.toMatch(/svg|html/);
  });
});
