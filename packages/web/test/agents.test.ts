import { describe, expect, it } from "vitest";
import { knightBadgeSrc, knightSrc, money, rewriteMcp, tierPill } from "../src/lib/agents";

describe("agent dashboard helpers", () => {
  it("maps knight art, pills, and localhost MCP urls", () => {
    expect(knightSrc("pixel", true)).toBe("/art/knights/pixel-active.png");
    expect(knightSrc("2", false)).toBe("/art/knights/2-dormant.png");
    expect(knightBadgeSrc("pixel", true)).toBe("/art/icons/icon-pixel.png");
    expect(knightBadgeSrc("2", false)).toBe("/art/icons/icon-2.png");
    expect(tierPill({ accountKind: "sandbox", tier: "knight", startingBalance: 10_000 })).toBe("Sandbox");
    expect(tierPill({ accountKind: "challenge", tier: "pixel_knight", startingBalance: 1_000 })).toBe("Pixel Knight");
    expect(money(12.5)).toBe("+$12.50");
    const rewritten = rewriteMcp(JSON.stringify({ mcpServers: { garuda: { url: "https://garuda.markets/api/mcp" } } }), "http://localhost:5173");
    expect(rewritten).toContain("http://localhost:5173/api/mcp");
  });
});
