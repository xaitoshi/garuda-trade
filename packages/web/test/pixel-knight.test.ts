import { describe, expect, it } from "vitest";
import { COMMON_RULES, PAID_TIER_ORDER, TIER_ORDER, TIERS, bestDayMaxShareForTier } from "@garuda/rules";
import { artKey, knightCardSrc, knightSrc, knightView, levelOfTier, tierDisplayName } from "../src/lib/knight";
import { soldOutRefundMessage } from "../src/lib/usePurchase";
import { demoVersusPaidCopy } from "../src/pages/ChallengeInfo";
import { squireLaunch } from "../src/lib/squire";
import type { ChallengeState, LaunchStatus } from "../src/lib/types";

const ch = (tier: ChallengeState["tier"]): ChallengeState =>
  ({ id: "ch", tier, stage: "funded", status: "active", demo: false, knight: "Pip", lifecycle: "active" }) as ChallengeState;

describe("Pixel Knight on the web", () => {
  it("sits between Demo and Squire and uses its own art", () => {
    expect(TIER_ORDER).toEqual(["demo", "pixel_knight", "squire", "knight", "paladin", "ascended"]);
    expect(PAID_TIER_ORDER[0]).toBe("pixel_knight");
    expect(PAID_TIER_ORDER[1]).toBe("squire");
    expect(TIERS.pixel_knight).toMatchObject({ name: "Pixel Knight", accountSize: 1_000, fee: 10, reviveFee: 8 });
    expect(artKey("pixel_knight")).toBe("pixel");
    expect(artKey("demo")).toBe(1);
    expect(artKey("squire")).toBe(1);
    expect(levelOfTier("ascended")).toBe(4);
    expect(knightCardSrc("pixel")).toBe("/art/cards/pixel.png");
    expect(knightSrc("pixel", "active")).toBe("/art/knights/pixel-active.png");
    expect(knightView(ch("pixel_knight")).label).toBe("Pixel Knight");
    expect(knightView(ch("squire")).label).toMatch(/^Squire/);
  });

  it("shows a remainder next to Squire's, from the $10 fee", () => {
    const pk: NonNullable<LaunchStatus["pixelKnight"]> = { tier: "pixel_knight", state: "open", opensAt: 0, cap: 100, left: 97, sold: 3, checkout: true };
    const sq: LaunchStatus["squire"] = { tier: "squire", state: "open", opensAt: 0, cap: 100, left: 40, sold: 60, checkout: true };
    expect(squireLaunch(pk)).toEqual({ pill: "97 of 100 left", btn: "Pay & start", open: true });
    expect(squireLaunch(sq).pill).toBe("40 of 100 left");
    expect(TIERS.pixel_knight.fee).toBe(10);
    expect(TIERS.pixel_knight.accountSize * COMMON_RULES.profitTargetPct).toBe(100);
  });

  it("names Pixel Knight on the desk, the menu, barracks, the FAQ, and a sold-out refund", () => {
    expect(tierDisplayName("pixel_knight")).toBe("Pixel Knight");
    expect(tierDisplayName("squire")).toBe("Squire");
    expect(tierDisplayName("pixel_knight")).not.toMatch(/_|pixel_knight/);
    expect(soldOutRefundMessage("pixel_knight")).toBe("Pixel Knight sold out before your payment landed. Your payment is recorded and will be refunded to your wallet.");
    expect(soldOutRefundMessage("squire")).toMatch(/^Squire sold out/);
    expect(demoVersusPaidCopy({ demoSize: 5_000, pixelFee: 10, pixelSize: 1_000, squireFee: 39, squireSize: 5_000, ascendedFee: 200, ascendedSize: 25_000 })).toMatch(/\$10 for a \$1,000 Pixel Knight account, then \$39 for a \$5,000 Squire/);
  });

  it("has no best-day consistency rule, same as Squire", () => {
    expect(bestDayMaxShareForTier("pixel_knight")).toBe(1);
    expect(bestDayMaxShareForTier("squire")).toBe(1);
    expect(COMMON_RULES.bestDayMaxShare).toBe(1);
  });
});
