import { describe, expect, it } from "vitest";
import { PREVIEW_CEREMONY, artLevel, ceremonyArtSrc, ceremonyCopy, ceremonyShareText, isTransitionCeremony, publicTierLabel, replayableCeremony, unseenCeremony, xIntentUrl } from "../src/lib/ceremony";

describe("ceremony", () => {
  it("describes a graduation and builds an X intent without posting", () => {
    expect(ceremonyCopy(PREVIEW_CEREMONY).eyebrow).toBe("Graduation");
    const text = ceremonyShareText(PREVIEW_CEREMONY);
    expect(text).toMatch(/Knight Lv\.1/);
    expect(text).toMatch(/\$10,000/);
    const url = xIntentUrl(text);
    expect(url.startsWith("https://x.com/intent/tweet?text=")).toBe(true);
    expect(url).not.toMatch(/api\.x\.com/);
  });

  it("funds a Pixel Knight without a Squire fallback or a level", () => {
    const funded = { ...PREVIEW_CEREMONY, kind: "funded" as const, fromTier: "pixel_knight", fromLevel: 1, fromSize: 1_000, toTier: "pixel_knight", toLevel: 1, toSize: 1_000 };
    expect(ceremonyCopy(funded)).toEqual({ eyebrow: "Funded", from: "Pixel Knight challenge", to: "Funded Pixel Knight" });
    expect(ceremonyShareText(funded)).toMatch(/Funded Pixel Knight/);
    expect(ceremonyShareText(funded)).not.toMatch(/Lv\.1|pixel_knight|Squire/);
    expect(artLevel("pixel_knight")).toBe("pixel");
    expect(artLevel("squire")).toBe(1);
    expect(ceremonyArtSrc("pixel_knight", "victory")).toBe("/art/knights/pixel-victory.png");
    expect(ceremonyArtSrc("pixel_knight", "active")).toBe("/art/knights/pixel-active.png");
    expect(publicTierLabel("pixel_knight", 1)).toBe("Pixel Knight");
    expect(publicTierLabel("squire", 1)).toBe("squire Lv.1");
  });

  it("shows a ceremony once", () => {
    const a = { ...PREVIEW_CEREMONY, id: "a" };
    const b = { ...PREVIEW_CEREMONY, id: "b", seenAt: 1 };
    expect(unseenCeremony([b, a])?.id).toBe("a");
    expect(unseenCeremony([b])).toBeUndefined();
  });

  it("never treats eval unlock as a transition ceremony", () => {
    const unlock = { ...PREVIEW_CEREMONY, id: "unlock:sq", kind: "unlock" as const, fromTier: "none", fromLevel: 0, fromSize: 0, toTier: "squire", toLevel: 1, toSize: 5_000 };
    const funded = { ...PREVIEW_CEREMONY, id: "funded:sq", kind: "funded" as const, fromTier: "squire", fromLevel: 0, fromSize: 5_000, toTier: "squire", toLevel: 1, toSize: 5_000 };
    expect(isTransitionCeremony(unlock)).toBe(false);
    expect(isTransitionCeremony(funded)).toBe(true);
    expect(isTransitionCeremony(PREVIEW_CEREMONY)).toBe(true);
    expect(unseenCeremony([unlock])).toBeUndefined();
    expect(unseenCeremony([unlock, funded])?.id).toBe("funded:sq");
    expect(replayableCeremony([unlock])).toBeUndefined();
    expect(replayableCeremony([unlock, funded])?.id).toBe("funded:sq");
    expect(ceremonyCopy(PREVIEW_CEREMONY).eyebrow).toBe("Graduation");
  });
});
